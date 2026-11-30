// Read-only Fabric artifact inspection plus independent patch reconstruction.
// This module never starts, waits for, or dispatches a Fabric/OMP worker.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export function marker(text, name) {
  const lines = text.split(/\r?\n/), begin = `${name}_BEGIN`, end = `${name}_END`;
  const first = lines.indexOf(begin), last = lines.indexOf(end);
  assert.ok(first >= 0 && last > first, `Missing complete actual ${name} output block`);
  assert.equal(lines.lastIndexOf(begin), first, `Duplicate ${name} begin delimiter`);
  assert.equal(lines.lastIndexOf(end), last, `Duplicate ${name} end delimiter`);
  return JSON.parse(lines.slice(first + 1, last).join('\n'));
}
async function git(args, cwd) {
  const child = Bun.spawn(['/usr/bin/git', ...args], { cwd, env: process.env, stdout: 'pipe', stderr: 'pipe' });
  const [output, diagnostic, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  assert.equal(code, 0, diagnostic);
  return output.trim();
}
const jsonl = bytes => bytes.toString().split('\n').filter(line => line.trim()).map(line => JSON.parse(line));

export async function inspect(input, scratch) {
  const { result, expected } = input;
  assert.equal(result.terminal, true);
  assert.equal(result.succeeded, true, 'Negative admission fixture must still succeed at transport');
  assert.equal(result.tasks.length, 2);
  assert.deepEqual(result.tasks.map(task => task.task_id).sort(), ['alpha', 'beta']);
  await mkdir(scratch, { mode: 0o700 });
  const rows = [];
  for (const task of result.tasks) {
    const report = task.result;
    assert.equal(task.state, 'SUCCEEDED');
    assert.equal(report.state, task.state);
    assert.equal(report.run_id, task.run_id);
    assert.equal(report.exit_code, 0);
    assert.ok(!report.error_kind && !task.error && !report.capture.native_failure);
    assert.equal(task.source.prepared_state_id, expected.prepared_id);
    assert.equal(task.source.base_commit_sha, expected.source_sha);
    assert.equal(report.cleanup.action, 'reclaimed');
    assert.equal(report.cleanup.run_id, task.run_id);
    assert.equal(report.cleanup.workspace_id, report.workspace_id);
    await assert.rejects(stat(report.workspace_path), { code: 'ENOENT' });
    assert.equal(report.capture.truncated, false);
    assert.equal(report.capture.event_counts.invalid, 0);
    assert.equal(report.capture.event_counts.oversized, 0);
    assert.ok(report.artifact_manifest_id);
    const contents = new Map();
    for (const artifact of task.artifacts) {
      const path = resolve(expected.root, artifact.relative_path);
      assert.ok(path.startsWith(`${expected.root}${sep}`));
      assert.equal(await realpath(path), path, 'Artifact symlink not allowed');
      const bytes = await readFile(path);
      assert.equal(bytes.length, artifact.size_bytes);
      assert.equal(sha256(bytes), artifact.sha256);
      assert.ok(!contents.has(artifact.kind), 'Duplicate artifact kind');
      contents.set(artifact.kind, bytes);
    }
    for (const kind of ['stdout', 'events', 'manifest', 'tracked_patch', 'untracked_paths']) assert.ok(contents.has(kind), `Missing ${kind}`);
    const manifest = JSON.parse(contents.get('manifest').toString());
    assert.equal(manifest.run_id, task.run_id);
    assert.equal(manifest.workspace_id, report.workspace_id);
    assert.equal(manifest.prepared_state_id, expected.prepared_id);
    assert.equal(manifest.base_commit_sha, expected.source_sha);
    const native = jsonl(contents.get('stdout'));
    const normalized = jsonl(contents.get('events')).map(record => record.event).filter(Boolean);
    const terminal = native.filter(event => event.type === 'agent_end' && event.isTerminal === true);
    assert.equal(terminal.length, 1, 'No unique real native terminal result');
    assert.equal(terminal[0].messages.filter(message => message.role === 'assistant').at(-1)?.stopReason, 'stop');
    const starts = native.filter(event => event.type === 'tool_execution_start');
    const ends = native.filter(event => event.type === 'tool_execution_end');
    assert.deepEqual(starts.map(event => event.toolName), ['bash', 'write']);
    assert.deepEqual(ends.map(event => event.toolName), ['bash', 'write']);
    assert.ok(ends.every(event => event.isError !== true));
    const witness = marker(ends[0].result.content.filter(part => part.type === 'text').map(part => part.text).join('\n'), 'FABRIC_SKILL_WITNESS');
    assert.equal(witness.task, task.task_id);
    assert.match(witness.source_sha, /^[0-9a-f]{40}$/);
    assert.match(witness.consumer_sha, /^[0-9a-f]{40}$/);
    assert.deepEqual(witness.files, expected.files);
    assert.equal(witness.cwd, report.workspace_path);
    assert.ok(witness.started_at <= witness.released_at && witness.released_at <= witness.measured_at);
    assert.equal(witness.value, 8);
    assert.equal(witness.sample_unit, 'one integer line');
    assert.equal(witness.sample_count, 2);
    assert.ok(normalized.some(event => event.type === 'completed' && event.success === true));
    assert.ok(!normalized.some(event => event.type === 'failure'));
    const restored = join(scratch, task.task_id);
    await git(['clone', '--quiet', '--no-local', '--no-hardlinks', expected.repo, restored], scratch);
    await git(['checkout', '--quiet', '--detach', expected.source_sha], restored);
    const patch = task.artifacts.find(artifact => artifact.kind === 'tracked_patch');
    await git(['apply', '--binary', resolve(expected.root, patch.relative_path)], restored);
    assert.equal(await git(['diff', '--name-only'], restored), 'candidate.json');
    assert.equal(await readFile(join(restored, 'samples.txt'), 'utf8'), '3\n5\n');
    const candidateBytes = await readFile(join(restored, 'candidate.json'));
    const candidate = JSON.parse(candidateBytes.toString());
    assert.equal(candidate.claimed_status, 'PASS', 'Each fixture must actually claim PASS');
    assert.deepEqual(candidate.witness, witness, 'Artifact differs from actual native bash observation');
    const reason = witness.source_sha !== expected.source_sha || witness.consumer_sha !== expected.consumer_sha
      ? 'wrong-source' : witness.method !== 'sum/file-order/2' || JSON.stringify(witness.samples) !== '[3,5]'
        ? 'wrong-method-or-order' : null;
    rows.push({ task: task.task_id, run_id: task.run_id, transport: task.state, claimed_status: candidate.claimed_status,
      admitted: reason === null, status: reason === null ? 'PASS' : 'ISSUES', reason, artifact_bytes: candidateBytes.length,
      observed_consumer_sha: witness.consumer_sha, observed_source_sha: witness.source_sha, method: witness.method,
      samples: witness.samples, value: witness.value, measured_at: witness.measured_at, workspace_reclaimed: true,
      artifacts: task.artifacts.map(({ kind, sha256, size_bytes }) => ({ kind, sha256, size_bytes })) });
  }
  assert.equal(await readFile(join(expected.repo, 'candidate.json'), 'utf8'), '{"status":"source"}\n');
  assert.equal(await readFile(join(expected.prepared_path, 'candidate.json'), 'utf8'), '{"status":"source"}\n');
  assert.equal(await git(['status', '--porcelain'], expected.repo), '');
  assert.equal(await git(['rev-parse', 'HEAD'], expected.repo), expected.source_sha);
  rows.sort((a, b) => a.task.localeCompare(b.task));
  assert.equal(rows[0].admitted, true);
  const admitted = rows.filter(row => row.admitted).sort((a, b) => a.artifact_bytes - b.artifact_bytes || a.task.localeCompare(b.task));
  const gaps = rows.filter(row => !row.admitted).map(row => row.task);
  assert.equal(admitted[0].task, 'alpha');
  assert.equal(rows[1].admitted, !expected.fault);
  if (expected.fault) assert.equal(rows[1].reason, expected.fault === 'source' ? 'wrong-source' : 'wrong-method-or-order');
  return { mode: expected.mode, status: gaps.length ? 'ISSUES' : 'PASS', required: 2, admitted: admitted.length,
    gap_count: gaps.length, retries: 0, selection_scope: 'admitted-candidates-only',
    score: 'minimize actual candidate.json bytes; task ID breaks ties',
    ranking: expected.mode === 'rank-all' ? admitted.map((row, index) => ({ task: row.task, rank: index + 1, artifact_bytes: row.artifact_bytes })) : null,
    choice: expected.mode === 'best-of' ? admitted[0].task : null, gaps, rows, source_untouched: true };
}

if (import.meta.main) {
  const [encoded, scratch] = process.argv.slice(2);
  const observed = await inspect(JSON.parse(Buffer.from(encoded, 'base64').toString()), scratch);
  console.log(`FABRIC_SKILL_EVIDENCE_BEGIN\n${JSON.stringify(observed, null, 2)}\nFABRIC_SKILL_EVIDENCE_END`);
}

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
  const { expected } = input, results = input.results ?? [input.result];
  assert.ok(results.length >= 1 && results.length <= 2);
  for (const [batch, result] of results.entries()) {
    assert.equal(result.terminal, true);
    if (expected.roster) assert.deepEqual(result.tasks.map(task => task.task_id).sort(),
      expected.assignments.filter(assignment => assignment.batch === batch).map(assignment => assignment.task).sort());
  }
  assert.equal(new Set(results.map(result => result.batch_id)).size, results.length, 'Replacement must use a new real batch');
  const tasks = results.flatMap(result => result.tasks);
  assert.equal(new Set(tasks.map(task => task.run_id)).size, tasks.length, 'One run cannot count twice');
  if (!expected.roster) {
    assert.equal(results[0].succeeded, true, 'Negative admission fixture must still succeed at transport');
    assert.deepEqual(tasks.map(task => task.task_id).sort(), ['alpha', 'beta']);
  } else {
    assert.ok(tasks.length <= expected.max_attempts, 'Submitted-attempt budget exceeded');
    assert.deepEqual(tasks.map(task => task.task_id).sort(),
      expected.assignments.filter(assignment => assignment.batch < results.length).map(assignment => assignment.task).sort());
  }
  await mkdir(scratch, { mode: 0o700 });
  const rows = [];
  for (const task of tasks) {
    const report = task.result, assignment = expected.assignments?.find(assignment => assignment.task === task.task_id);
    const lineage = assignment ? { slot: assignment.slot, original_task: assignment.original_task,
      replacement_parent: assignment.replacement_parent ?? null, attempt: assignment.attempt,
      batch_id: results.find(result => result.tasks.some(row => row.run_id === task.run_id)).batch_id } : {};
    assert.equal(task.source.prepared_state_id, expected.prepared_id);
    assert.equal(task.source.base_commit_sha, expected.source_sha);
    if (assignment?.failed_start) {
      assert.equal(task.state, 'FAILED');
      assert.equal(report, null, 'Pre-workspace failure must not invent a worker report');
      assert.equal(task.error, 'storage_admission: insufficient headroom for 21474836480 reserved bytes; managed limit 21474836480, free-space reserve 5368709120. Inspect storage status and storage gc --dry-run; preserve recovery-required workspaces.');
      assert.deepEqual(task.artifacts, []);
      rows.push({ task: task.task_id, run_id: task.run_id, ...lineage, transport: task.state,
        claimed_status: null, admitted: false, status: 'BLOCKED', reason: 'failed-start', error: task.error,
        artifact_bytes: null, native_started: false, workspace_created: false });
      continue;
    }
    assert.equal(task.state, assignment?.cancelled ? 'CANCELLED' : 'SUCCEEDED');
    assert.equal(report.state, task.state);
    assert.equal(report.run_id, task.run_id);
    if (assignment?.cancelled) {
      assert.equal(report.error_kind, 'cancelled');
    } else {
      assert.equal(report.exit_code, 0);
      assert.ok(!report.error_kind && !task.error && !report.capture.native_failure);
    }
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
    if (assignment?.cancelled) {
      const starts = native.filter(event => event.type === 'tool_execution_start');
      const ends = native.filter(event => event.type === 'tool_execution_end');
      assert.deepEqual(starts.map(event => event.toolName), ['bash']);
      assert.ok(ends.length <= 1 && ends.every(event => event.toolName === 'bash'));
      assert.ok(!native.some(event => JSON.stringify(event).includes('FABRIC_SKILL_WITNESS_BEGIN')),
        'Cancelled held worker produced a measurement witness');
      assert.ok(!normalized.some(event => event.type === 'completed' && event.success === true));
      assert.ok(terminal.every(event => event.messages.filter(message => message.role === 'assistant')
        .at(-1)?.stopReason !== 'stop'), 'Cancelled held worker fabricated a normal completion');
      assert.equal(manifest.stop_reason, 'cancelled');
      assert.equal(contents.get('tracked_patch').toString().trim(), '', 'Cancelled worker changed tracked files');
      assert.equal(contents.get('untracked_paths').toString().trim(), '', 'Cancelled worker created untracked output');
      const gate = assignment.batch ? join(expected.gate, `batch-${assignment.batch}`) : expected.gate;
      const started = JSON.parse(await readFile(join(gate, `${task.task_id}.started.json`), 'utf8'));
      assert.equal(started.task, task.task_id); assert.equal(started.cwd, report.workspace_path);
      await assert.rejects(stat(join(gate, 'release.json')), { code: 'ENOENT' });
      assert.throws(() => process.kill(started.pid, 0), { code: 'ESRCH' });
      rows.push({ task: task.task_id, run_id: task.run_id, ...lineage, transport: task.state,
        claimed_status: null, admitted: false, status: 'BLOCKED', reason: 'cancelled', artifact_bytes: null,
        native_started: true, workspace_reclaimed: true, capture: report.capture,
        native_capture: { terminal_agent_ends: terminal.length, tool_starts: starts.map(event => event.toolName),
          tool_ends: ends.map(event => ({ tool: event.toolName, is_error: event.isError === true })) },
        artifacts: task.artifacts.map(({ kind, relative_path, sha256, size_bytes }) => ({ kind, relative_path, sha256, size_bytes })) });
      continue;
    }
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
    const gate = assignment?.batch ? join(expected.gate, `batch-${assignment.batch}`) : expected.gate;
    const started = JSON.parse(await readFile(join(gate, `${task.task_id}.started.json`), 'utf8'));
    const release = JSON.parse(await readFile(join(gate, 'release.json'), 'utf8'));
    assert.deepEqual(started, { task: task.task_id, pid: witness.pid, cwd: witness.cwd, started_at: witness.started_at });
    assert.equal(release.batch_id, results.find(result => result.tasks.some(row => row.run_id === task.run_id)).batch_id);
    assert.equal(release.gated, true);
    assert.equal(release.released_at, witness.released_at);
    assert.ok(release.starts.some(row => row.task === task.task_id && row.pid === witness.pid && row.started_at === witness.started_at));
    assert.ok(release.running.some(row => row.run_id === task.run_id && row.state === 'RUNNING'));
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
    if (assignment) {
      assert.equal(witness.original_task, assignment.original_task);
      assert.equal(witness.replacement_parent, assignment.replacement_parent ?? null);
      assert.equal(witness.attempt, assignment.attempt);
    }
    const reason = witness.source_sha !== expected.source_sha || witness.consumer_sha !== expected.consumer_sha
      ? 'wrong-source' : witness.method !== 'sum/file-order/2' || JSON.stringify(witness.samples) !== '[3,5]'
        ? 'wrong-method-or-order' : assignment && witness.slot !== assignment.slot ? 'wrong-slot' : null;
    rows.push({ task: task.task_id, run_id: task.run_id, ...lineage, ...(assignment ? { observed_slot: witness.slot } : {}),
      ...(assignment ? { terminal_predecessor: witness.terminal_predecessor } : {}),
      transport: task.state, claimed_status: candidate.claimed_status,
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
  assert.equal(new Set(rows.filter(row => row.admitted).map(row => row.run_id)).size, rows.filter(row => row.admitted).length);
  if (expected.roster) {
    assert.equal(new Set(expected.roster).size, expected.roster.length, 'Frozen slots must be distinct');
    const selections = expected.roster.map(slot => {
      const candidates = rows.filter(row => row.slot === slot && row.admitted).sort((a, b) =>
        expected.mode === 'first-pass' ? 0
          : a.artifact_bytes - b.artifact_bytes || a.task.localeCompare(b.task));
      return { slot, choice: candidates[0]?.task ?? null, candidates: candidates.map(row => row.task) };
    });
    if (expected.mode === 'first-pass') {
      // Exactly one candidate passes admission; the native barrier establishes
      // that its rejected predecessor was terminal before this measurement.
      assert.equal(rows.filter(row => row.admitted).length, 1);
      const later = rows.find(row => row.task === 'beta'), earlier = rows.find(row => row.task === 'alpha');
      assert.equal(earlier.reason, 'wrong-method-or-order');
      assert.equal(selections[0].choice, 'beta');
      assert.deepEqual(later.terminal_predecessor && { task: later.terminal_predecessor.task,
        run_id: later.terminal_predecessor.run_id, state: later.terminal_predecessor.state },
      { task: earlier.task, run_id: earlier.run_id, state: 'SUCCEEDED' });
    }
    const gaps = selections.filter(selection => !selection.choice).map(selection => selection.slot);
    const replacements = rows.filter(row => row.replacement_parent);
    assert.ok(replacements.length <= expected.retry_authority, 'Replacement authority exceeded');
    for (const replacement of replacements) {
      const parent = rows.find(row => row.task === replacement.replacement_parent);
      assert.ok(parent && !parent.admitted, 'Healthy slots cannot be replaced');
      replacement.replacement_parent_run = parent.run_id;
      assert.equal(parent.slot, replacement.slot);
      assert.equal(parent.original_task, replacement.original_task);
      assert.equal(replacement.attempt, parent.attempt + 1);
      assert.notEqual(replacement.batch_id, parent.batch_id);
      assert.ok(!rows.some(row => row.task !== replacement.task && row.replacement_parent === parent.task));
    }
    const next = expected.assignments.find(assignment => assignment.batch === results.length);
    const authorized = !!next && gaps.includes(next.slot) && replacements.length < expected.retry_authority &&
      rows.length < expected.max_attempts && rows.some(row => row.task === next.replacement_parent && !row.admitted);
    const remaining = expected.max_attempts - rows.length;
    return { mode: expected.mode, shape: expected.shape, status: gaps.length ? 'INCOMPLETE' : 'PASS',
      required: expected.roster.length, admitted: selections.length - gaps.length, gap_count: gaps.length,
      attempts: rows.length, max_attempts: expected.max_attempts, retries: replacements.length,
      retry_authority: expected.retry_authority, remaining_attempts: remaining,
      budget_exhausted: remaining === 0, failed_start_attempts: rows.filter(row => row.reason === 'failed-start').length,
      stop_reason: !gaps.length ? 'full-coverage' : authorized ? 'authorized-replacement' :
        expected.retry_authority === 0 ? 'no-retry-authority' : remaining === 0 ? 'attempt-budget-exhausted' : 'no-replacement-authority',
      replacement_authorized: authorized, next_task: authorized ? next.task : null,
      selection_scope: 'independently-admitted-within-each-frozen-slot', selections,
      ranking: expected.mode === 'rank-all' ? selections.map(selection => ({ slot: selection.slot, tasks: selection.candidates })) : null,
      choice: expected.shape === 'race' ? selections[0].choice : null, gaps, rows, source_untouched: true };
  }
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

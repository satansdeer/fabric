// Executed by a real native OMP worker's bash tool, never by the provider.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const options = JSON.parse(process.argv[2]);
const git = async cwd => {
  const child = Bun.spawn(['/usr/bin/git', 'rev-parse', 'HEAD'], { cwd, env: process.env, stdout: 'pipe', stderr: 'pipe' });
  const [text, diagnostic, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  assert.equal(code, 0, diagnostic);
  return text.trim();
};
const started = { task: options.task, pid: process.pid, cwd: process.cwd(), started_at: Date.now() };
await writeFile(join(options.gate, `${options.task}.started.json`), JSON.stringify(started), { flag: 'wx', mode: 0o600 });
// Fixture synchronization, not an agent retry/restart policy. Both real bash tools
// must reach this barrier before the observer permits either measurement.
const deadline = Date.now() + 30000;
let release, terminalPredecessor;
while (!release) {
  assert.ok(Date.now() < deadline, 'Fixture measurement barrier timed out');
  try { release = JSON.parse(await readFile(join(options.gate, 'release.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; await Bun.sleep(20); }
}
if (options.hold) {
  while (true) {
    assert.ok(Date.now() < deadline, 'Fixture completion-order barrier timed out');
    try {
      terminalPredecessor = JSON.parse(await readFile(join(options.gate, `${options.task}-continue.json`), 'utf8')).predecessor;
      break;
    }
    catch (error) { if (error.code !== 'ENOENT') throw error; await Bun.sleep(20); }
  }
}
const samples = (await readFile('samples.txt', 'utf8')).trim().split('\n').map(Number);
assert.deepEqual(samples, [3, 5]);
const ordered = options.reverse ? [...samples].reverse() : samples;
const files = {};
for (const path of ['omp/skills/swarm/SKILL.md', 'omp/docs/harness/omp.md', 'adapters/omp.md', 'upstream.lock.json']) {
  files[path] = createHash('sha256').update(await readFile(join(options.consumer, path))).digest('hex');
}
const witness = { task: options.task, source_sha: await git(process.cwd()), consumer_sha: await git(options.consumer), files,
  ...(options.slot ? { slot: options.slot, original_task: options.original_task, replacement_parent: options.replacement_parent ?? null,
    attempt: options.attempt, terminal_predecessor: terminalPredecessor ?? null } : {}),
  method: options.reverse ? 'sum/reverse-file-order/2' : 'sum/file-order/2', sample_unit: 'one integer line', sample_count: ordered.length,
  samples: ordered, value: ordered.reduce((sum, value) => sum + value, 0), pid: process.pid, cwd: process.cwd(),
  started_at: started.started_at, released_at: release.released_at, measured_at: Date.now() };
console.log(`FABRIC_SKILL_WITNESS_BEGIN\n${JSON.stringify(witness, null, 2)}\nFABRIC_SKILL_WITNESS_END`);

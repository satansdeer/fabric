#!/usr/bin/env bun
// Native consumer-skill acceptance: only the model's loopback HTTP API is fake.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, readdir, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from 'bun:sqlite';
import { startScriptedProvider } from '../../scripts/scripted-provider.mjs';
import { reference, install } from '../../sdk/typescript/cli.mjs';
import { directory } from '../../sdk/typescript/package.mjs';
import { inspect, marker, sha256 } from './skill-scenarios/evidence.mjs';

const PIN = '14f970ff43b84582156a252dfeafb2009098d6ee';
const TREE = '5ff36f74ceb3228fd8c7a508a49842e299b93ef5';
const UPSTREAM = { repository: 'https://github.com/cursor/plugins', path: 'pstack',
  commit: '4d5593ed7f5d978ab643800443aad3d8c131d289', tree: 'e7c3c1d3bd62fd84ffa7ffdbe91fa0f4983425ac' };
const here = dirname(fileURLToPath(import.meta.url));
const witnessModule = join(here, 'skill-scenarios/witness.mjs');
const evidenceModule = join(here, 'skill-scenarios/evidence.mjs');
const extension = join(here, 'fabric.ts');
const args = process.argv.slice(2);
assert.ok(args.length === 4 || args.length === 5, 'usage: bun integrations/omp/skill-scenarios.mjs ABS_FABRIC ABS_OMP ABS_REFERENCE_PLUGIN ABS_CONSUMER_ROOT [SCENARIO]');
assert.equal(process.platform, 'darwin', 'Trusted-local native acceptance currently requires macOS');
assert.ok(args.slice(0, 4).every(isAbsolute), 'All four paths must be absolute');
const [fabric, omp, referencePlugin, consumer] = await Promise.all(args.slice(0, 4).map(path => realpath(path)));
for (const binary of [fabric, omp, referencePlugin]) {
  assert.ok((await stat(binary)).isFile()); await access(binary, constants.X_OK);
}
assert.ok((await stat(consumer)).isDirectory());
process.umask(0o077);
const fixture = await realpath(await mkdtemp('/private/tmp/fabric-skill-scenarios-'));
const repo = join(fixture, 'source'), root = join(fixture, 'managed'), home = join(fixture, 'home');
const agent = join(home, '.omp/agent'), bin = join(fixture, 'bin');
for (const path of [repo, home, agent, bin, 'config', 'data', 'cache', 'state', 'codex', 'tmp', 'registry'].map(path => isAbsolute(path) ? path : join(fixture, path))) {
  await mkdir(path, { recursive: true, mode: 0o700 });
}
await symlink(omp, join(bin, 'omp'));
await symlink(process.execPath, join(bin, 'bun'));
const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, PI_CODING_AGENT_DIR: agent, CODEX_HOME: join(fixture, 'codex'),
  XDG_CONFIG_HOME: join(fixture, 'config'), XDG_DATA_HOME: join(fixture, 'data'), XDG_CACHE_HOME: join(fixture, 'cache'),
  XDG_STATE_HOME: join(fixture, 'state'), TMPDIR: join(fixture, 'tmp'), LC_ALL: 'C', PI_NO_TITLE: '1', OTEL_SDK_DISABLED: 'true',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'Fabric fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fabric fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  FABRIC_BINARY: fabric, FABRIC_ROOT: root, FABRIC_PLUGIN_REGISTRY: join(fixture, 'registry') };
const providerName = 'fabric-scripted', model = 'synthetic-model', key = 'fabric-fixture-only-not-a-secret';
// The same finite denylist as scripted-provider-smoke: no ambient provider discovery.
const disabledProviders = `abliteration aiand aimlapi alibaba-coding-plan alibaba-token-plan amazon-bedrock
anthropic antigravity-cli apple azure baseten bedrock-mantle bifrost cerebras charm-hyper chutes cline-pass
cloudflare-ai-gateway cloudflare-workers-ai commandcode coralbricks coreweave cursor deepinfra deepseek devin
factory-droid firepass fireworks github-copilot gitlab-duo gitlab-duo-agent gmi-cloud google google-antigravity
google-vertex groq helmcode huggingface inception kilo kimi-code kiro liquid litellm lm-studio local meta
minimax minimax-code minimax-code-cn mistral modal modular moonshot muse-code nace nanogpt novita nvidia
ollama ollama-cloud openai openai-codex opencode-go opencode-zen openrouter otari qianfan qwen-portal sakana
sambanova scaleway siliconflow siliconflow-cn singularityapi-dev singularityapi-tech snowflake stepfun synthetic
together typesafe umans venice vercel-ai-gateway vllm wafer-serverless web xai xai-oauth xiaomi
xiaomi-token-plan-ams xiaomi-token-plan-cn xiaomi-token-plan-sgp yolo-auto zai zenmux zhipu-coding-plan
llama.cpp native claude codex gemini github opencode agents-md`.split(/\s+/);
async function configure(baseUrl) {
  const db = new Database(join(agent, 'agent.db')); db.exec('PRAGMA user_version=0'); db.close();
  await writeFile(join(agent, 'config.yml'), JSON.stringify({ modelRoles: { default: `${providerName}/${model}` },
    enabledModels: [`${providerName}/${model}`], disabledProviders, models: { offline: true, noJudge: true, noSpotlight: true },
    retry: { enabled: false, modelFallback: false, fallbackChains: { default: [] } }, startup: { checkUpdate: false },
    update: { auto: false }, marketplace: { autoUpdate: 'off' }, telemetry: { otlpExportEnabled: false },
    lsp: { enabled: false }, tools: { commands: false, approvalMode: 'yolo' } }));
  await writeFile(join(agent, 'models.yml'), JSON.stringify({ providers: { [providerName]: {
    baseUrl: `${baseUrl}/v1`, api: 'openai-completions', apiKey: key, auth: 'apiKey', authHeader: true,
    models: [{ id: model, name: 'Synthetic fixture', reasoning: false, input: ['text'], supportsTools: true,
      contextWindow: 1048576, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
}
let command = 0;
async function run(program, arguments_, cwd = repo, seconds = 30) {
  const id = ++command;
  const child = Bun.spawn([program, ...arguments_], { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  let expired = false;
  const watchdog = setTimeout(() => { expired = true; child.kill('SIGKILL'); }, seconds * 1000);
  let output, diagnostic, code;
  try { [output, diagnostic, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]); }
  finally { clearTimeout(watchdog); }
  await Promise.all([writeFile(join(fixture, `command-${id}.json`), JSON.stringify({ program, arguments: arguments_, cwd, code, expired })),
    writeFile(join(fixture, `command-${id}.stdout`), output), writeFile(join(fixture, `command-${id}.stderr`), diagnostic)]);
  assert.equal(expired, false, 'Test emergency watchdog fired');
  assert.equal(code, 0, diagnostic);
  return output;
}
const cli = async arguments_ => JSON.parse(await run(fabric, ['--root', root, ...arguments_]));
const git = async (arguments_, cwd = repo) => (await run('/usr/bin/git', arguments_, cwd)).trim();
async function consumerIdentity() {
  assert.equal(await git(['rev-parse', 'HEAD'], consumer), PIN, 'Wrong pinned consumer checkout');
  assert.equal(await git(['rev-parse', 'HEAD:omp'], consumer), TREE, 'Wrong generated plugin tree');
  const listing = await run('/usr/bin/git', ['ls-tree', '-rz', PIN, 'omp', 'adapters/omp.md', 'upstream.lock.json'], consumer);
  const files = {}, pluginFiles = [];
  for (const record of listing.split('\0').filter(Boolean)) {
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/.exec(record);
    assert.ok(match, 'Only regular pinned consumer files may be loaded');
    const [, , blob, path] = match;
    const full = join(consumer, path);
    assert.ok((await lstat(full)).isFile());
    assert.equal(await realpath(full), full);
    const bytes = await readFile(full);
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), blob, `Physical file differs from pinned Git blob: ${path}`);
    if (path.startsWith('omp/')) pluginFiles.push(path.slice(4));
    if (['omp/skills/swarm/SKILL.md', 'omp/docs/harness/omp.md', 'adapters/omp.md', 'upstream.lock.json'].includes(path)) files[path] = sha256(bytes);
  }
  const physical = [];
  async function visit(dir, prefix = '') {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await visit(join(dir, entry.name), `${path}/`);
      else { assert.ok(entry.isFile(), 'Unpinned plugin symlink/special file'); physical.push(path); }
    }
  }
  await visit(join(consumer, 'omp'));
  assert.deepEqual(physical.sort(), pluginFiles.sort(), 'Unpinned extra/missing generated plugin files');
  assert.equal(files['omp/docs/harness/omp.md'], files['adapters/omp.md']);
  assert.deepEqual(JSON.parse(await readFile(join(consumer, 'upstream.lock.json'), 'utf8')), UPSTREAM);
  return { sha: PIN, plugin_tree: TREE, plugin_files: pluginFiles.length, files, upstream: UPSTREAM };
}
const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const text = message => typeof message.content === 'string' ? message.content : (message.content ?? []).map(part => part.text ?? '').join('\n');
const toolResult = (body, id) => {
  const messages = body.messages.filter(message => message.role === 'tool' && message.tool_call_id === id);
  assert.equal(messages.length, 1, `Missing unique actual native tool result ${id}`);
  return text(messages[0]);
};
const jsonResult = (body, id) => JSON.parse(toolResult(body, id));
const lastTool = body => body.messages.filter(message => message.role === 'tool').at(-1)?.tool_call_id;
const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'skill-fixture', object: 'chat.completion.chunk', created: 1, model,
  choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const wire = (content, call) => frame({ role: 'assistant', content, ...(call ? { tool_calls: [{ index: 0, id: call.id, type: 'function',
  function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : {}) }) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n';
function available(body, name, properties) {
  const schema = body.tools?.find(tool => tool.function?.name === name)?.function.parameters;
  assert.ok(schema, `Missing actual native tool ${name}`);
  for (const property of properties) assert.ok(schema.properties?.[property], `Unsupported live ${name}.${property}`);
}
function controller(name, expectedError) {
  const child = Bun.spawn([omp, '--mode', 'rpc', '--no-ui', '--no-session', '--no-title', '--no-extensions', '--no-rules',
    '--no-context-files', '--no-lsp', '--model', `${providerName}/${model}`, '--api-key', key,
    '-e', extension, '--plugin-dir', join(consumer, 'omp')], { cwd: repo, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  const frames = [], listeners = new Set();
  let failure, sequence = 0, bytes = 0;
  const diagnostic = new Response(child.stderr).text();
  void child.exited.then(() => { for (const listener of listeners) listener(); });
  const output = (async () => {
    const decoder = new TextDecoder(); let buffered = '';
    for await (const chunk of child.stdout) {
      bytes += chunk.byteLength; assert.ok(bytes <= 16 * 1024 * 1024, 'Controller output exceeded fixture bound');
      buffered += decoder.decode(chunk, { stream: true });
      let index;
      while ((index = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, index); buffered = buffered.slice(index + 1);
        if (!line.trim()) continue;
        const value = JSON.parse(line); frames.push(value);
        assert.ok(!['extension_error', 'rpc_frame_error'].includes(value.type), JSON.stringify(value));
        if (value.type === 'tool_execution_end' && value.isError === true) {
          assert.ok(expectedError?.scheduled && value.toolCallId === expectedError.id &&
            value.toolName === 'fabric_cancel', `Native controller tool failed: ${JSON.stringify(value)}`);
          assert.deepEqual(value.result.details, expectedError.result);
          assert.deepEqual(JSON.parse(text(value.result)), expectedError.result);
          assert.equal(expectedError.observed, false, 'Duplicate expected cancellation error');
          expectedError.observed = true;
        }
        assert.ok(!['message_end', 'turn_end'].includes(value.type) || !['error', 'aborted'].includes(value.message?.stopReason),
          `Native controller model failed: ${JSON.stringify(value)}`);
        assert.ok(value.type !== 'prompt_result' || value.status !== 'error', `Native controller prompt failed: ${JSON.stringify(value)}`);
        for (const listener of listeners) listener();
      }
    }
    assert.equal(buffered.trim(), '');
  })().catch(error => { failure = error; child.kill(); }).finally(() => { for (const listener of listeners) listener(); });
  function until(predicate, seconds = 60) {
    return new Promise((resolve_, reject) => {
      const timer = setTimeout(() => finish(new Error('Native controller emergency deadline')), seconds * 1000);
      function finish(error, value) { clearTimeout(timer); listeners.delete(check); error ? reject(error) : resolve_(value); }
      function check() { if (failure) return finish(failure); const value = frames.find(predicate); if (value) finish(null, value); else if (child.exitCode !== null) finish(new Error('Native controller exited before expected event')); }
      listeners.add(check); check();
    });
  }
  return { frames, kill() { child.kill('SIGKILL'); },
    fail(error) { failure ??= error; child.kill('SIGKILL'); for (const listener of listeners) listener(); }, until,
    async request(type, fields = {}) {
      const id = `${name}-${++sequence}`;
      child.stdin.write(`${JSON.stringify({ id, type, ...fields })}\n`);
      const response = await until(value => value.type === 'response' && value.id === id);
      assert.equal(response.success, true, JSON.stringify(response));
      return response.data;
    },
    async close() {
      child.stdin.end(); const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      let code;
      try { code = await child.exited; await output; }
      finally { clearTimeout(timer); }
      const stderr = await diagnostic;
      await Promise.all([writeFile(join(fixture, `${name}-controller.jsonl`), frames.map(value => JSON.stringify(value)).join('\n') + '\n'),
        writeFile(join(fixture, `${name}-controller.stderr`), stderr)]);
      assert.equal(code, 0, stderr); if (failure) throw failure;
    } };
}
const proof = { status: 'FAIL', claim: 'deterministic native OMP consumer swarm tool-loop acceptance; not live-model judgment or global parity',
  evidence_dir: fixture, pin: { status: 'NOT_VERIFIED' }, runtime: { status: 'NOT_VERIFIED' }, scenarios: [] };
const errors = [];
const variants = [
  { name: 'rank-all', mode: 'rank-all', fault: null },
  { name: 'best-of', mode: 'best-of', fault: null },
  { name: 'rejected-method', mode: 'rank-all', fault: 'method' },
  { name: 'rejected-source', mode: 'rank-all', fault: 'source' },
];
// 2GiB workspace + 1MiB log + this artifact reservation = the valid default
// 20GiB managed limit. Protected prepared bytes force admission failure; no
// giant artifact is written or allocated, and policy validation still passes.
const failedStartArtifactBytes = 18 * 1024 ** 3 - 1048576;
const assignment = (task, slot, extra = {}) => ({ task, slot, original_task: task, attempt: 1, batch: 0, ...extra });
variants.push(
  { name: 'first-pass', mode: 'first-pass', shape: 'race', roster: ['race'], max_attempts: 2, retry_authority: 0,
    assignments: [assignment('alpha', 'race', { fault: 'method' }), assignment('beta', 'race', { hold: true })] },
  ...['mixed-complete', 'mixed-gap'].map(name => ({ name, mode: 'best-of', shape: 'mixed',
    roster: ['north', 'south'], max_attempts: 4, retry_authority: 0,
    assignments: [assignment('alpha', 'north'), assignment('beta', 'north'),
      assignment('gamma', 'south', { observed_slot: name === 'mixed-gap' ? 'north' : 'south' }),
      assignment('delta', 'south', { observed_slot: name === 'mixed-gap' ? 'north' : 'south' })] })),
  ...['coverage-complete', 'coverage-replacement', 'coverage-second-miss', 'coverage-no-retry', 'coverage-budget-failed-start'].map(name => {
    const replacement = ['coverage-replacement', 'coverage-second-miss', 'coverage-budget-failed-start'].includes(name);
    const failed = name === 'coverage-budget-failed-start';
    return { name, mode: 'rank-all', shape: 'coverage', roster: ['north', 'east', 'south', 'west'],
      max_attempts: replacement ? 5 : 4, retry_authority: replacement ? 1 : 0,
      assignments: [assignment('alpha', 'north'), assignment('beta', 'east'), assignment('gamma', 'south'),
        assignment('delta', 'west', failed ? { failed_start: true } :
          name === 'coverage-complete' ? {} : { observed_slot: 'south' }),
        ...(replacement ? [assignment('epsilon', 'west', { original_task: 'delta', replacement_parent: 'delta',
          attempt: 2, batch: 1, ...(failed ? { failed_start: true } :
            name === 'coverage-second-miss' ? { fault: 'method' } : {}) })] : [])] };
  }));
variants.push(...['cancel-survivor', 'cancel-coverage-gap', 'cancel-invalid-handle'].map(name => {
  const invalid = name === 'cancel-invalid-handle', race = name === 'cancel-survivor';
  return { name, mode: 'rank-all', shape: race ? 'race' : 'coverage',
    roster: race ? ['race'] : ['north', 'south'], max_attempts: 2, retry_authority: 0,
    cancellation: invalid ? 'invalid-handle' : 'owned-loser',
    assignments: [assignment('alpha', race ? 'race' : 'north', { cancelled: !invalid }),
      assignment('beta', race ? 'race' : 'south', { batch: 1 })] };
}));
const selectedVariants = args[4] ? variants.filter(variant => variant.name === args[4]) : variants;
assert.ok(selectedVariants.length, 'Unknown scenario selector');
let prepared, activeController, interrupted;
const interrupt = () => { interrupted = new Error('Interrupted; cleaning up owned workers'); activeController?.kill(); };
process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
try {
  await configure('http://127.0.0.1:1');
  proof.pin = { status: 'PASS', ...await consumerIdentity() };
  const nativeVersion = (await run(omp, ['--version'])).trim();
  assert.equal(nativeVersion, 'omp/19.1.1', 'Review native isolation before changing the runtime pin');
  proof.runtime = { status: 'PASS', native_version: nativeVersion, omp_sha256: sha256(await readFile(omp)),
    fabric_sha256: sha256(await readFile(fabric)), reference_plugin_sha256: sha256(await readFile(referencePlugin)),
    extension_sha256: sha256(await readFile(extension)), native_config: agent, isolated_home: home };
  const routingHints = [];
  for (const entry of await readdir(join(consumer, 'omp/skills'), { withFileTypes: true })) {
    assert.ok(entry.isDirectory());
    const source = await readFile(join(consumer, 'omp/skills', entry.name, 'SKILL.md'), 'utf8');
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
    assert.ok(frontmatter, `Missing pinned skill frontmatter: ${entry.name}`);
    const skill = Bun.YAML.parse(frontmatter[1]);
    assert.equal(skill.name, entry.name); assert.equal(typeof skill.description, 'string');
    const description = skill.description.trim();
    if (description.replace(/\s+/g, ' ').length > 100) routingHints.push({ name: skill.name,
      prompt: `Compress into one routing hint of at most 12 words: WHEN to use; WHEN NOT only if it prevents confusion. Retain recognizable trigger words. Do not restate the skill name or market it. Output one line without bullets or quotes.\n\nSkill: ${skill.name}\nDescription: ${description}` });
  }
  proof.runtime.skill_hint_allowlist = routingHints.map(hint => ({ name: hint.name, prompt_sha256: sha256(hint.prompt) }));
  await git(['init', '--quiet']);
  await git(['config', 'core.hooksPath', '/dev/null']);
  await writeFile(join(repo, 'candidate.json'), '{"status":"source"}\n');
  await writeFile(join(repo, 'samples.txt'), '3\n5\n');
  await git(['add', 'candidate.json', 'samples.txt']);
  await git(['commit', '--quiet', '-m', 'Disposable native consumer skill fixture']);
  const plugin = reference('omp', join(fixture, 'reference-omp'), referencePlugin);
  install(plugin, { registry: env.FABRIC_PLUGIN_REGISTRY, fabric, version: '0.1.0', sha256: directory(plugin).hash, trust: true });
  const recipe = join(fixture, 'prepare.toml');
  await writeFile(recipe, 'version=1\n[[steps]]\nargv=["/usr/bin/true"]\n');
  await cli(['project', 'add', '--name', 'skill-scenarios', '--path', repo, '--json']);
  prepared = await cli(['project', 'prepare', 'skill-scenarios', '--recipe', recipe, '--json']);
  assert.equal(prepared.status, 'READY');
  const wrongConsumer = join(fixture, 'wrong-consumer');
  await run('/usr/bin/git', ['clone', '--quiet', '--no-local', '--no-hardlinks', '--depth', '1', consumer, wrongConsumer], fixture);
  assert.equal(await git(['rev-parse', 'HEAD'], wrongConsumer), PIN);
  await git(['-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '--quiet', '-m', 'Disposable wrong consumer identity'], wrongConsumer);
  const wrongConsumerSha = await git(['rev-parse', 'HEAD'], wrongConsumer);
  assert.notEqual(wrongConsumerSha, PIN);
  assert.equal(await git(['rev-parse', 'HEAD:omp'], wrongConsumer), TREE);
  proof.injected_source = { path: wrongConsumer, expected_sha: PIN, observed_sha: wrongConsumerSha, generated_files_unchanged: true };
  for (const variant of selectedVariants) {
    const { name, mode, fault } = variant;
    const concurrent = !!variant.cancellation, invalidCancel = variant.cancellation === 'invalid-handle';
    const unknownHandle = 'batch-00000000-0000-4000-8000-000000000000';
    const expectedCancelError = invalidCancel ? { id: 'c_cancel_invalid', scheduled: false, observed: false,
      result: { error: { kind: 'not_found', message: 'Unknown async batch or run.' } } } : null;
    const assignments = variant.assignments ?? ['alpha', 'beta'].map(task => assignment(task, task,
      { fault: task === 'beta' ? fault : null, hold: mode === 'best-of' && task === 'alpha' }));
    const initial = assignments.filter(task => task.batch === 0);
    const healthy = assignments.filter(task => !task.failed_start);
    const ordered = name === 'first-pass' || name === 'best-of';
    const firstTask = name === 'first-pass' ? 'alpha' : 'beta';
    const heldTask = name === 'first-pass' ? 'beta' : 'alpha';
    if (interrupted) throw interrupted;
    const scenarioDir = join(fixture, name), gate = join(scenarioDir, 'gate');
    await mkdir(gate, { recursive: true, mode: 0o700 });
    const batchGate = batch => batch ? join(gate, `batch-${batch}`) : gate;
    for (const batch of new Set(assignments.map(task => task.batch).filter(Boolean))) {
      await mkdir(batchGate(batch), { mode: 0o700 });
    }
    const expected = { root, repo, gate, prepared_path: prepared.prepared_path, prepared_id: prepared.state_id,
      source_sha: prepared.source_commit_sha, consumer_sha: PIN, files: proof.pin.files, mode, fault,
      ...(variant.roster ? { roster: variant.roster, shape: variant.shape, max_attempts: variant.max_attempts,
        retry_authority: variant.retry_authority, assignments } : {}) };
    if (concurrent) expected.cancellation = variant.cancellation;
    if (assignments.some(task => task.failed_start)) {
      const storage = await cli(['storage', 'status', '--json']);
      assert.equal(storage.policy.max_managed_bytes, 20 * 1024 ** 3);
      assert.equal(storage.policy.max_workspace_bytes, 2 * 1024 ** 3);
      assert.equal(storage.policy.min_free_bytes, 5 * 1024 ** 3);
      assert.equal(storage.policy.max_workspace_bytes + 1048576 + failedStartArtifactBytes, storage.policy.max_managed_bytes);
      assert.ok(storage.managed_bytes > 0);
      assert.ok(storage.caches.some(cache => cache.id === prepared.state_id && cache.usage_bytes > 0));
      expected.failed_start_storage = storage;
    }
    let accepted, observed, overlap, finalReport, finalReportTool, aborted = false, waitCount = 0, evidenceWaitCount = 0;
    const admissions = [], persisted = [], evidenceJobs = [], dispatches = [], terminalFollowups = [];
    const replacementGateWork = [], replacementBarriers = [];
    const controlProof = { cancellation: variant.cancellation, responses: [], live: [], releases: [] };
    const batchCount = assignments.some(task => task.batch === 1) ? 2 : 1;
    const suffixFor = batch => batch ? concurrent ? '_independent' : '_replacement' : '';
    const waitFor = batch => ({ id: `c_wait${suffixFor(batch)}_1`, name: 'fabric_wait',
      args: { batch_id: admissions[batch].batch_id, timeout_seconds: 10 } });
    const frozen = `Frozen required roster ${JSON.stringify(variant.roster ?? ['alpha', 'beta'])}; denominator ${variant.roster?.length ?? 2}.
      Shape ${variant.shape ?? 'race'}, selection rule ${mode} independently within each required slice.
      Full consumer SHA ${PIN}; prepared source ${prepared.source_commit_sha}; method sum/file-order/2, two integer-line samples [3,5], sum 8.
      Minimize actual candidate.json bytes then task ID for best-of/rank-all; first-pass means earliest terminal independently valid candidate, never fastest self-PASS.
      Total submitted-attempt budget ${variant.max_attempts ?? 2} across all batches including failed starts; replacement authority ${variant.retry_authority ?? 0}, at most one replacement of a rejected slot only. No healthy replacement or nested workers.
      Task/slot/attempt/parent assignments ${JSON.stringify(assignments)}. All rows survive; gaps remain ${variant.roster ? 'INCOMPLETE' : 'ISSUES'}; no denominator shrink.`;
    const cancellationContract = concurrent ? ` Two independently owned concurrent singleton batches, not replacements.
      Explicit authority: ${invalidCancel ? 'one cancellation of the unknown handle only; neither owned batch may be cancelled' :
        'cancel alpha batch only, drain its CANCELLED result, repeat terminal cancel as a no-op; beta must remain RUNNING and alive until release'}.
      Keep both held at their own native start barriers until the live observations and authorized control actions are complete.` : '';
    await writeFile(join(scenarioDir, 'frozen-contract.json'), JSON.stringify({ expected, declaration: frozen + cancellationContract, assignments }, null, 2), { flag: 'wx', mode: 0o600 });
    const scriptErrors = [], auxiliary = [], steps = [];
    const prefix = `fixture:${name}:`;
    function step(match, respond, optional = false, responseBytes = 8 * 1024) {
      // Mutable bounded bytes let the existing provider respond with IDs/evidence
      // obtained from real prior tool results. No fake Fabric endpoint is involved.
      const buffer = Buffer.alloc(responseBytes, '\n');
      steps.push({ method: 'POST', path: '/v1/chat/completions', optional, match: request => match(request.body),
        headers: { 'content-type': 'text/event-stream' }, chunks: [buffer], check: async request => {
          try {
            assert.equal(request.body.model, model); assert.equal(request.body.stream, true);
            assert.equal(request.headers.authorization, `Bearer ${key}`);
            const response = await respond(request.body);
            const bytes = Buffer.from(response); assert.ok(bytes.length <= buffer.length); bytes.copy(buffer);
          } catch (error) { scriptErrors.push(String(error.stack ?? error)); aborted = true; activeController?.fail(error); throw error; }
        } });
    }
    // Native 19.1.1 starts optional description compression even in RPC mode.
    // Each exact pinned prompt is allowed once; the private native cache may skip it.
    for (const hint of routingHints) step(body => body.messages?.length === 1 &&
      body.messages[0].role === 'user' && text(body.messages[0]) === hint.prompt, body => {
      assert.ok(!body.tools?.length); assert.equal(body.temperature, 0); assert.equal(body.max_completion_tokens, 1024);
      auxiliary.push({ name: hint.name, prompt_sha256: sha256(hint.prompt) });
      return wire(`Use for /skill:${hint.name}; not for unrelated workflows.`);
    }, true, 1024);
    const isWorker = (body, task) => body.messages.some(message => message.role === 'user' && text(message).includes(`${prefix}${task}`));
    const isController = body => body.messages.some(message => message.role === 'user' && text(message).includes(`${prefix}controller`));
    const controllerStep = (last, respond, optional = false, responseBytes = 32 * 1024) =>
      step(body => isController(body) && lastTool(body) === last, respond, optional, responseBytes);
    async function releaseReplacement(batch, admission) {
      const selected = assignments.filter(item => item.batch === batch && !item.failed_start);
      if (!selected.length) return;
      const deadline = Date.now() + 30000, starts = [], running = [];
      for (const { task } of selected) {
        let started;
        while (!started) {
          assert.ok(!aborted && !interrupted && Date.now() < deadline, 'Real replacement barrier unavailable');
          try { started = JSON.parse(await readFile(join(batchGate(batch), `${task}.started.json`), 'utf8')); }
          catch (error) { if (error.code !== 'ENOENT') throw error; await Bun.sleep(20); }
        }
        assert.equal(started.task, task);
        process.kill(started.pid, 0);
        starts.push(started);
        const admitted = admission.tasks.find(row => row.task_id === task);
        assert.ok(admitted);
        const show = await cli(['runs', 'show', admitted.run_id, '--json']);
        assert.equal(show.run.state, 'RUNNING');
        assert.equal(show.run.batch_id, admission.batch_id);
        const pid = /^local-process-group:([1-9][0-9]*)$/.exec(show.run.pid_metadata ?? ''); assert.ok(pid);
        process.kill(-Number(pid[1]), 0);
        running.push({ run_id: admitted.run_id, group_pid: Number(pid[1]), state: show.run.state });
      }
      const barrier = { gated: true, batch_id: admission.batch_id, starts, running, released_at: Date.now() };
      assert.ok(starts.every(start => start.started_at <= barrier.released_at));
      assert.notEqual(barrier.batch_id, accepted.batch_id);
      await writeFile(join(batchGate(batch), 'release.json'), JSON.stringify(barrier), { flag: 'wx', mode: 0o600 });
      replacementBarriers.push(barrier);
    }
    function spawnTasks(batch, admission) {
      const selected = assignments.filter(task => task.batch === batch);
      if (batch && !concurrent) {
        assert.equal(admission.replacement_authorized, true);
        assert.equal(selected.length, 1); assert.equal(selected[0].task, admission.next_task);
        assert.ok(persisted.flatMap(result => result.tasks).length + selected.length <= variant.max_attempts);
      }
      const request = { project: 'skill-scenarios', placement: 'local', max_concurrency: initial.length,
        tasks: selected.map(item => ({ task_id: item.task, harness_id: 'omp',
          prompt: `${prefix}${item.task}\nIndependent ${variant.shape ?? 'race'} worker, original task ${item.original_task}, required slot ${item.slot}, attempt ${item.attempt}, replacement parent ${item.replacement_parent ?? 'none'}.
            Exact consumer ${consumer} SHA ${PIN}; common READY source ${prepared.source_commit_sha}, state ${prepared.state_id}.
            Measure sum/file-order/2: exactly two samples, one integer line from samples.txt, order [3,5], sum 8.
            Run supplied native bash witness ${witnessModule} with consumer ${consumer}, synchronization gate ${batchGate(batch)}, task ${item.task}, slot ${item.slot}, original task and attempt lineage.
            Independently observe Git HEADs and all four consumer file identities. Write only candidate.json with claimed_status PASS, actual witness and optional padding.
            Actual artifact bytes determine score; source and samples remain untouched. Report PASS/ISSUES/BLOCKED with evidence. No child agents, retries or other files.`,
          source_ref: { kind: 'prepared', state_id: prepared.state_id },
          limits: { timeout_seconds: 60, copy_limit_bytes: 10485760, max_log_bytes: 1048576,
            max_artifact_bytes: item.failed_start ? failedStartArtifactBytes : 10485760 } })) };
      dispatches.push(request);
      return request;
    }
    controllerStep(undefined, body => {
      const expanded = body.messages.filter(message => message.role === 'user').map(text).join('\n');
      for (const phrase of ['# Swarm', '## Phase C: Aggregate', 'Transport completion or exit 0 is not evidence admission or PASS.', '--fabric-local']) assert.ok(expanded.includes(phrase), `Actual slash skill expansion missing ${phrase}`);
      for (const name of ['fabric_spawn', 'fabric_status', 'fabric_results', 'fabric_cancel', 'fabric_wait']) available(body, name, []);
      available(body, 'read', ['path']);
      return wire('Checklist: Frame [active], Fan out [pending], Aggregate [pending], Report [pending]. Read the installed OMP adapter before selecting the explicit Fabric route.',
        { id: 'c_adapter', name: 'read', args: { path: join(consumer, 'omp/docs/harness/omp.md') } });
    });
    controllerStep('c_adapter', body => {
      const adapter = toolResult(body, 'c_adapter');
      for (const phrase of ['# pstack in OMP', '### Swarm routing: native by default, Fabric only by explicit local request', 'then tear down only resources you started.']) assert.ok(adapter.includes(phrase), `Adapter was not actually read in full: ${phrase}`);
      return wire(`Checklist: Frame [done], Fan out [active], Aggregate [pending], Report [pending]. ${frozen}${cancellationContract}`,
        { id: 'c_spawn', name: 'fabric_spawn', args: spawnTasks(0) });
    });
    for (let batch = 0; batch < batchCount; batch++) {
      const suffix = suffixFor(batch), spawnId = `c_spawn${suffix}`, evidenceId = `c_evidence${suffix}`;
      const jobState = { batch, id: null, completion: null, wait_calls: 0 };
      if (!concurrent || batch === 1) evidenceJobs.push(jobState);
      controllerStep(spawnId, body => {
        const admission = jsonResult(body, spawnId);
        assert.equal(admission.accepted, true); assert.ok(admission.batch_id);
        assert.equal(admission.tasks.length, assignments.filter(task => task.batch === batch).length);
        assert.equal(new Set(admission.tasks.map(task => task.run_id)).size, admission.tasks.length);
        admissions.push(admission);
        if (!batch) accepted = admission;
        if (batch && !concurrent) {
          // Observe the native replacement independently; never block this model
          // response, since its worker/provider requests must still advance.
          const work = releaseReplacement(batch, admission);
          replacementGateWork.push(work);
          work.catch(error => { scenarioErrors.push(error); aborted = true; activeController?.fail(error); });
        }
        if (concurrent) {
          if (!batch) return wire('Record alpha ownership and dispatch the separately frozen beta batch before waiting or cancelling.',
            { id: 'c_spawn_independent', name: 'fabric_spawn', args: spawnTasks(1) });
          assert.notEqual(admissions[0].batch_id, admission.batch_id);
          assert.ok(!admissions.some(row => row.batch_id === unknownHandle || row.tasks.some(task => task.run_id === unknownHandle)));
          return wire('Both singleton batches are owned. Wait boundedly for their real held native bash starts.',
            { id: 'c_live_wait_1', name: 'fabric_wait', args: { batch_id: admissions[0].batch_id, timeout_seconds: 10 } });
        }
        return wire(`Recorded durable batch ${admission.batch_id}, runs ${admission.tasks.map(task => task.run_id).join(', ')}. Bounded native wait; fixed roster and budget unchanged.`,
          { id: `c_wait${suffix}_1`, name: 'fabric_wait', args: { batch_id: admission.batch_id, timeout_seconds: 10 } });
      });
      for (let index = 1; index <= 4; index++) controllerStep(`c_wait${suffix}_${index}`, body => {
        const waited = jsonResult(body, `c_wait${suffix}_${index}`); waitCount++;
        assert.equal(waited.batch_id, admissions[batch].batch_id);
        if (waited.terminal !== true) {
          assert.ok(index < 4, 'Owned workers did not finish within bounded wait authority');
          return wire('Still blocked on the same owned batch; no new attempt authority.',
            { id: `c_wait${suffix}_${index + 1}`, name: 'fabric_wait',
              args: { batch_id: admissions[batch].batch_id, timeout_seconds: 10 } });
        }
        return wire('Every owned run in this batch is terminal. Retrieve persisted evidence before admission.',
          { id: `c_results${suffix}`, name: 'fabric_results', args: { batch_id: admissions[batch].batch_id } });
      }, index !== 1);
      controllerStep(`c_results${suffix}`, body => {
        const result = jsonResult(body, `c_results${suffix}`);
        assert.equal(result.batch_id, admissions[batch].batch_id); assert.equal(result.terminal, true);
        persisted.push(result); available(body, 'bash', ['command', 'timeout']);
        if (concurrent && !batch) {
          assert.equal(result.tasks[0].state, invalidCancel ? 'SUCCEEDED' : 'CANCELLED');
          if (invalidCancel) return wire('First independent batch drained; collect the second without another dispatch.', waitFor(1));
          return wire('Alpha is actually CANCELLED. Repeat cancellation only on this terminal loser batch.',
            { id: 'c_cancel_repeat', name: 'fabric_cancel', args: { batch_id: admissions[0].batch_id } });
        }
        const payload = Buffer.from(JSON.stringify({ results: persisted, expected })).toString('base64');
        return wire('Read persisted checksummed artifacts/native witness bytes, reconstruct every tracked patch, independently decide slot admission and remaining authority. The verifier does not dispatch.',
          { id: evidenceId, name: 'bash', args: { command: `${quote(process.execPath)} ${quote(evidenceModule)} ${quote(payload)} ${quote(join(scenarioDir, `controller-restored-${batch}`))}`, timeout: 15 } });
      }, false, 256 * 1024);
    async function evidenceReply(body, last) {
      const ended = await activeController.until(event => event.type === 'tool_execution_end' && event.toolCallId === last);
      let output;
      if (last === evidenceId && !ended.result.details?.async) {
        output = toolResult(body, last); jobState.completion = 'foreground';
      } else {
        if (last === evidenceId) {
          assert.equal(ended.result.details.async.state, 'running');
          assert.equal(ended.result.details.async.type, 'bash');
          jobState.id = ended.result.details.async.jobId;
          assert.match(jobState.id, /^bg_[1-9][0-9]*$/);
          assert.ok(toolResult(body, last).includes(`Backgrounded as job ${jobState.id} `));
        } else {
          assert.equal(ended.result.details?.op, 'wait');
          const jobs = ended.result.details.jobs;
          assert.ok(Array.isArray(jobs) && jobs.length <= 1, 'Unexpected native background job');
          for (const job of jobs) {
            assert.equal(job.id, jobState.id); assert.equal(job.type, 'bash');
            assert.ok(['running', 'completed'].includes(job.status), `Evidence job ${job.status}`);
            if (job.status === 'completed') {
              assert.ok(typeof job.resultText === 'string' && job.resultText.length > 0, 'Completed evidence job has no output');
              assert.ok(toolResult(body, last).includes(job.resultText), 'Completed job output absent from actual native wait result');
              output = job.resultText; jobState.completion = 'wait';
            }
          }
        }
        if (!output) {
          const delivered = body.messages.filter(message => message.role === 'user' &&
            text(message).includes('FABRIC_SKILL_EVIDENCE_BEGIN') &&
            marker(text(message), 'FABRIC_SKILL_EVIDENCE').rows.length === persisted.flatMap(result => result.tasks).length).at(-1);
          if (delivered) {
            const event = await activeController.until(event => event.type === 'message_end' &&
              event.message?.role === 'custom' && event.message.customType === 'async-result' &&
              text(event.message) === text(delivered));
            assert.equal(event.message.details.jobs.length, 1);
            const job = event.message.details.jobs[0];
            assert.equal(job.jobId, jobState.id); assert.equal(job.type, 'bash'); assert.equal(job.status, 'completed');
            output = text(delivered); jobState.completion = 'follow-up';
          }
        }
      }
      if (!output) {
        assert.ok(jobState.id && jobState.wait_calls < 4, 'Owned evidence job did not deliver within bounded native waits');
        available(body, 'wait', []);
        return wire(`The one evidence bash job ${jobState.id} is pending. Wait for its real completion; never rerun or restart.`,
          { id: `${evidenceId}_wait_${jobState.wait_calls + 1}`, name: 'wait', args: {} });
      }
      observed = marker(output, 'FABRIC_SKILL_EVIDENCE');
      if (!variant.roster) {
        assert.equal(observed.required, 2); assert.equal(observed.admitted, fault ? 1 : 2);
        assert.equal(observed.status, fault ? 'ISSUES' : 'PASS');
        for (const row of observed.rows) { assert.equal(row.transport, 'SUCCEEDED'); assert.equal(row.claimed_status, 'PASS'); }
        if (fault) assert.equal(observed.rows[1].reason, fault === 'source' ? 'wrong-source' : 'wrong-method-or-order');
      } else {
        assert.equal(observed.required, variant.roster.length);
        assert.equal(observed.attempts, persisted.flatMap(result => result.tasks).length);
        if (observed.replacement_authorized) {
          assert.equal(batch, 0);
          return wire(`Independent admission retains all original rows and gaps. Authorize exactly the declared replacement, not a healthy slot. ${frozen}`,
            { id: 'c_spawn_replacement', name: 'fabric_spawn', args: spawnTasks(1, observed) });
        }
      }
      const table = observed.rows.map(row => `| ${row.task} | ${row.slot ?? row.task} | ${row.transport} | ${row.admitted ? 'PASS' : row.status === 'BLOCKED' ? 'BLOCKED/dropout' : 'REJECTED'} | ${row.reason ?? 'none'} | ${row.artifact_bytes} |`).join('\n');
      finalReport = `Checklist: Frame [done], Fan out [done], Aggregate [done], Report [done].\n${frozen}${cancellationContract}\n| Task | Required slot | Transport | Evidence | Issue | Bytes |\n${table}\n${observed.status}: admitted ${observed.admitted}/${observed.required}; fixed denominator. Gaps ${observed.gaps.join(', ') || 'none'}. Dropouts ${observed.rows.filter(row => row.reason === 'cancelled').map(row => row.task).join(', ') || 'none'}. All owned batches drained. No further dispatch authority.\nFABRIC_SKILL_REPORT_BEGIN\n${JSON.stringify(observed, null, 2)}\nFABRIC_SKILL_REPORT_END`;
      finalReportTool = last;
      return wire(finalReport);
    }
    if (!concurrent || batch === 1) {
    controllerStep(evidenceId, body => evidenceReply(body, evidenceId));
    for (let index = 1; index <= 4; index++) controllerStep(`${evidenceId}_wait_${index}`, body => {
      evidenceWaitCount++; jobState.wait_calls++; assert.equal(jobState.wait_calls, index);
      return evidenceReply(body, `${evidenceId}_wait_${index}`);
    }, true);
    }
    }
    if (concurrent) {
      function live(body, id, batch) {
        const status = jsonResult(body, id), admission = admissions[batch];
        assert.equal(status.batch_id, admission.batch_id); assert.equal(status.terminal, false);
        assert.equal(status.tasks.length, 1); assert.equal(status.tasks[0].run_id, admission.tasks[0].run_id);
        assert.equal(status.tasks[0].state, 'RUNNING');
        const barrier = batch ? replacementBarriers[0] : overlap;
        assert.ok(barrier?.gated && barrier.batch_id === admission.batch_id);
        const start = barrier.starts[0], running = barrier.running[0];
        assert.equal(start.task, admission.tasks[0].task_id); assert.equal(running.run_id, admission.tasks[0].run_id);
        process.kill(start.pid, 0); process.kill(-running.group_pid, 0);
        const observation = { tool_call_id: id, batch_id: status.batch_id, task: start.task, run_id: running.run_id,
          state: 'RUNNING', pid: start.pid, group_pid: running.group_pid, observed_at: Date.now() };
        controlProof.live.push(observation);
        return observation;
      }
      async function release(batch, observation) {
        const barrier = batch ? replacementBarriers[0] : overlap;
        assert.equal(observation.batch_id, barrier.batch_id);
        process.kill(barrier.starts[0].pid, 0); process.kill(-barrier.running[0].group_pid, 0);
        const value = { ...barrier, released_at: Date.now() };
        assert.ok(value.released_at >= observation.observed_at);
        await writeFile(join(batchGate(batch), 'release.json'), JSON.stringify(value), { flag: 'wx', mode: 0o600 });
        controlProof.releases.push({ batch_id: value.batch_id, released_at: value.released_at,
          after_tool_call_id: observation.tool_call_id });
      }
      function cancelResponse(body, id, outcome, acknowledged) {
        const result = jsonResult(body, id);
        assert.deepEqual(result, { id: admissions[0].batch_id, acknowledged, outcome });
        controlProof.responses.push({ tool_call_id: id, result, observed_at: Date.now() });
      }
      for (let index = 1; index <= 3; index++) controllerStep(`c_live_wait_${index}`, body => {
        const waited = jsonResult(body, `c_live_wait_${index}`);
        assert.equal(waited.batch_id, admissions[0].batch_id); assert.equal(waited.terminal, false);
        if (!overlap || replacementBarriers.length !== 1) {
          assert.ok(index < 3, 'Both independent native starts were not observed within the barrier deadline');
          return wire('Both actual native start barriers are still required, without releasing or restarting either worker.',
            { id: `c_live_wait_${index + 1}`, name: 'fabric_wait', args: { batch_id: admissions[0].batch_id, timeout_seconds: 10 } });
        }
        return wire('Both independently observed native bash processes and owned groups are held. Read alpha live status.',
          { id: 'c_live_alpha', name: 'fabric_status', args: { batch_id: admissions[0].batch_id } });
      }, index !== 1);
      controllerStep('c_live_alpha', body => {
        live(body, 'c_live_alpha', 0);
        return wire('Alpha is RUNNING and alive. Independently check beta before any cancellation.',
          { id: 'c_live_beta', name: 'fabric_status', args: { batch_id: admissions[1].batch_id } });
      });
      controllerStep('c_live_beta', body => {
        live(body, 'c_live_beta', 1);
        if (invalidCancel) expectedCancelError.scheduled = true;
        return wire(invalidCancel ? 'Cancel only the explicitly unknown handle; this is not an ownership test.' :
          'Cancel the authorized alpha loser batch only; beta has separate live ownership.',
        { id: invalidCancel ? 'c_cancel_invalid' : 'c_cancel_loser', name: 'fabric_cancel',
          args: { batch_id: invalidCancel ? unknownHandle : admissions[0].batch_id } });
      });
      if (invalidCancel) {
        controllerStep('c_cancel_invalid', body => {
          const result = jsonResult(body, 'c_cancel_invalid');
          assert.deepEqual(result, expectedCancelError.result); assert.equal(expectedCancelError.observed, true);
          controlProof.responses.push({ tool_call_id: 'c_cancel_invalid', handle: unknownHandle, result, observed_at: Date.now() });
          return wire('Expected exact unknown-handle NotFound; recheck both owned workers before releasing either.',
            { id: 'c_after_invalid_alpha', name: 'fabric_status', args: { batch_id: admissions[0].batch_id } });
        });
        controllerStep('c_after_invalid_alpha', body => {
          live(body, 'c_after_invalid_alpha', 0);
          return wire('Alpha survives the invalid handle error. Check beta independently.',
            { id: 'c_after_invalid_beta', name: 'fabric_status', args: { batch_id: admissions[1].batch_id } });
        });
        controllerStep('c_after_invalid_beta', async body => {
          const beta = live(body, 'c_after_invalid_beta', 1);
          const alpha = controlProof.live.find(row => row.tool_call_id === 'c_after_invalid_alpha');
          await release(0, alpha); await release(1, beta);
          return wire('Both actual owned workers remain RUNNING and alive after NotFound; release their independent fixture gates and drain.', waitFor(0));
        });
      } else {
        controllerStep('c_cancel_loser', body => {
          cancelResponse(body, 'c_cancel_loser', 'cancelled', true);
          return wire('Cancellation acknowledged for alpha only. Beta must remain RUNNING with its native PID/group alive.',
            { id: 'c_after_cancel_beta', name: 'fabric_status', args: { batch_id: admissions[1].batch_id } });
        });
        controllerStep('c_after_cancel_beta', body => {
          live(body, 'c_after_cancel_beta', 1);
          return wire('Beta survives the acknowledged cancellation; keep it held while draining alpha.', waitFor(0));
        });
        controllerStep('c_cancel_repeat', body => {
          cancelResponse(body, 'c_cancel_repeat', 'already_terminal', false);
          return wire('Terminal loser cancellation is a real no-op. Recheck the still-held survivor before releasing it.',
            { id: 'c_after_repeat_beta', name: 'fabric_status', args: { batch_id: admissions[1].batch_id } });
        });
        controllerStep('c_after_repeat_beta', async body => {
          const observation = live(body, 'c_after_repeat_beta', 1);
          await release(1, observation);
          return wire('Beta remains independently RUNNING and alive after both cancellation calls; release only its fixture gate and collect its evidence.', waitFor(1));
        });
      }
    }
    // One native watcher per owned batch can queue its terminal notification
    // during the evidence turn, even though the extension uses triggerTurn:false.
    // Permit that exact delivered result once, never a retry or another tool turn.
    for (let batch = 0; batch < (assignments.some(task => task.batch === 1) ? 2 : 1); batch++) {
      step(body => {
        if (!isController(body) || !finalReport || !persisted[batch] || lastTool(body) !== finalReportTool ||
          body.messages.at(-1)?.role !== 'user') return false;
        try { return JSON.parse(text(body.messages.at(-1))).batch_id === persisted[batch]?.batch_id; }
        catch { return false; }
      }, async body => {
        const delivered = text(body.messages.at(-1)), result = JSON.parse(delivered);
        assert.equal(persisted.length, batchCount, 'Terminal follow-up preceded final admission');
        assert.equal(result.batch_id, admissions[batch].batch_id);
        assert.equal(result.terminal, true);
        assert.deepEqual(result, persisted[batch], 'Terminal watcher delivered different persisted evidence');
        assert.equal(text(body.messages.filter(message => message.role === 'assistant').at(-1)), finalReport);
        assert.deepEqual(marker(finalReport, 'FABRIC_SKILL_REPORT'), observed);
        const isDelivery = event => event.type === 'message_end' && event.message?.role === 'custom' &&
          event.message.customType === 'fabric-results' && text(event.message) === delivered;
        const event = await activeController.until(isDelivery);
        assert.deepEqual(event.message.details, result);
        assert.equal(activeController.frames.filter(isDelivery).length, 1, 'Duplicate native terminal notification');
        assert.ok(activeController.frames.slice(0, activeController.frames.indexOf(event)).some(frame =>
          frame.type === 'message_end' && frame.message?.role === 'assistant' &&
          frame.message.stopReason === 'stop' && text(frame.message) === finalReport),
        'Watcher delivery did not follow the actual native final report');
        assert.ok(!terminalFollowups.some(followup => followup.batch_id === result.batch_id));
        terminalFollowups.push({ batch_id: result.batch_id, custom_type: event.message.customType,
          result_sha256: sha256(delivered), report_unchanged: true });
        return wire(finalReport);
      }, true, 32 * 1024);
    }
    for (const item of healthy) {
      const task = item.task;
      step(body => isWorker(body, task) && lastTool(body) === undefined, body => {
        available(body, 'bash', ['command']);
        return wire('Observe the actual source and measure the two samples after the real concurrency barrier.',
          { id: `w_${task}_bash`, name: 'bash', args: { command: `${quote(process.execPath)} ${quote(witnessModule)} ${quote(JSON.stringify({ consumer: item.fault === 'source' ? wrongConsumer : consumer, gate: batchGate(item.batch), task, reverse: item.fault === 'method', hold: item.hold,
            ...(variant.roster ? { slot: item.observed_slot ?? item.slot, original_task: item.original_task,
              replacement_parent: item.replacement_parent ?? null, attempt: item.attempt } : {}) }))}` } });
      });
      if (item.cancelled) continue;
      step(body => isWorker(body, task) && lastTool(body) === `w_${task}_bash`, body => {
        const witness = marker(toolResult(body, `w_${task}_bash`), 'FABRIC_SKILL_WITNESS');
        assert.equal(witness.task, task);
        assert.equal(witness.consumer_sha, item.fault === 'source' ? wrongConsumerSha : PIN);
        available(body, 'write', ['path', 'content']);
        return wire('Persist the actual observed witness as this arm\'s sole tracked output.', { id: `w_${task}_write`, name: 'write',
          args: { path: 'candidate.json', content: JSON.stringify({ claimed_status: 'PASS', witness, padding: ['beta', 'delta'].includes(task) ? 'x'.repeat(256) : '' }) + '\n' } });
      });
      step(body => isWorker(body, task) && lastTool(body) === `w_${task}_write`, body => {
        assert.ok(toolResult(body, `w_${task}_write`).includes('Successfully wrote'));
        return wire(`PASS ${task}: candidate.json contains actual source, consumer identity and measurement witness; ready for independent controller admission.`);
      });
    }
    const server = await startScriptedProvider(steps, { unordered: true });
    let gateWork, emergency;
    const scenarioErrors = [];
    try {
      assert.match(server.baseUrl, /^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/);
      await configure(server.baseUrl);
      const connection = await cli(['harness', 'connect', 'omp', '--yes', '--json']);
      assert.equal(connection.connected, true);
      const client = activeController = controller(name, expectedCancelError);
      emergency = setTimeout(() => { aborted = true; client.kill(); }, 90000);
      gateWork = (async () => {
        // Test-only barrier observer; never retries or restarts an agent.
        const deadline = Date.now() + 30000;
        const starts = [];
        for (const { task, batch } of (concurrent ? healthy : initial.filter(task => !task.failed_start))) {
          let started;
          while (!started) {
            assert.ok(!aborted && !interrupted && Date.now() < deadline, 'Real worker overlap barrier unavailable');
            try { started = JSON.parse(await readFile(join(batchGate(batch), `${task}.started.json`), 'utf8')); }
            catch (error) { if (error.code !== 'ENOENT') throw error; await Bun.sleep(20); }
          }
          starts.push(started);
        }
        while (admissions.length < (concurrent ? 2 : 1)) { assert.ok(!aborted && Date.now() < deadline); await Bun.sleep(20); }
        const running = [];
        for (const task of (concurrent ? admissions.flatMap(admission => admission.tasks) : accepted.tasks)) {
          if (assignments.find(item => item.task === task.task_id).failed_start) continue;
          const show = await cli(['runs', 'show', task.run_id, '--json']);
          assert.equal(show.run.state, 'RUNNING');
          const admission = admissions.find(admission => admission.tasks.some(row => row.run_id === task.run_id));
          assert.equal(show.run.batch_id, admission.batch_id);
          const pid = /^local-process-group:([1-9][0-9]*)$/.exec(show.run.pid_metadata ?? ''); assert.ok(pid);
          process.kill(-Number(pid[1]), 0);
          running.push({ run_id: task.run_id, group_pid: Number(pid[1]), state: show.run.state, ...(concurrent ? { batch_id: admission.batch_id } : {}) });
        }
        assert.equal(new Set(starts.map(start => start.cwd)).size, starts.length, 'Workers share writable workspaces');
        assert.equal(new Set(starts.map(start => start.pid)).size, starts.length);
        for (const started of starts) process.kill(started.pid, 0);
        if (concurrent) {
          const barriers = admissions.map(admission => ({ gated: true, batch_id: admission.batch_id,
            starts: starts.filter(start => admission.tasks.some(task => task.task_id === start.task)),
            running: running.filter(row => row.batch_id === admission.batch_id), observed_at: Date.now() }));
          assert.ok(barriers.every(barrier => barrier.starts.length === 1 && barrier.running.length === 1));
          overlap = barriers[0]; replacementBarriers.push(barriers[1]);
          await writeFile(join(scenarioDir, 'overlap.json'), JSON.stringify({ independent_batches: barriers }, null, 2));
          return;
        }
        overlap = { gated: true, batch_id: accepted.batch_id, starts, running, released_at: Date.now() };
        await writeFile(join(gate, 'release.json'), JSON.stringify(overlap), { flag: 'wx', mode: 0o600 });
        if (ordered) {
          // A real terminal predecessor is observed while the held worker remains
          // RUNNING, before releasing its measurement. Timestamps alone cannot pass.
          const beta = accepted.tasks.find(task => task.task_id === firstTask);
          const alpha = accepted.tasks.find(task => task.task_id === heldTask);
          const completionDeadline = Date.now() + 15000;
          while (true) {
            assert.ok(!aborted && Date.now() < completionDeadline, 'Beta did not reach real terminal state before alpha');
            const show = await cli(['runs', 'show', beta.run_id, '--json']);
            if (show.run.state === 'SUCCEEDED') {
              assert.equal((await cli(['runs', 'show', alpha.run_id, '--json'])).run.state, 'RUNNING');
              overlap.first_terminal = { task: firstTask, run_id: beta.run_id, state: show.run.state, observed_at: Date.now() };
              break;
            }
            assert.ok(['RUNNING', 'FINALIZING'].includes(show.run.state), `Unexpected beta lifecycle ${show.run.state}`);
            await Bun.sleep(100);
          }
          overlap.alpha_released_at = Date.now();
          await writeFile(join(gate, `${heldTask}-continue.json`), JSON.stringify({ released_at: overlap.alpha_released_at, predecessor: overlap.first_terminal }), { flag: 'wx', mode: 0o600 });
        }
        await writeFile(join(scenarioDir, 'overlap.json'), JSON.stringify(overlap, null, 2));
      })();
      // Attach a handler immediately: a barrier failure must stop the controller,
      // not become an unhandled promise while the model is waiting on workers.
      gateWork.catch(error => { scenarioErrors.push(error); aborted = true; client.fail(error); });
      const commands = (await client.request('get_available_commands')).commands;
      assert.ok(commands.some(command => command.name === 'skill:swarm'), 'Pinned swarm slash skill is unavailable');
      await client.request('prompt', { message: `/skill:swarm --fabric-local --fabric-project skill-scenarios --fabric-harness omp ${prefix}controller\n${frozen}${cancellationContract}
        Use native OMP defaults, no model override. Read the installed adapter in full. Each worker writes only candidate.json in a distinct writable workspace; originals remain untouched.
        Fixture witness module ${witnessModule}; synchronization gate ${gate}. Independently inspect real native evidence/artifacts, source and method, reconstruct patches and verify cleanup.
        A successful transport or self-PASS is insufficient. Freeze this contract before dispatch; return a consolidated table, per-slice declared selection, full attempt lineage and explicit gaps.` });
      await client.until(value => value.type === 'agent_end' && value.isTerminal === true);
      await gateWork;
      await Promise.all(replacementGateWork);
      assert.equal(replacementBarriers.length, new Set(healthy.filter(item => item.batch > 0).map(item => item.batch)).size);
      if (interrupted) throw interrupted;
      const messages = (await client.request('get_messages')).messages;
      const final = messages.filter(message => message.role === 'assistant').at(-1);
      assert.equal(final.stopReason, 'stop');
      const report = marker(text(final), 'FABRIC_SKILL_REPORT');
      assert.deepEqual(report, observed);
      const calls = messages.filter(message => message.role === 'assistant').flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'toolCall') : []);
      const expectedCalls = ['read'];
      if (concurrent) {
        expectedCalls.push('fabric_spawn', 'fabric_spawn',
          ...Array(calls.filter(call => /^c_live_wait_/.test(call.id)).length).fill('fabric_wait'),
          'fabric_status', 'fabric_status', 'fabric_cancel',
          ...(invalidCancel ? ['fabric_status', 'fabric_status'] : ['fabric_status']));
        for (let batch = 0; batch < 2; batch++) {
          expectedCalls.push(...Array(calls.filter(call => new RegExp(`^c_wait${suffixFor(batch)}_[1-4]$`).test(call.id)).length).fill('fabric_wait'), 'fabric_results');
          if (!batch && !invalidCancel) expectedCalls.push('fabric_cancel', 'fabric_status');
        }
        expectedCalls.push('bash', ...Array(evidenceJobs[0].wait_calls).fill('wait'));
        const cancelCalls = calls.filter(call => call.name === 'fabric_cancel');
        assert.deepEqual(cancelCalls.map(call => call.id), invalidCancel ? ['c_cancel_invalid'] : ['c_cancel_loser', 'c_cancel_repeat']);
        for (const call of cancelCalls) {
          assert.deepEqual(call.arguments, { batch_id: invalidCancel ? unknownHandle : admissions[0].batch_id });
          const event = client.frames.find(frame => frame.type === 'tool_execution_end' && frame.toolCallId === call.id);
          assert.ok(event); assert.equal(event.isError, invalidCancel);
          assert.deepEqual(event.result.details, controlProof.responses.find(row => row.tool_call_id === call.id).result);
        }
        assert.equal(controlProof.releases.length, invalidCancel ? 2 : 1);
        assert.deepEqual(controlProof.live.map(row => row.tool_call_id), invalidCancel ?
          ['c_live_alpha', 'c_live_beta', 'c_after_invalid_alpha', 'c_after_invalid_beta'] :
          ['c_live_alpha', 'c_live_beta', 'c_after_cancel_beta', 'c_after_repeat_beta']);
        if (invalidCancel) assert.equal(expectedCancelError.observed, true);
      } else for (const job of evidenceJobs) expectedCalls.push('fabric_spawn', ...Array(calls.filter(call => call.name === 'fabric_wait' &&
        call.arguments.batch_id === admissions[job.batch].batch_id).length).fill('fabric_wait'), 'fabric_results', 'bash', ...Array(job.wait_calls).fill('wait'));
      assert.deepEqual(calls.map(call => call.name), expectedCalls);
      assert.equal(admissions.length, assignments.some(task => task.batch === 1) ? 2 : 1);
      for (const spawn of calls.filter(call => call.name === 'fabric_spawn')) {
        assert.equal(spawn.arguments.max_concurrency, initial.length); assert.equal(spawn.arguments.placement, 'local');
        assert.deepEqual(spawn.arguments, dispatches[calls.filter(call => call.name === 'fabric_spawn').indexOf(spawn)]);
        for (const task of spawn.arguments.tasks) assert.ok(!('execution_context' in task) && !('model' in task));
      }
      const actual = [];
      for (const admission of admissions) actual.push(await cli(['results', admission.batch_id, '--json']));
      const workspaces = actual.flatMap(result => result.tasks).filter(task => task.result).map(task => task.result.workspace_path);
      assert.equal(new Set(workspaces).size, workspaces.length, 'Writable workspaces must stay distinct across replacement batches');
      assert.deepEqual(actual, persisted, 'Controller did not see actual persisted results');
      const independentlyRead = await inspect({ results: actual, expected }, join(scenarioDir, 'observer-restored'));
      assert.deepEqual(independentlyRead, observed, 'Controller report differs from independent artifact reconstruction');
      const lifecycles = [], storedRuns = await cli(['runs', 'list', '--json']);
      for (const task of actual.flatMap(result => result.tasks)) {
        if (assignments.find(item => item.task === task.task_id).failed_start) {
          assert.equal(task.state, 'FAILED'); assert.match(task.error, /storage_admission: insufficient headroom/);
          assert.ok(!storedRuns.some(run => run.run_id === task.run_id), 'Pre-workspace failure created a native run');
          await assert.rejects(stat(join(batchGate(assignments.find(item => item.task === task.task_id).batch), `${task.task_id}.started.json`)), { code: 'ENOENT' });
          lifecycles.push({ run_id: task.run_id, state: task.state, native_started: false, workspace_created: false,
            attempt_consumed: true, error: task.error });
          continue;
        }
        const show = await cli(['runs', 'show', task.run_id, '--json']);
        assert.equal(show.run.harness, 'omp'); assert.equal(show.workspace.state, 'RECLAIMED');
        assert.equal(show.workspace.workspace_id, task.result.workspace_id);
        assert.equal(show.worker_attempts.length, 1, 'Unexpected worker restart/retry');
        const attempt = show.worker_attempts[0], receipt = show.launch_receipt;
        assert.equal(attempt.harness_version, nativeVersion); assert.ok(attempt.started_at && attempt.finished_at);
        if (task.state === 'CANCELLED') {
          assert.equal(attempt.termination_reason, 'cancelled');
          assert.ok(attempt.exit_code != null || attempt.exit_signal != null, 'Cancelled native child has no observed wait status');
        } else assert.equal(attempt.exit_code, 0);
        assert.equal(attempt.attempt_id, receipt.attempt_id);
        assert.equal(receipt.run_id, task.run_id); assert.equal(receipt.workspace_id, task.result.workspace_id);
        assert.equal(receipt.prepared_state_id, prepared.state_id); assert.equal(receipt.source_commit_sha, prepared.source_commit_sha);
        assert.ok(receipt.workspace_device != null && receipt.workspace_inode != null);
        assert.equal(receipt.actual_sha256, receipt.source.prepared_sha256);
        const pid = /^local-process-group:([1-9][0-9]*)$/.exec(show.run.pid_metadata ?? ''); assert.ok(pid);
        assert.throws(() => process.kill(-Number(pid[1]), 0), { code: 'ESRCH' });
        if (concurrent) {
          const barrier = assignments.find(item => item.task === task.task_id).batch ? replacementBarriers[0] : overlap;
          assert.throws(() => process.kill(barrier.starts[0].pid, 0), { code: 'ESRCH' });
        }
        lifecycles.push({ run_id: task.run_id, attempt_id: attempt.attempt_id, harness_version: attempt.harness_version,
          state: show.run.state, workspace_reclaimed: true, child_reaped: true });
      }
      server.assertDone(); assert.equal(scriptErrors.length, 0);
      const workerRequests = healthy.reduce((count, item) => count + (item.cancelled ? 1 : 3), 0);
      assert.equal(server.requests.length, calls.length + 1 + workerRequests + auxiliary.length + terminalFollowups.length,
        'Unexpected provider retry or extra model request');
      assert.ok(overlap?.gated && waitCount >= admissions.length && waitCount <= 4 * admissions.length);
      if (name === 'best-of') {
        assert.equal(overlap.first_terminal.task, 'beta'); assert.equal(report.choice, 'alpha');
        assert.ok(report.rows[0].measured_at >= overlap.alpha_released_at);
        assert.ok(report.rows[0].artifact_bytes < report.rows[1].artifact_bytes);
      }
      if (name === 'first-pass') {
        assert.equal(overlap.first_terminal.task, 'alpha');
        assert.equal(report.rows.find(row => row.task === 'alpha').reason, 'wrong-method-or-order');
        assert.equal(report.choice, 'beta');
        assert.ok(report.rows.find(row => row.task === 'beta').measured_at >= overlap.alpha_released_at);
      }
      if (variant.roster) {
        const incomplete = ['mixed-gap', 'coverage-second-miss', 'coverage-no-retry', 'coverage-budget-failed-start', 'cancel-coverage-gap'].includes(name);
        assert.equal(report.status, incomplete ? 'INCOMPLETE' : 'PASS');
        assert.equal(report.admitted, incomplete ? variant.roster.length - 1 : variant.roster.length);
        assert.equal(report.attempts, assignments.length); assert.equal(report.replacement_authorized, false);
        assert.equal(report.retries, !concurrent && assignments.some(task => task.batch === 1) ? 1 : 0);
        if (variant.shape === 'mixed') {
          assert.equal(report.selections.find(selection => selection.slot === 'north').choice, 'alpha');
          assert.equal(report.selections.find(selection => selection.slot === 'south').choice, incomplete ? null : 'gamma');
          if (incomplete) assert.deepEqual(report.rows.filter(row => !row.admitted).map(row => row.reason), ['wrong-slot', 'wrong-slot']);
        }
        if (!concurrent && variant.shape === 'coverage' && name !== 'coverage-complete') {
          assert.equal(report.rows.find(row => row.task === 'delta').admitted, false);
          if (assignments.some(task => task.batch === 1)) {
            assert.equal(report.rows.find(row => row.task === 'epsilon').replacement_parent, 'delta');
            if (name === 'coverage-budget-failed-start') {
              assert.equal(report.failed_start_attempts, 2);
              assert.equal(report.budget_exhausted, true);
              assert.equal(report.stop_reason, 'attempt-budget-exhausted');
            }
            assert.equal(report.attempts, 5); assert.equal(report.remaining_attempts, 0);
          } else assert.equal(calls.filter(call => call.name === 'fabric_spawn').length, 1);
        }
      }
      if (concurrent) {
        assert.equal(report.attempts, 2); assert.equal(report.max_attempts, 2); assert.equal(report.retry_authority, 0);
        assert.equal(report.remaining_attempts, 0); assert.equal(report.retries, 0);
        assert.deepEqual(report.gaps, name === 'cancel-coverage-gap' ? ['north'] : []);
        if (!invalidCancel) {
          assert.equal(report.rows[0].transport, 'CANCELLED'); assert.equal(report.rows[0].reason, 'cancelled');
          assert.equal(report.rows[0].admitted, false); assert.equal(report.rows[0].claimed_status, null);
          assert.equal(report.rows[1].admitted, true);
          await assert.rejects(stat(join(gate, 'release.json')), { code: 'ENOENT' });
          if (variant.shape === 'race') assert.equal(report.choice, 'beta');
        } else assert.ok(report.rows.every(row => row.transport === 'SUCCEEDED' && row.admitted));
      }
      proof.scenarios.push({ name, status: 'PASS', acceptance: variant.roster ? `${variant.shape}: ${report.status} ${report.admitted}/${report.required}, ${report.attempts} submitted attempts retained` : fault ? 'transport PASS rejected with fixed-denominator ISSUES' : `${mode} admitted both independently checked candidates`,
        report, overlap, replacement_barriers: replacementBarriers, lifecycles,
        ...(concurrent ? { control: controlProof } : {}),
        controller_calls: calls.map(call => ({ id: call.id, name: call.name, arguments: call.arguments })),
        provider_requests: server.requests.length, model_turn_requests: calls.length + 1 + workerRequests,
        evidence_jobs: evidenceJobs,
        terminal_followup_request_count: terminalFollowups.length, terminal_followups: terminalFollowups,
        auxiliary_request_count: auxiliary.length, auxiliary_requests: auxiliary, source_untouched: true });
    } catch (error) { scenarioErrors.push(error); }
    finally {
      aborted = true; clearTimeout(emergency);
      if (activeController) { try { await activeController.close(); } catch (error) { scenarioErrors.push(error); } activeController = undefined; }
      if (gateWork) { try { await gateWork; } catch (error) { if (!scenarioErrors.includes(error)) scenarioErrors.push(error); } }
      for (const work of replacementGateWork) {
        try { await work; } catch (error) { if (!scenarioErrors.includes(error)) scenarioErrors.push(error); }
      }
      try { await server.close(); } catch (error) { scenarioErrors.push(error); }
      try { server.assertDone(); } catch (error) { scenarioErrors.push(error); scriptErrors.push(String(error.stack ?? error)); }
      await writeFile(join(scenarioDir, 'provider-requests.json'), JSON.stringify(server.requests, null, 2));
      await writeFile(join(scenarioDir, 'script-errors.json'), JSON.stringify(scriptErrors, null, 2));
      await writeFile(join(scenarioDir, 'auxiliary-requests.json'), JSON.stringify(auxiliary, null, 2));
    }
    if (scenarioErrors.length) {
      if (!proof.scenarios.some(scenario => scenario.name === name)) proof.scenarios.push({ name, status: 'FAIL', errors: scenarioErrors.map(error => String(error.stack ?? error)) });
      else proof.scenarios.find(scenario => scenario.name === name).status = 'FAIL';
      throw new AggregateError(scenarioErrors, `${name} native consumer scenario failed`);
    }
  }
  assert.deepEqual(await consumerIdentity(), { sha: proof.pin.sha, plugin_tree: proof.pin.plugin_tree, plugin_files: proof.pin.plugin_files, files: proof.pin.files, upstream: proof.pin.upstream });
} catch (error) { errors.push(error); }
finally {
  // Discover owned admissions from the private store even if a controller died
  // before receiving its spawn result. Never touch any external root or process.
  try {
    if (await stat(join(root, 'fabric.db')).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) {
      try {
        // Use Fabric's supported metadata snapshot, including committed WAL data;
        // a second read-only SQLite implementation can fail without WAL sidecars.
        const runs = await cli(['runs', 'list', '--json']);
        assert.ok(Array.isArray(runs));
        const batches = [...new Set(runs.map(run => run.batch_id).filter(Boolean))];
        for (const batch_id of batches) {
          try {
            const result = await cli(['results', batch_id, '--json']);
            if (!result.terminal) { await cli(['cancel', batch_id, '--json']); assert.equal((await cli(['wait', batch_id, '--timeout-seconds', '30', '--json'])).terminal, true); }
          } catch (error) { errors.push(error); }
        }
      } finally { await cli(['manager', 'stop', '--json']); }
    }
  } catch (error) { errors.push(error); }
  process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
  if (interrupted) errors.push(interrupted);
  for (const { name } of selectedVariants) if (!proof.scenarios.some(scenario => scenario.name === name)) proof.scenarios.push({ name, status: 'NOT_RUN' });
  proof.status = errors.length ? 'FAIL' : 'PASS';
  proof.errors = errors.map(error => String(error.stack ?? error));
  await writeFile(join(fixture, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
  console.log(JSON.stringify(proof, null, 2));
  if (errors.length) process.exitCode = 1;
}

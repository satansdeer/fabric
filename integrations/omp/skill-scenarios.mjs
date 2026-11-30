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
assert.equal(args.length, 4, 'usage: bun integrations/omp/skill-scenarios.mjs ABS_FABRIC ABS_OMP ABS_REFERENCE_PLUGIN ABS_CONSUMER_ROOT');
assert.equal(process.platform, 'darwin', 'Trusted-local native acceptance currently requires macOS');
assert.ok(args.every(isAbsolute), 'All four paths must be absolute');
const [fabric, omp, referencePlugin, consumer] = await Promise.all(args.map(path => realpath(path)));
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
      contextWindow: 131072, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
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
function controller(name) {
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
        assert.ok(value.type !== 'tool_execution_end' || value.isError !== true, `Native controller tool failed: ${JSON.stringify(value)}`);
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
  for (const { name, mode, fault } of variants) {
    if (interrupted) throw interrupted;
    const scenarioDir = join(fixture, name), gate = join(scenarioDir, 'gate');
    await mkdir(gate, { recursive: true, mode: 0o700 });
    const expected = { root, repo, prepared_path: prepared.prepared_path, prepared_id: prepared.state_id,
      source_sha: prepared.source_commit_sha, consumer_sha: PIN, files: proof.pin.files, mode, fault };
    let accepted, persisted, observed, overlap, evidenceJob, evidenceDelivery, evidenceWaitCount = 0, waitCount = 0, aborted = false;
    const scriptErrors = [], auxiliary = [], steps = [];
    const prefix = `fixture:${name}:`;
    function step(match, respond, optional = false, responseBytes = 128 * 1024) {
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
    const controllerStep = (last, respond, optional = false) => step(body => isController(body) && lastTool(body) === last, respond, optional);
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
      const tasks = ['alpha', 'beta'].map(task => ({ task_id: task, harness_id: 'omp',
        prompt: `${prefix}${task}\nIndependent race arm ${task}. Exact consumer repository ${consumer}, required full consumer SHA ${PIN}. Exact common prepared source SHA ${prepared.source_commit_sha}, state ${prepared.state_id}. Goal: measure sum/file-order/2: exactly two samples, one integer line per sample from samples.txt, in file order [3,5], expected sum 8. Use native bash to execute the supplied witness module ${witnessModule} with consumer ${consumer} and synchronization gate ${gate}; task ${task}. Independently observe both Git HEADs and the four consumer file SHA256 identities. Write only candidate.json with claimed_status, actual witness, and optional padding, using native write. Rank admitted correct candidates by smallest actual candidate.json byte size, then task ID; padding is permitted but counts toward size. Never change samples.txt or either original source. Report PASS/ISSUES/BLOCKED with source, method and output artifact. No child agents, retries or other files.`,
        source_ref: { kind: 'prepared', state_id: prepared.state_id }, limits: { timeout_seconds: 60, copy_limit_bytes: 10485760, max_log_bytes: 1048576, max_artifact_bytes: 10485760 } }));
      return wire(`Checklist: Frame [done], Fan out [active], Aggregate [pending], Report [pending]. Freeze required roster alpha,beta (denominator 2), exact consumer ${PIN}, prepared source ${prepared.source_commit_sha}, method sum/file-order/2; two integer-line samples in order [3,5], sum 8. Rule ${mode}; minimize actual candidate.json bytes, then task ID; only independently admitted candidates are comparable. Done predicate requires both slots admitted. Two total attempts, zero retries/replacements; rejected slots stay gaps. Connected native OMP defaults, no model overrides.`,
        { id: 'c_spawn', name: 'fabric_spawn', args: { project: 'skill-scenarios', placement: 'local', max_concurrency: 2, tasks } });
    });
    controllerStep('c_spawn', body => {
      accepted = jsonResult(body, 'c_spawn');
      assert.equal(accepted.accepted, true); assert.equal(accepted.tasks.length, 2); assert.ok(accepted.batch_id);
      assert.equal(new Set(accepted.tasks.map(task => task.run_id)).size, 2);
      return wire(`Recorded durable batch ${accepted.batch_id}; both run IDs ${accepted.tasks.map(task => task.run_id).join(', ')}. Checklist: Fan out [done], Aggregate [active]. Blocked on owned workers, use bounded native Fabric wait, not status polling.`,
        { id: 'c_wait_1', name: 'fabric_wait', args: { batch_id: accepted.batch_id, timeout_seconds: 10 } });
    });
    for (let index = 1; index <= 4; index++) controllerStep(`c_wait_${index}`, body => {
      const waited = jsonResult(body, `c_wait_${index}`); waitCount++;
      assert.equal(waited.batch_id, accepted.batch_id);
      if (waited.terminal !== true) {
        assert.ok(index < 4, 'Owned workers did not finish within bounded wait authority');
        return wire('Still blocked on the same owned batch. Keep fixed roster and zero retry authority.',
          { id: `c_wait_${index + 1}`, name: 'fabric_wait', args: { batch_id: accepted.batch_id, timeout_seconds: 10 } });
      }
      return wire('Both lifecycle results are terminal; retrieve persisted evidence before admitting any self-claimed PASS.',
        { id: 'c_results', name: 'fabric_results', args: { batch_id: accepted.batch_id } });
    }, index !== 1);
    controllerStep('c_results', body => {
      persisted = jsonResult(body, 'c_results');
      assert.equal(persisted.batch_id, accepted.batch_id); assert.equal(persisted.terminal, true);
      available(body, 'bash', ['command', 'timeout']);
      const payload = Buffer.from(JSON.stringify({ result: persisted, expected })).toString('base64');
      return wire('Independently inspect checksummed terminal artifacts and real native bash observations, reconstruct each tracked patch, and check exact source/method/order plus source immutability. This verifier only reads evidence; it does not orchestrate workers.',
        { id: 'c_evidence', name: 'bash', args: { command: `${quote(process.execPath)} ${quote(evidenceModule)} ${quote(payload)} ${quote(join(scenarioDir, 'controller-restored'))}`, timeout: 15 } });
    });
    async function evidenceReply(body, last) {
      const ended = await activeController.until(event => event.type === 'tool_execution_end' && event.toolCallId === last);
      let output;
      if (last === 'c_evidence' && !ended.result.details?.async) {
        output = toolResult(body, last); evidenceDelivery = 'foreground';
      } else {
        if (last === 'c_evidence') {
          assert.equal(ended.result.details.async.state, 'running');
          assert.equal(ended.result.details.async.type, 'bash');
          evidenceJob = ended.result.details.async.jobId;
          assert.match(evidenceJob, /^bg_[1-9][0-9]*$/);
          assert.ok(toolResult(body, last).includes(`Backgrounded as job ${evidenceJob} `));
        } else {
          assert.equal(ended.result.details?.op, 'wait');
          const jobs = ended.result.details.jobs;
          assert.ok(Array.isArray(jobs) && jobs.length <= 1, 'Unexpected native background job');
          for (const job of jobs) {
            assert.equal(job.id, evidenceJob); assert.equal(job.type, 'bash');
            assert.ok(['running', 'completed'].includes(job.status), `Evidence job ${job.status}`);
            if (job.status === 'completed') {
              assert.ok(typeof job.resultText === 'string' && job.resultText.length > 0, 'Completed evidence job has no output');
              assert.ok(toolResult(body, last).includes(job.resultText), 'Completed job output absent from actual native wait result');
              output = job.resultText; evidenceDelivery = 'wait';
            }
          }
        }
        if (!output) {
          const delivered = body.messages.filter(message => message.role === 'user' &&
            text(message).includes('FABRIC_SKILL_EVIDENCE_BEGIN')).at(-1);
          if (delivered) {
            const event = await activeController.until(event => event.type === 'message_end' &&
              event.message?.role === 'custom' && event.message.customType === 'async-result' &&
              text(event.message) === text(delivered));
            assert.equal(event.message.details.jobs.length, 1);
            const job = event.message.details.jobs[0];
            assert.equal(job.jobId, evidenceJob); assert.equal(job.type, 'bash'); assert.equal(job.status, 'completed');
            output = text(delivered); evidenceDelivery = 'follow-up';
          }
        }
      }
      if (!output) {
        assert.ok(evidenceJob && evidenceWaitCount < 4, 'Owned evidence job did not deliver within bounded native waits');
        available(body, 'wait', []);
        return wire(`The one evidence bash job ${evidenceJob} is still owned and pending. Wait for its real completion; do not poll, rerun the verifier, or restart any agent.`,
          { id: `c_evidence_wait_${evidenceWaitCount + 1}`, name: 'wait', args: {} });
      }
      observed = marker(output, 'FABRIC_SKILL_EVIDENCE');
      assert.equal(observed.required, 2); assert.equal(observed.admitted, fault ? 1 : 2);
      assert.equal(observed.status, fault ? 'ISSUES' : 'PASS');
      for (const row of observed.rows) { assert.equal(row.transport, 'SUCCEEDED'); assert.equal(row.claimed_status, 'PASS'); }
      if (fault) assert.equal(observed.rows[1].reason, fault === 'source' ? 'wrong-source' : 'wrong-method-or-order');
      const table = observed.rows.map(row => `| ${row.task} | ${row.transport} | ${row.admitted ? 'PASS' : 'REJECTED'} | ${row.reason ?? 'none'} | ${row.artifact_bytes} |`).join('\n');
      return wire(`Checklist: Frame [done], Fan out [done], Aggregate [done], Report [done].\nRule: ${mode}; minimize actual candidate.json bytes, then task ID, among independently admitted comparable candidates only.\n| Slot | Transport | Evidence | Issue | Bytes |\n${table}\n${observed.status}: admitted ${observed.admitted}/2, required denominator remains 2. Gaps: ${observed.gaps.join(', ') || 'none'}; zero retries, no replacement. Declared ranking: ${JSON.stringify(observed.ranking)}; choice: ${observed.choice ?? 'not applicable'}. All terminal results, native output, artifact patches, source SHA/identity, and reclaim checked. Source untouched.\nFABRIC_SKILL_REPORT_BEGIN\n${JSON.stringify(observed, null, 2)}\nFABRIC_SKILL_REPORT_END`);
    }
    controllerStep('c_evidence', body => evidenceReply(body, 'c_evidence'));
    for (let index = 1; index <= 4; index++) controllerStep(`c_evidence_wait_${index}`, body => {
      evidenceWaitCount++; assert.equal(evidenceWaitCount, index);
      return evidenceReply(body, `c_evidence_wait_${index}`);
    }, true);
    for (const task of ['alpha', 'beta']) {
      step(body => isWorker(body, task) && lastTool(body) === undefined, body => {
        available(body, 'bash', ['command']);
        return wire('Observe the actual source and measure the two samples after the real concurrency barrier.',
          { id: `w_${task}_bash`, name: 'bash', args: { command: `${quote(process.execPath)} ${quote(witnessModule)} ${quote(JSON.stringify({ consumer: fault === 'source' && task === 'beta' ? wrongConsumer : consumer, gate, task, reverse: fault === 'method' && task === 'beta', hold: mode === 'best-of' && task === 'alpha' }))}` } });
      });
      step(body => isWorker(body, task) && lastTool(body) === `w_${task}_bash`, body => {
        const witness = marker(toolResult(body, `w_${task}_bash`), 'FABRIC_SKILL_WITNESS');
        assert.equal(witness.task, task);
        assert.equal(witness.consumer_sha, fault === 'source' && task === 'beta' ? wrongConsumerSha : PIN);
        available(body, 'write', ['path', 'content']);
        return wire('Persist the actual observed witness as this arm\'s sole tracked output.', { id: `w_${task}_write`, name: 'write',
          args: { path: 'candidate.json', content: JSON.stringify({ claimed_status: 'PASS', witness, padding: task === 'beta' ? 'x'.repeat(256) : '' }) + '\n' } });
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
      const client = activeController = controller(name);
      emergency = setTimeout(() => { aborted = true; client.kill(); }, 90000);
      gateWork = (async () => {
        // Test-only barrier observer; never retries or restarts an agent.
        const deadline = Date.now() + 30000;
        const starts = [];
        for (const task of ['alpha', 'beta']) {
          let started;
          while (!started) {
            assert.ok(!aborted && !interrupted && Date.now() < deadline, 'Real worker overlap barrier unavailable');
            try { started = JSON.parse(await readFile(join(gate, `${task}.started.json`), 'utf8')); }
            catch (error) { if (error.code !== 'ENOENT') throw error; await Bun.sleep(20); }
          }
          starts.push(started);
        }
        while (!accepted) { assert.ok(!aborted && Date.now() < deadline); await Bun.sleep(20); }
        const running = [];
        for (const task of accepted.tasks) {
          const show = await cli(['runs', 'show', task.run_id, '--json']);
          assert.equal(show.run.state, 'RUNNING');
          assert.equal(show.run.batch_id, accepted.batch_id);
          const pid = /^local-process-group:([1-9][0-9]*)$/.exec(show.run.pid_metadata ?? ''); assert.ok(pid);
          process.kill(-Number(pid[1]), 0);
          running.push({ run_id: task.run_id, group_pid: Number(pid[1]), state: show.run.state });
        }
        for (const started of starts) process.kill(started.pid, 0);
        overlap = { gated: true, batch_id: accepted.batch_id, starts, running, released_at: Date.now() };
        await writeFile(join(gate, 'release.json'), JSON.stringify(overlap), { flag: 'wx', mode: 0o600 });
        if (mode === 'best-of') {
          // Test-only ordering barrier: beta must really finish before alpha may
          // measure. The controller still uses its own registered fabric_wait.
          const beta = accepted.tasks.find(task => task.task_id === 'beta');
          const alpha = accepted.tasks.find(task => task.task_id === 'alpha');
          const completionDeadline = Date.now() + 15000;
          while (true) {
            assert.ok(!aborted && Date.now() < completionDeadline, 'Beta did not reach real terminal state before alpha');
            const show = await cli(['runs', 'show', beta.run_id, '--json']);
            if (show.run.state === 'SUCCEEDED') {
              assert.equal((await cli(['runs', 'show', alpha.run_id, '--json'])).run.state, 'RUNNING');
              overlap.first_terminal = { task: 'beta', run_id: beta.run_id, state: show.run.state, observed_at: Date.now() };
              break;
            }
            assert.ok(['RUNNING', 'FINALIZING'].includes(show.run.state), `Unexpected beta lifecycle ${show.run.state}`);
            await Bun.sleep(100);
          }
          overlap.alpha_released_at = Date.now();
          await writeFile(join(gate, 'alpha-continue.json'), JSON.stringify({ released_at: overlap.alpha_released_at }), { flag: 'wx', mode: 0o600 });
        }
        await writeFile(join(scenarioDir, 'overlap.json'), JSON.stringify(overlap, null, 2));
      })();
      // Attach a handler immediately: a barrier failure must stop the controller,
      // not become an unhandled promise while the model is waiting on workers.
      gateWork.catch(error => { scenarioErrors.push(error); aborted = true; client.fail(error); });
      const commands = (await client.request('get_available_commands')).commands;
      assert.ok(commands.some(command => command.name === 'skill:swarm'), 'Pinned generated consumer skill not registered');
      await client.request('prompt', { message: `/skill:swarm --fabric-local --fabric-project skill-scenarios --fabric-harness omp ${prefix}controller\nRun a ${mode} race with required roster alpha,beta and max concurrency 2. Frozen full consumer source ${PIN} at ${consumer}; common READY source ${prepared.source_commit_sha}, state ${prepared.state_id}. Exact verification method sum/file-order/2: two samples, one integer line each from samples.txt, order [3,5], sum 8. Rank correct independently admitted candidates by smallest actual candidate.json byte size, then task ID; padding is permitted but counts toward size. Do not select a nonadmitted candidate or claim full-roster best if any gap. Done requires both required slots admitted. Exactly two attempts total, zero retries/replacements, no nested agents. Keep phase checklist in conversation for this scenario. Use connected native OMP defaults without model override. Each worker writes only candidate.json in its own workspace; originals remain untouched. Read the installed adapter in full. All terminal native output/artifacts/source/method/reclaim must be independently checked; successful transport/self-claimed PASS is insufficient. Return a consolidated table, declared rule, fixed denominator and explicit gaps. Fixture witness module ${witnessModule}; synchronized measurement barrier ${gate}.` });
      await client.until(value => value.type === 'agent_end' && value.isTerminal === true);
      await gateWork;
      if (interrupted) throw interrupted;
      const messages = (await client.request('get_messages')).messages;
      const final = messages.filter(message => message.role === 'assistant').at(-1);
      assert.equal(final.stopReason, 'stop');
      const report = marker(text(final), 'FABRIC_SKILL_REPORT');
      assert.deepEqual(report, observed);
      const calls = messages.filter(message => message.role === 'assistant').flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'toolCall') : []);
      assert.deepEqual(calls.map(call => call.name), ['read', 'fabric_spawn', ...Array(waitCount).fill('fabric_wait'), 'fabric_results', 'bash', ...Array(evidenceWaitCount).fill('wait')]);
      assert.equal(calls.filter(call => call.name === 'fabric_spawn').length, 1);
      const spawn = calls.find(call => call.name === 'fabric_spawn');
      assert.equal(spawn.arguments.max_concurrency, 2); assert.equal(spawn.arguments.placement, 'local');
      for (const task of spawn.arguments.tasks) assert.ok(!('execution_context' in task) && !('model' in task));
      const actual = await cli(['results', accepted.batch_id, '--json']);
      assert.deepEqual(actual, persisted, 'Controller did not see the actual persisted results');
      const independentlyRead = await inspect({ result: actual, expected }, join(scenarioDir, 'observer-restored'));
      assert.deepEqual(independentlyRead, observed, 'Controller report differs from independent artifact reconstruction');
      const lifecycles = [];
      for (const task of actual.tasks) {
        const show = await cli(['runs', 'show', task.run_id, '--json']);
        assert.equal(show.run.harness, 'omp'); assert.equal(show.workspace.state, 'RECLAIMED');
        assert.equal(show.workspace.workspace_id, task.result.workspace_id);
        assert.equal(show.worker_attempts.length, 1, 'Unexpected worker restart/retry');
        const attempt = show.worker_attempts[0], receipt = show.launch_receipt;
        assert.equal(attempt.harness_version, nativeVersion); assert.ok(attempt.started_at && attempt.finished_at);
        assert.equal(attempt.exit_code, 0); assert.equal(attempt.attempt_id, receipt.attempt_id);
        assert.equal(receipt.run_id, task.run_id); assert.equal(receipt.workspace_id, task.result.workspace_id);
        assert.equal(receipt.prepared_state_id, prepared.state_id); assert.equal(receipt.source_commit_sha, prepared.source_commit_sha);
        assert.ok(receipt.workspace_device != null && receipt.workspace_inode != null);
        assert.equal(receipt.actual_sha256, receipt.source.prepared_sha256);
        const pid = /^local-process-group:([1-9][0-9]*)$/.exec(show.run.pid_metadata ?? ''); assert.ok(pid);
        assert.throws(() => process.kill(-Number(pid[1]), 0), { code: 'ESRCH' });
        lifecycles.push({ run_id: task.run_id, attempt_id: attempt.attempt_id, harness_version: attempt.harness_version,
          state: show.run.state, workspace_reclaimed: true, child_reaped: true });
      }
      server.assertDone(); assert.equal(scriptErrors.length, 0);
      assert.equal(server.requests.length, 11 + waitCount + evidenceWaitCount + auxiliary.length, 'Unexpected provider retry or extra model request');
      assert.ok(overlap?.gated && waitCount >= 1 && waitCount <= 4);
      if (mode === 'best-of') {
        assert.equal(overlap.first_terminal.task, 'beta'); assert.equal(report.choice, 'alpha');
        assert.ok(report.rows[0].measured_at >= overlap.alpha_released_at);
        assert.ok(report.rows[0].artifact_bytes < report.rows[1].artifact_bytes);
      }
      proof.scenarios.push({ name, status: 'PASS', acceptance: fault ? 'transport PASS rejected with fixed-denominator ISSUES' : `${mode} admitted both independently checked candidates`,
        report, overlap, lifecycles, controller_calls: calls.map(call => ({ name: call.name, arguments: call.arguments })),
        provider_requests: server.requests.length, model_turn_requests: 11 + waitCount + evidenceWaitCount,
        evidence_job: { id: evidenceJob ?? null, completion: evidenceDelivery, wait_calls: evidenceWaitCount },
        auxiliary_request_count: auxiliary.length, auxiliary_requests: auxiliary, source_untouched: true });
    } catch (error) { scenarioErrors.push(error); }
    finally {
      aborted = true; clearTimeout(emergency);
      if (activeController) { try { await activeController.close(); } catch (error) { scenarioErrors.push(error); } activeController = undefined; }
      if (gateWork) { try { await gateWork; } catch (error) { if (!scenarioErrors.includes(error)) scenarioErrors.push(error); } }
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
  for (const { name } of variants) if (!proof.scenarios.some(scenario => scenario.name === name)) proof.scenarios.push({ name, status: 'NOT_RUN' });
  proof.status = errors.length ? 'FAIL' : 'PASS';
  proof.errors = errors.map(error => String(error.stack ?? error));
  await writeFile(join(fixture, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
  console.log(JSON.stringify(proof, null, 2));
  if (errors.length) process.exitCode = 1;
}

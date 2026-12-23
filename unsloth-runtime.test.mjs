import test from 'node:test';
import assert from 'node:assert/strict';
import { UnslothRuntime, unslothLoadProfile, unslothRuntime } from './unsloth-runtime.mjs';
import { UnslothClient } from './unsloth.mjs';
import { PcAssistant } from './pc-assistant.mjs';
import { runSwarm, swarmTool } from './swarm.mjs';
import { embed, embeddingModel, embeddingProfile, embeddingProfiles, setEmbeddingBackend, VectorCache } from './embeddings.mjs';

const primary = { model: 'main', inferenceBackend: 'unsloth', numCtx: 32768, numPredict: 512, qualityMode: false };
const fixtureIdentity = async () => 'test-listener';

test('reused Ollama aliases load through local inventory handles and never become remote repo downloads', async () => {
  const calls = [];
  const client = new UnslothClient({ url: 'http://127.0.0.1:18889', fetchImpl: async (url, options) => {
    const route = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ route, body });
    if (route === '/api/inference/loaded-models') return Response.json({ data: [] });
    if (route === '/api/models/local') return Response.json({ models: [{ model_id: 'ollama/gemma4:12b', id: 'ref:abc123' }] });
    if (route === '/api/inference/load') return Response.json({ status: 'loaded' });
    throw Error('Unexpected route ' + route);
  } });
  const runtime = new UnslothRuntime({ client: () => client, identifyServer: fixtureIdentity });
  await runtime.activate({ ...primary, model: 'ollama/gemma4:12b' });
  assert.equal(calls.find(call => call.route === '/api/inference/load').body.model_path, 'ref:abc123');
  await assert.rejects(runtime.activate({ ...primary, model: 'ollama/missing' }), /no longer available/);
  assert.equal(calls.filter(call => call.route === '/api/inference/load').length, 1);
});

test('local models_dir GGUF folders resolve through local inventory display_name handles instead of triggering HF downloads', async () => {
  const calls = [];
  const client = new UnslothClient({ url: 'http://127.0.0.1:18889', fetchImpl: async (url, options) => {
    const route = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ route, body });
    if (route === '/api/inference/loaded-models') return Response.json({ data: [] });
    if (route === '/api/models/local') return Response.json({ models: [{ model_id: null, display_name: 'Muse-Glimmer-1.5-30B-GGUF', id: 'ref:a5ca03bf' }] });
    if (route === '/api/inference/load') return Response.json({ status: 'loaded' });
    throw Error('Unexpected route ' + route);
  } });
  const runtime = new UnslothRuntime({ client: () => client, identifyServer: fixtureIdentity });
  await runtime.activate({ ...primary, model: 'Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL' });
  const load = calls.find(call => call.route === '/api/inference/load').body;
  assert.equal(load.model_path, 'ref:a5ca03bf');
  assert.equal(load.gguf_variant, 'UD-Q4_K_XL');
});

function fixture({ responseText = 'answer', refuse = false, stuck = false, gpuLie = false } = {}) {
  const calls = [];
  let loaded = [];
  const client = new UnslothClient({ url: 'http://127.0.0.1:18889', key: 'fixture', fetchImpl: async (url, options) => {
    const path = new URL(url).pathname, body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path, body });
    if (refuse && path.endsWith('/load')) return Response.json({ detail: 'Inference-only key cannot load models.' }, { status: 403 });
    if (path === '/api/inference/load') {
      loaded = [body.model_path + (body.gguf_variant ? ':' + body.gguf_variant : '')];
      return Response.json({ status: 'loaded', gpu_layers: body.gpu_layers ?? -1, offloaded_layers: gpuLie ? 4 : body.gpu_layers === 0 ? 0 : 20 });
    }
    if (path === '/api/inference/loaded-models') return Response.json({ data: loaded.map(id => ({ id })) });
    if (path === '/models/unload') { if (!stuck) loaded = loaded.filter(id => id !== body.model); return Response.json({ success: true }); }
    if (path === '/v1/embeddings') return Response.json({ data: body.input.map((_, index) => ({ index, embedding: [index + 1, 1, 0] })).reverse() });
    if (path === '/v1/chat/completions') return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: responseText }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    throw Error('Unexpected Unsloth request: ' + path);
  } });
  const runtime = new UnslothRuntime({ client: () => client, identifyServer: fixtureIdentity });
  return { runtime, client, calls, loaded: () => [...loaded] };
}
test('load profiles map CPU, Quality expert cache, context and swarm slots to Unsloth controls', () => {
  const cpu = unslothLoadProfile({ ...primary, model: 'unsloth/Qwen4-GGUF:UD-Q4_K_XL', cpuOnly: true, unslothParallel: 3 });
  assert.equal(cpu.body.model_path, 'unsloth/Qwen4-GGUF');
  assert.equal(cpu.body.gguf_variant, 'UD-Q4_K_XL');
  assert.equal(cpu.body.gpu_layers, 0);
  assert.equal(cpu.body.gpu_memory_mode, 'manual');
  assert.equal(cpu.body.speculative_type, 'off');
  assert.equal(cpu.body.n_parallel, 3);
  assert.equal(cpu.body.force_cancel_active, false);
  const quality = unslothLoadProfile({ ...primary, model: 'unsloth/Qwen4-35B-A3B-GGUF', qualityMode: true });
  assert.equal(quality.body.n_cpu_moe, 999);
  assert.deepEqual(quality.body.llama_extra_args, ['--moe-cache-mib', '8192']);
  const muse = unslothLoadProfile({ ...primary, model: 'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL', qualityMode: true });
  assert.equal(muse.body.model_path, 'unsloth/Muse-Glimmer-1.5-30B-GGUF');
  assert.equal(muse.body.gguf_variant, 'UD-Q4_K_XL');
  assert.equal(muse.body.n_cpu_moe, undefined, 'Muse Glimmer 1.5 is dense, not MoE');
  assert.equal(muse.body.gpu_memory_mode, 'auto');
});
test('load is reused while resident; GPU release verifies actual residency and later reloads', async () => {
  const { runtime, calls, loaded } = fixture();
  await runtime.withModel(primary, null, async () => {});
  await runtime.withModel(primary, null, async () => {});
  assert.equal(calls.filter(call => call.path.endsWith('/load')).length, 1);
  assert.deepEqual(await runtime.release(), ['main']);
  assert.deepEqual(loaded(), []);
  await runtime.withModel(primary, null, async () => {});
  assert.equal(calls.filter(call => call.path.endsWith('/load')).length, 2);
});
test('GPU handoff stops when the server reports a model still loaded', async () => {
  const { runtime } = fixture({ stuck: true });
  await runtime.activate(primary);
  await assert.rejects(runtime.release(), /still reports.*loaded/);
});
test('helper switches to CPU and restores the primary profile after completing', async () => {
  const { runtime, calls } = fixture();
  await runtime.activate(primary);
  await runtime.chat({ settings: { ...primary, model: 'cpu-helper', cpuOnly: true }, messages: [{ role: 'user', content: 'go' }], restore: true });
  assert.deepEqual(calls.filter(call => call.path.endsWith('/load')).map(call => [call.body.model_path, call.body.gpu_layers]),
    [['main', undefined], ['cpu-helper', 0], ['main', undefined]]);
  assert.equal(runtime.current.model, 'main');
});
test('cancelled helper releases models and does not restart the primary', async () => {
  const { runtime, calls, loaded } = fixture();
  await runtime.activate(primary);
  const controller = new AbortController();
  await assert.rejects(runtime.withModel({ ...primary, model: 'helper', cpuOnly: true }, controller.signal, async () => {
    controller.abort(); controller.signal.throwIfAborted();
  }, { restore: true }), { name: 'AbortError' });
  assert.deepEqual(loaded(), []);
  assert.equal(calls.filter(call => call.path.endsWith('/load')).length, 2);
});
test('CPU helper refuses ignored placement, and restricted keys do not reach inference', async () => {
  const cpu = fixture({ gpuLie: true });
  await assert.rejects(cpu.runtime.withModel({ ...primary, cpuOnly: true }, null, async () => {}, { restore: true }), /CPU-only placement/);
  assert.deepEqual(cpu.loaded(), []);
  const restricted = fixture({ refuse: true });
  await assert.rejects(restricted.runtime.chat({ settings: primary, messages: [] }), /full access key/);
  assert.equal(restricted.calls.some(call => call.path === '/v1/chat/completions'), false);
});
test('model operations serialize and an aborted waiter never loads its model', async () => {
  const { runtime, calls } = fixture();
  let entered, resume;
  const started = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  const first = runtime.withModel(primary, null, async () => { entered(); await gate; });
  await started;
  const controller = new AbortController();
  const next = runtime.withModel({ ...primary, model: 'must-not-load' }, controller.signal, async () => {});
  controller.abort(); resume();
  await first; await assert.rejects(next, { name: 'AbortError' });
  assert.equal(calls.some(call => call.body?.model_path === 'must-not-load'), false);
});
test('Unsloth desktop assistant plans through a CPU helper and never starts an Ollama service', async () => {
  const { runtime, calls } = fixture({ responseText: JSON.stringify({ actions: [{ tool: 'clock_now', arguments: {} }] }) });
  await runtime.activate(primary);
  const pc = new PcAssistant({ backend: () => ({ model: 'tiny-gguf', settings: primary, runtime }),
    service: { running: false, stop: async () => {}, ensure: async () => { throw Error('Must not start Ollama'); } } });
  await pc.ready(null);
  const result = await pc.plan('Please check the clock and explain the current time briefly.');
  assert.equal(result.actions[0].tool, 'clock_now');
  assert.equal(calls.find(call => call.body?.model_path === 'tiny-gguf').body.gpu_layers, 0);
  assert.equal(runtime.current.model, 'main');
  await pc.stop();
});
test('swarm uses Unsloth parallel slots and restores main without an Ollama worker server', async () => {
  const { runtime, calls } = fixture();
  await runtime.activate(primary);
  let count = 0, peak = 0;
  const tool = swarmTool({ settings: () => ({ ...primary, swarmWorkers: 3, unslothFastModel: 'fast' }),
    local: () => { throw Error('Must not inspect Ollama'); }, executable: async () => { throw Error('Must not start Ollama'); },
    unsloth: async options => runtime.withModel({ ...primary, model: options.model, unslothParallel: options.workers }, options.signal, async () =>
      runSwarm({ ...options, chat: async () => { count++; peak = Math.max(peak, count); await new Promise(resolve => setTimeout(resolve, 5)); count--; return { content: 'result' }; } }), { restore: true }) });
  const result = await tool.run({ tasks: [{ prompt: 'one' }, { prompt: 'two' }, { prompt: 'three' }] });
  assert.equal(result.data.failed, 0);
  assert.equal(peak, 3);
  assert.equal(calls.find(call => call.body?.model_path === 'fast').body.n_parallel, 3);
  assert.equal(runtime.current.model, 'main');
});
test('Unsloth embeddings are ordered, normalized and cached under a distinct vector identity', async t => {
  const { client, calls } = fixture();
  const previous = unslothRuntime.client;
  unslothRuntime.client = () => client;
  t.after(() => { unslothRuntime.client = previous; setEmbeddingBackend(); });
  const cache = new VectorCache(null);
  cache.entries.set('old', new Float32Array([1, 0]));
  setEmbeddingBackend({ backend: 'unsloth', model: 'google/embeddinggemma-300m' });
  assert.equal(embeddingModel, 'unsloth:google/embeddinggemma-300m');
  const vectors = await cache.vectors(['alpha', 'beta']);
  assert.equal(cache.entries.has('old'), false);
  assert.equal(vectors[0].length, 3);
  assert.ok(Math.abs(vectors[0][0] - Math.SQRT1_2) < 1e-6);
  assert.ok(vectors[1][0] > vectors[0][0]);
  const query = await embed(['search'], { kind: 'query' });
  assert.equal(query.length, 1);
  setEmbeddingBackend({ backend: 'unsloth', model: 'ollama/nomic-embed-text:latest' });
  assert.equal(embeddingProfile, embeddingProfiles['nomic-embed-text']);
  await embed(['search'], { kind: 'query' });
  assert.deepEqual(calls.at(-1).body.input, ['search_query: search']);
  setEmbeddingBackend();
  assert.equal(embeddingProfile, embeddingProfiles.embeddinggemma);
});

// Unsloth GPU ownership: Nebula releases only models it loaded, preserves models loaded in Studio by someone else,
// and reports a blocker when that leaves the GPU in use. A fake Studio HTTP endpoint is driven through the real client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { UnslothRuntime } from './unsloth-runtime.mjs';
import { UnslothClient } from './unsloth.mjs';

const primary = { model: 'nebula-main', numCtx: 8192, ollamaLongContext: false };

async function fakeStudio({ resident = [], port = 0 } = {}) {
  const studio = { resident: new Set(resident), loads: [], unloads: [], hold: null, arrived: null };
  studio.server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader('content-type', 'application/json');
    res.setHeader('connection', 'close');   // no pooled sockets: a stopped Studio refuses, as after a real restart
    if (req.url === '/api/inference/loaded-models') return res.end(JSON.stringify({ data: [...studio.resident].map(id => ({ id })) }));
    if (req.url === '/api/inference/load') {
      const id = body.model_path + (body.gguf_variant ? ':' + body.gguf_variant : '');
      studio.loads.push(id);
      studio.arrived?.();
      if (studio.hold) await studio.hold;   // a slow load; it completes even if the client gave up
      const already = studio.resident.has(id);
      studio.resident.add(id);
      return res.end(JSON.stringify({ status: already ? 'already_loaded' : 'loaded', gpu_layers: -1, offloaded_layers: 20 }));
    }
    if (req.url === '/models/unload') {
      studio.unloads.push(body.model);
      studio.resident.delete(body.model);
      return res.end(JSON.stringify({ success: true }));
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(resolve => studio.server.listen(port, '127.0.0.1', resolve));
  studio.port = studio.server.address().port;
  studio.url = 'http://127.0.0.1:' + studio.port;
  studio.close = () => new Promise(resolve => { studio.server.closeAllConnections?.(); studio.server.close(resolve); });
  return studio;
}
// Studio's own client, as Nebula uses it; ensure:false means Nebula does not start Studio here.
const runtimeFor = (url, identifyServer = async () => 'original-listener') => new UnslothRuntime({ identifyServer,
  client: () => new UnslothClient({ url, key: 'fixture', ensure: async () => false }) });

test('a same-ID restart between requests drops ownership before any unload', async () => {
  let studio = await fakeStudio();
  let identity = 'first-process';
  const runtime = runtimeFor(studio.url, async () => identity);
  const { port } = studio;
  try {
    await runtime.activate(primary);
    await studio.close();
    identity = 'second-process';
    studio = await fakeStudio({ port, resident: ['nebula-main'] });
    await assert.rejects(runtime.release(), { code: 'UNSLOTH_EXTERNAL_MODELS' });
    assert.deepEqual(studio.unloads, []);
    assert.deepEqual(await runtime.ownership(), { nebula: [], external: ['nebula-main'] });
  } finally { await studio.close(); }
});

test('an unverifiable listener keeps connection-based ownership, so Nebula can still release its own model', async () => {
  const studio = await fakeStudio();
  try {
    const runtime = runtimeFor(studio.url, async () => null);
    await runtime.activate(primary);
    await runtime.activate(primary);
    assert.deepEqual(studio.loads, ['nebula-main']);
    assert.deepEqual(await runtime.release(), ['nebula-main']);
    assert.deepEqual(studio.unloads, ['nebula-main']);
  } finally { await studio.close(); }
});

test('a known listener that can no longer be identified ends ownership before any unload', async () => {
  const studio = await fakeStudio();
  let identity = 'first-process';
  try {
    const runtime = runtimeFor(studio.url, async () => identity);
    await runtime.activate(primary);
    identity = null;
    await assert.rejects(runtime.release(), { code: 'UNSLOTH_EXTERNAL_MODELS' });
    assert.deepEqual(studio.unloads, []);
  } finally { await studio.close(); }
});

test('release preserves an external model and reports a blocker without unloading anything', async () => {
  const studio = await fakeStudio({ resident: ['user-model'] });
  try {
    const runtime = runtimeFor(studio.url);
    await runtime.activate(primary);
    assert.deepEqual([...studio.resident], ['user-model', 'nebula-main'], 'Nebula loaded beside the user model instead of evicting it');
    assert.deepEqual(await runtime.ownership(), { nebula: ['nebula-main'], external: ['user-model'] });
    await assert.rejects(runtime.release(), error => error.code === 'UNSLOTH_EXTERNAL_MODELS'
      && error.models.join() === 'user-model' && /did not load \(user-model\).*cannot free the GPU/.test(error.message));
    assert.deepEqual(studio.unloads, [], 'a refused handoff changes nothing');
    assert.deepEqual(await runtime.release(null, { external: 'keep' }), ['nebula-main']);
    assert.deepEqual(studio.unloads, ['nebula-main']);
    assert.deepEqual([...studio.resident], ['user-model']);
  } finally { await studio.close(); }
});

test('a model Nebula loaded alone is released as before, and a resident Nebula model is reused', async () => {
  const studio = await fakeStudio({ resident: ['user-model'] });
  try {
    const runtime = runtimeFor(studio.url);
    await runtime.activate(primary);
    await runtime.activate(primary);
    assert.deepEqual(studio.loads, ['nebula-main'], 'the external model does not force a reload of Nebula\'s');
    await runtime.activate({ ...primary, model: 'nebula-fast' });
    assert.deepEqual(studio.unloads, ['nebula-main'], 'switching models steps only Nebula\'s model aside');
    studio.resident.delete('user-model');   // the user unloads their model in Studio
    assert.deepEqual(await runtime.release(), ['nebula-fast']);
    assert.deepEqual([...studio.resident], []);
  } finally { await studio.close(); }
});

test('a loaded-models poll during a slow load keeps Nebula\'s claim, so the next turn reuses its model', async () => {
  const studio = await fakeStudio();
  let finish; studio.hold = new Promise(resolve => { finish = resolve; });
  const arrived = new Promise(resolve => { studio.arrived = resolve; });
  try {
    const runtime = runtimeFor(studio.url);
    const manual = { ...primary, numGpu: 999 };   // all layers on the GPU: a manual placement
    const loading = runtime.activate(manual);
    await arrived;
    // The Dashboard and status strip poll outside the runtime's lock (ollama.mjs loadedModels); the model is not listed yet.
    assert.deepEqual((await runtime.loaded()).map(model => model.id), []);
    finish(); await loading;
    await runtime.activate(manual);
    assert.deepEqual(studio.loads, ['nebula-main'], 'the second turn reuses the model instead of refusing it as external');
    assert.deepEqual(await runtime.ownership(), { nebula: ['nebula-main'], external: [] });
    assert.deepEqual(await runtime.release(), ['nebula-main']);
  } finally { finish?.(); await studio.close(); }
});

test('a model that was already resident stays external even when Nebula uses it', async () => {
  const studio = await fakeStudio({ resident: ['nebula-main'] });
  try {
    const runtime = runtimeFor(studio.url);
    await runtime.activate(primary);
    assert.deepEqual(await runtime.ownership(), { nebula: [], external: ['nebula-main'] });
    assert.deepEqual(studio.loads, [], 'reusing an external model does not reconfigure it');
    await assert.rejects(runtime.activate({ ...primary, cpuOnly:true }), /already has .* loaded outside Nebula/);
    await assert.rejects(runtime.release(), { code: 'UNSLOTH_EXTERNAL_MODELS' });
    assert.deepEqual(await runtime.release(null, { external: 'keep' }), []);
    assert.deepEqual([...studio.resident], ['nebula-main'], 'the user\'s copy is never unloaded');
  } finally { await studio.close(); }
});

test('reloading a Nebula-owned model for a different context preserves ownership', async () => {
  const studio=await fakeStudio();
  try {
    const runtime=runtimeFor(studio.url);
    await runtime.activate(primary);
    await runtime.activate({ ...primary, numCtx:16384 });
    assert.deepEqual(studio.loads,['nebula-main','nebula-main']);
    assert.deepEqual(await runtime.ownership(),{nebula:['nebula-main'],external:[]});
    assert.deepEqual(await runtime.release(),['nebula-main']);
  } finally { await studio.close(); }
});

test('a load cancelled while Studio finishes it is still Nebula\'s to release', async () => {
  const studio = await fakeStudio({ resident: ['user-model'] });
  try {
    const runtime = runtimeFor(studio.url);
    let finish;
    studio.hold = new Promise(resolve => { finish = resolve; });
    const arrived = new Promise(resolve => { studio.arrived = resolve; });
    const controller = new AbortController();
    const pending = runtime.withModel(primary, controller.signal, async () => assert.fail('the model must not be used'));
    await arrived;
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    finish();
    await new Promise(resolve => setTimeout(resolve, 50));   // Studio completes the abandoned load
    assert.deepEqual([...studio.resident], ['user-model', 'nebula-main']);
    assert.deepEqual(await runtime.ownership(), { nebula: ['nebula-main'], external: ['user-model'] });
    assert.deepEqual(await runtime.release(null, { external: 'keep' }), ['nebula-main']);
    assert.deepEqual([...studio.resident], ['user-model']);
  } finally { await studio.close(); }
});

test('a release cancelled while waiting its turn unloads nothing', async () => {
  const studio = await fakeStudio();
  try {
    const runtime = runtimeFor(studio.url);
    await runtime.activate(primary);
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    const busy = runtime.withModel(primary, null, () => gate);
    const controller = new AbortController();
    const waiting = runtime.release(controller.signal);
    controller.abort();
    await assert.rejects(waiting, { name: 'AbortError' });
    resume(); await busy;
    assert.deepEqual(studio.unloads, []);
    assert.deepEqual([...studio.resident], ['nebula-main']);
  } finally { await studio.close(); }
});

test('after Studio restarts, a same-named model loaded there by the user is not Nebula\'s', async () => {
  let studio = await fakeStudio();
  const port = studio.port, runtime = runtimeFor(studio.url);
  try {
    await runtime.activate(primary);
    assert.deepEqual((await runtime.ownership()).nebula, ['nebula-main']);
    await studio.close();
    // While Studio is down Nebula sees a refused connection and forgets what it had loaded there.
    await assert.rejects(runtime.ownership(), /offline/);
    studio = await fakeStudio({ port, resident: ['nebula-main'] });   // restarted; the user reloads the model by hand
    assert.deepEqual(await runtime.ownership(), { nebula: [], external: ['nebula-main'] });
    await assert.rejects(runtime.release(), { code: 'UNSLOTH_EXTERNAL_MODELS' });
    assert.deepEqual(studio.unloads, []);
  } finally { await studio.close(); }
});

test('a restart Nebula only notices afterwards: the missing model drops ownership', async () => {
  let studio = await fakeStudio();
  const port = studio.port, runtime = runtimeFor(studio.url);
  try {
    await runtime.activate(primary);
    await studio.close();
    studio = await fakeStudio({ port });                // back up empty before Nebula looked
    assert.deepEqual(await runtime.ownership(), { nebula: [], external: [] });
    studio.resident.add('nebula-main');                  // then the user loads the same model in Studio
    await assert.rejects(runtime.release(), { code: 'UNSLOTH_EXTERNAL_MODELS' });
    assert.deepEqual(studio.unloads, []);
  } finally { await studio.close(); }
});

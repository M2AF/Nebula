// Ollama GPU ownership: Nebula unloads only models it can show it loaded and last used. A model that only matches a
// configured tag is ambiguous and stays. A fake local Ollama endpoint is driven through the real ollama.mjs client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadedModels, ollamaLedger, preloadModel, streamChat, unloadModel } from './ollama.mjs';
import { OllamaLedger, keepAliveMs } from './ollama-ledger.mjs';
import { releaseOllamaGpu } from './resource-scheduler.mjs';

async function fakeOllama({ port = 0 } = {}) {
  const ollama = { resident: new Map(), calls: [], onUnload: null, holdUnload: null };
  const load = (name, keepAlive = '5m') => {
    const ms = keepAliveMs(keepAlive);
    ollama.resident.set(name, { name, digest: 'sha-' + name, size_vram: 4e9,
      expires_at: new Date(ms >= 2 ** 52 ? Date.parse('2318-08-24T00:00:00Z') : Date.now() + ms).toISOString() });
  };
  ollama.load = load;   // another program loading or using a tag
  ollama.server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = body ? JSON.parse(body) : {};
    ollama.calls.push(req.url + (data.model ? ' ' + data.model + (data.keep_alive === 0 ? ' unload' : '') : ''));
    res.setHeader('connection', 'close');
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [...ollama.resident.values()] }));
    if (req.url === '/api/generate' && data.keep_alive === 0) {
      if (ollama.holdUnload) await ollama.holdUnload;
      ollama.resident.delete(data.model);
      ollama.onUnload?.(data.model);
      return res.end('{"done":true}');
    }
    if (req.url === '/api/generate' || req.url === '/api/chat') {
      load(data.model, data.keep_alive);
      return res.end(JSON.stringify({ message: { role: 'assistant', content: 'ok' }, done: true, done_reason: 'stop' }) + '\n');
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(resolve => ollama.server.listen(port, '127.0.0.1', resolve));
  ollama.port = ollama.server.address().port;
  ollama.host = 'http://127.0.0.1:' + ollama.port;
  ollama.close = () => new Promise(resolve => ollama.server.close(resolve));
  return ollama;
}

const configured = ['gemma4:12b', 'gemma4:e4b', 'embeddinggemma'];
const release = (ollama, options = {}) => releaseOllamaGpu({ host: ollama.host, owned: configured, loadedModels, unloadModel,
  ledger: ollamaLedger, gpuOnly: true, ...options });
const chat = (ollama, model) => streamChat({ host: ollama.host, messages: [{ role: 'user', content: 'hi' }],
  settings: { model, keepAlive: '30m', numCtx: 4096 }, onDelta: () => {} });

test('a model Nebula loaded and last used is released; the GPU handoff unloads it', async () => {
  const ollama = await fakeOllama();
  try {
    await preloadModel('gemma4:12b', { host: ollama.host });
    await chat(ollama, 'gemma4:12b');
    const result = await release(ollama, { foreign: 'refuse' });
    assert.deepEqual(result, { unloaded: ['gemma4:12b'], foreign: [], ambiguous: [], remaining: [] });
    assert.equal(ollama.resident.size, 0);
    assert.equal(ollamaLedger.entry(ollama.host, 'gemma4:12b'), null, 'the unload clears Nebula\'s claim');
  } finally { await ollama.close(); }
});

test('the same tag already loaded by the user before Nebula used it is ambiguous: refused, or left', async () => {
  const ollama = await fakeOllama();
  try {
    ollama.load('gemma4:12b', '5m');                     // the user ran `ollama run gemma4:12b`
    await preloadModel('gemma4:12b', { host: ollama.host });
    await assert.rejects(release(ollama, { foreign: 'refuse' }), error => error.code === 'OLLAMA_AMBIGUOUS_OWNER'
      && /gemma4:12b \(it was already loaded before Nebula used it\)/.test(error.message) && /ollama stop gemma4:12b/.test(error.message));
    assert.ok(ollama.resident.has('gemma4:12b'), 'nothing unloaded before the refusal');
    const left = await release(ollama, { foreign: 'leave' });
    assert.deepEqual(left, { unloaded: [], foreign: [], ambiguous: ['gemma4:12b'], remaining: [] });
    assert.ok(ollama.resident.has('gemma4:12b'));
  } finally { await ollama.close(); }
});

test('another program using Nebula\'s model after Nebula makes it ambiguous; a configured tag with no record too', async () => {
  const ollama = await fakeOllama();
  try {
    await preloadModel('gemma4:12b', { host: ollama.host });
    ollama.load('gemma4:12b', '5m');                     // another client's request moved Ollama's expiry
    ollama.load('gemma4:e4b', '5m');                     // configured Fast tag, loaded by someone else
    const left = await release(ollama, { foreign: 'leave' });
    assert.deepEqual(left.unloaded, []);
    assert.deepEqual(left.ambiguous.sort(), ['gemma4:12b', 'gemma4:e4b']);
    await assert.rejects(release(ollama, { foreign: 'refuse' }), /another program used it after Nebula/);
    await chat(ollama, 'gemma4:12b');                    // Nebula is the last user again
    assert.deepEqual((await release(ollama, { foreign: 'leave' })).unloaded, ['gemma4:12b']);
  } finally { await ollama.close(); }
});

test('a persisted ledger keeps Nebula\'s models across an app restart', async () => {
  const ollama = await fakeOllama();
  const folder = mkdtempSync(join(tmpdir(), 'nebula-ollama-ledger-'));
  try {
    const ps = async host => (await loadedModels({ host })).map(model => ({ name: model.name, digest: model.digest, expiresAt: model.expiresAt }));
    const first = new OllamaLedger({ ps, file: join(folder, 'ledger.json') });
    await first.claim(ollama.host, 'gemma4:12b');
    ollama.load('gemma4:12b', '30m');                    // Nebula's own request, as preloadModel would make it
    first.used(ollama.host, 'gemma4:12b', '30m');
    const second = new OllamaLedger({ ps, file: join(folder, 'ledger.json') });   // the next app session
    const result = await releaseOllamaGpu({ host: ollama.host, owned: configured, loadedModels, unloadModel, ledger: second, foreign: 'refuse' });
    assert.deepEqual(result.unloaded, ['gemma4:12b']);
    const fresh = new OllamaLedger({ ps, file: join(folder, 'missing.json') });   // no record: conservative
    ollama.load('gemma4:12b', '30m');
    await assert.rejects(releaseOllamaGpu({ host: ollama.host, owned: configured, loadedModels, unloadModel, ledger: fresh, foreign: 'refuse' }),
      /no record that Nebula loaded it/);
  } finally { await ollama.close(); rmSync(folder, { recursive: true, force: true }); }
});

test('an Ollama restart drops Nebula\'s claim; the user\'s reload of the same tag is not Nebula\'s', async () => {
  let ollama = await fakeOllama();
  const port = ollama.port;
  await preloadModel('gemma4:12b', { host: ollama.host });
  assert.equal(ollamaLedger.entry(ollama.host, 'gemma4:12b')?.state, 'owned');
  await ollama.close();
  await assert.rejects(loadedModels({ host: 'http://127.0.0.1:' + port }));
  assert.equal(ollamaLedger.entry('http://127.0.0.1:' + port, 'gemma4:12b'), null, 'connection refused forgets the claim');
  ollama = await fakeOllama({ port });
  try {
    ollama.load('gemma4:12b', '30m');                    // the user reloads it, even with Nebula's keep_alive
    const left = await release(ollama, { foreign: 'leave' });
    assert.deepEqual([left.unloaded, left.ambiguous], [[], ['gemma4:12b']]);
  } finally { await ollama.close(); }
});

test('a model appearing mid-handoff refuses the exclusive render after Nebula\'s own unloads', async () => {
  const ollama = await fakeOllama();
  try {
    await preloadModel('gemma4:12b', { host: ollama.host });
    ollama.onUnload = () => { ollama.onUnload = null; ollama.load('llama3.1:8b', '5m'); ollama.load('gemma4:e4b', '5m'); };
    await assert.rejects(release(ollama, { foreign: 'refuse' }), error => error.code === 'OLLAMA_FOREIGN_MODELS' && error.models.includes('llama3.1:8b'));
    assert.ok(!ollama.resident.has('gemma4:12b'), 'Nebula\'s own model was released');
    assert.ok(ollama.resident.has('llama3.1:8b') && ollama.resident.has('gemma4:e4b'), 'newcomers stay loaded');
    const left = await release(ollama, { foreign: 'leave' });
    assert.deepEqual([left.foreign, left.ambiguous], [['llama3.1:8b'], ['gemma4:e4b']]);
  } finally { await ollama.close(); }
});

test('cancelling mid-handoff stops before the next unload and keeps the claim for a retry', async () => {
  const ollama = await fakeOllama();
  try {
    await preloadModel('gemma4:12b', { host: ollama.host });
    await preloadModel('gemma4:e4b', { host: ollama.host });
    const controller = new AbortController();
    let unblock;
    ollama.holdUnload = new Promise(resolve => { unblock = resolve; });
    const pending = release(ollama, { foreign: 'refuse', signal: controller.signal });
    while (!ollama.calls.some(call => call.endsWith(' unload'))) await new Promise(resolve => setImmediate(resolve));
    controller.abort(new Error('stopped'));
    await assert.rejects(pending, /stopped|aborted/i);
    unblock(); ollama.holdUnload = null;
    assert.equal(ollama.calls.filter(call => call.endsWith(' unload')).length, 1, 'no unload after the cancel');
    const retry = await release(ollama, { foreign: 'refuse' });
    assert.ok(retry.unloaded.length >= 1 && retry.remaining.length === 0 && ollama.resident.size === 0);
  } finally { await ollama.close(); }
});

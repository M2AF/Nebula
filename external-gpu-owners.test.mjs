// GPU handoff on a shared local Ollama server: Nebula releases its own models and leaves other programs' models
// alone. A fake Ollama endpoint answers /api/ps and keep_alive:0 unloads, driven through the real ollama.mjs client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { loadedModels, unloadModel } from './ollama.mjs';
import { nebulaOllamaModels, releaseOllamaGpu } from './resource-scheduler.mjs';

const GB = 2 ** 30;
const settings = { model: 'gemma4:12b', fastModel: 'gemma4:e4b-it-q4_K_M', cpuModel: 'qwen4:35b-a3b-q4_K_M',
  assistantModel: 'qwen3.5:2b-q4_K_M', voiceModel: 'gemma4:e2b' };
const embedding = 'embeddinggemma';

async function fakeOllama(models, { stuck = [] } = {}) {
  const resident = new Map(models.map(model => [model.name, model])), unloads = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [...resident.values()].map(({ name, vram }) =>
      ({ name, model: name, size: vram + GB, size_vram: vram })) }));
    if (req.url === '/api/generate') {
      const { model, keep_alive } = JSON.parse(body);
      if (keep_alive !== 0 || !resident.has(model)) { res.statusCode = 404; return res.end('{"error":"model not found"}'); }
      unloads.push(model);
      if (!stuck.includes(model)) resident.delete(model);
      return res.end('{"done":true}');
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { host: 'http://127.0.0.1:' + server.address().port, unloads, resident, close: () => new Promise(resolve => server.close(resolve)) };
}
const release = (ollama, options) => releaseOllamaGpu({ host: ollama.host, loadedModels, unloadModel,
  owned: nebulaOllamaModels(settings, [embedding]), ...options });

test('image handoff unloads Nebula models and leaves another program\'s model loaded', async () => {
  const ollama = await fakeOllama([{ name: 'gemma4:12b', vram: 9 * GB }, { name: embedding, vram: 0 },
    { name: 'llama3.1:8b', vram: 5 * GB }, { name: 'phi4-mini:latest', vram: 0 }]);
  try {
    const result = await release(ollama, { foreign: 'leave', keepIdle: [embedding] });
    assert.deepEqual(result, { unloaded: ['gemma4:12b'], foreign: ['llama3.1:8b'], ambiguous: [], remaining: [] });
    assert.deepEqual(ollama.unloads, ['gemma4:12b'], 'only Nebula\'s model was asked to unload');
    assert.deepEqual([...ollama.resident.keys()], [embedding, 'llama3.1:8b', 'phi4-mini:latest']);
  } finally { await ollama.close(); }
});

test('Blender handoff refuses before unloading anything when another program holds GPU memory', async () => {
  const ollama = await fakeOllama([{ name: 'gemma4:12b', vram: 9 * GB }, { name: 'llama3.1:8b', vram: 5 * GB }]);
  try {
    await assert.rejects(release(ollama, { foreign: 'refuse', gpuOnly: true }), /llama3\.1:8b\) is using the GPU/);
    assert.deepEqual(ollama.unloads, [], 'Nebula\'s own model stays loaded too, so a refused render changes nothing');
    await assert.rejects(release(ollama, { foreign: 'refuse', foreignMessage: () => 'Another Ollama model is using the GPU.' }),
      /^Error: Another Ollama model is using the GPU\.$/);
  } finally { await ollama.close(); }
});

test('Nebula-owned sessions keep today\'s behavior, now including the assistant and voice models', async () => {
  const ollama = await fakeOllama([{ name: 'gemma4:12b', vram: 9 * GB }, { name: 'qwen3.5:2b-q4_K_M', vram: 2 * GB },
    { name: 'gemma4:e2b', vram: 3 * GB }, { name: embedding, vram: GB }, { name: 'gemma4:e4b-it-q4_K_M', vram: 0 }]);
  try {
    const result = await release(ollama, { foreign: 'refuse', gpuOnly: true });
    assert.deepEqual(result.foreign, []);
    assert.deepEqual(ollama.unloads, ['gemma4:12b', 'qwen3.5:2b-q4_K_M', 'gemma4:e2b', embedding]);
    assert.deepEqual(result.remaining, []);
    assert.deepEqual([...ollama.resident.keys()], ['gemma4:e4b-it-q4_K_M'], 'gpuOnly leaves a model that is only in system RAM');
  } finally { await ollama.close(); }
});

test('a model only in system RAM never blocks the GPU, and :latest names match', async () => {
  const ollama = await fakeOllama([{ name: 'mistral:latest', vram: 0 }, { name: 'gemma4:12b', vram: 9 * GB }]);
  try {
    const owned = nebulaOllamaModels({ ...settings, model: 'mistral' }, [embedding]);
    assert.ok(owned.has('mistral') && !owned.has('gemma4:12b'));
    const result = await releaseOllamaGpu({ host: ollama.host, loadedModels, unloadModel, owned, foreign: 'leave' });
    assert.deepEqual(result, { unloaded: ['mistral:latest'], foreign: ['gemma4:12b'], ambiguous: [], remaining: [] });
  } finally { await ollama.close(); }
});

test('a private server Nebula started counts every model as its own', async () => {
  const ollama = await fakeOllama([{ name: 'anything:7b', vram: 4 * GB }, { name: 'other:3b', vram: 2 * GB }]);
  try {
    const result = await releaseOllamaGpu({ host: ollama.host, loadedModels, unloadModel, owned: [], serverOwned: true, foreign: 'refuse' });
    assert.deepEqual(result, { unloaded: ['anything:7b', 'other:3b'], foreign: [], ambiguous: [], remaining: [] });
  } finally { await ollama.close(); }
});

test('a Nebula model that Ollama does not release is reported, so Blender stops', async () => {
  const ollama = await fakeOllama([{ name: 'gemma4:12b', vram: 9 * GB }], { stuck: ['gemma4:12b'] });
  try {
    const result = await release(ollama, { foreign: 'refuse', gpuOnly: true });
    assert.deepEqual(result.remaining, ['gemma4:12b']);
  } finally { await ollama.close(); }
});

test('a foreign model that appears during release blocks Blender and stays resident', async () => {
  const ollama = await fakeOllama([{ name: 'gemma4:12b', vram: 9 * GB }]);
  try {
    await assert.rejects(release(ollama, { foreign:'refuse', gpuOnly:true,
      unloadModel:async (name, options) => {
        await unloadModel(name, options);
        ollama.resident.set('other:7b',{name:'other:7b',vram:4*GB});
      } }), /other:7b/);
    assert.deepEqual(ollama.unloads,['gemma4:12b']);
    assert.ok(ollama.resident.has('other:7b'));
  } finally { await ollama.close(); }
});

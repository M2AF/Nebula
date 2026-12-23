import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogEntry, gemmaCatalog, isGemmaModel, pickGpu, rateCatalog, rateFit, readHardware } from './gemma-models.mjs';
import { chatCatalogEntry, rateChatModels, rateCpuFit } from './chat-models.mjs';
import { registerSetup } from './desktop-setup.mjs';
import { normalizeSettings } from './ollama.mjs';
import { ollamaHost, setOllamaHost } from './ollama-host.mjs';

const pc = (vram, ram) => ({ gpu: vram ? { name: 'Card', vram: vram * 1e9, vendor: 'amd' } : null, ram: ram * 1e9 });

test('model setup downloads GPU and CPU choices on their own services and commits only after success', async t => {
  const beforeFetch = globalThis.fetch, beforeHost = ollamaHost();
  t.after(() => { globalThis.fetch = beforeFetch; setOllamaHost(beforeHost); });
  setOllamaHost('http://main.invalid');
  const names = new Set(['gemma4:12b', 'gemma4:e4b-it-q4_K_M']);
  const pulls = []; let cpuStarted = 0, fail = false, version = '0.40.21';
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).endsWith('/api/version')) return Response.json({ version });
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [...names].map(name => ({ name })) });
    if (String(url).endsWith('/api/pull')) {
      const { model } = JSON.parse(options.body); pulls.push({ url, model });
      if (fail) throw Error('Download failed');
      names.add(model); return new Response('{"status":"success"}\n');
    }
    throw Error('Unexpected fixture URL ' + url);
  };
  const state = { settings: normalizeSettings({ cpuAllowPaging: true }) }, handlers = new Map();
  registerSetup({ handle: (name, handler) => handlers.set(name, handler), send: () => {}, getState: () => state, save: async () => {},
    runtimeDir: 'C:/__nebula_missing_fixture_runtime__', readHardware: async () => pc(16, 32),
    ollamaExecutable: async () => 'C:/fixture/ollama.exe', ollamaUp: async () => true, comfyUp: async () => false,
    ensureCpuOllama: async () => { cpuStarted++; return { ok: true }; }, requireIdle: () => {} });
  await handlers.get('setup-install')('models', { smart: 'qwen3.5:9b-q4_K_M', fast: 'gemma4:e4b-it-q4_K_M', cpu: 'qwen3.5:4b-q4_K_M' });
  assert.equal(cpuStarted, 1);
  assert.equal(pulls.find(p => p.model === 'qwen3.5:9b-q4_K_M').url, 'http://main.invalid:11434/api/pull');
  assert.equal(pulls.find(p => p.model === 'qwen3.5:4b-q4_K_M').url, 'http://127.0.0.1:11436/api/pull');
  assert.equal(state.settings.cpuModel, 'qwen3.5:4b-q4_K_M');
  fail = true;
  await assert.rejects(handlers.get('setup-install')('models', { smart: 'qwen3.5:27b-q4_K_M', fast: 'gemma4:e4b-it-q4_K_M' }), /Download failed/);
  assert.equal(state.settings.model, 'qwen3.5:9b-q4_K_M');
  version = '0.40.13';
  await assert.rejects(handlers.get('setup-install')('models', { smart: 'qwen4:35b-a3b-q4_K_M', fast: 'gemma4:e4b-it-q4_K_M' }), /requires Ollama 0.40.21/);
  await assert.rejects(handlers.get('setup-install')('models', { smart: 'qwen3.5:9b-q4_K_M', fast: 'qwen3.5:4b-q4_K_M' }), /Fast must be Gemma/);
  fail = false; state.settings.numGpu = 999;
  await handlers.get('setup-install')('models', { smart: 'qwen3.5:27b-q4_K_M', fast: 'gemma4:e4b-it-q4_K_M' });
  assert.equal(state.settings.numGpu, null, 'large GPU model switches all-GPU placement to automatic spillover');
});

test('Qwen GPU and CPU ratings distinguish RAM fit, paging admission and models too large', () => {
  const rows = rateChatModels(pc(16 * 2 ** 30 / 1e9, 32 * 2 ** 30 / 1e9), { numCtx: 65536, allowPaging: true });
  assert.equal(rows.find(row => row.tag === 'qwen3.5:4b-q4_K_M').fit, 'fits');
  assert.equal(rows.find(row => row.tag === 'qwen3.5:4b-q4_K_M').cpuFit, 'ram');
  const qwen = rows.find(row => row.tag === 'qwen4:35b-a3b-q4_K_M');
  assert.equal(qwen.fit, 'slower'); assert.equal(qwen.cpuFit, 'paging');
  const fullPrecision = qwen.versions.find(version => version.tag.endsWith('-bf16'));
  assert.equal(fullPrecision.fit, 'too-big'); assert.equal(fullPrecision.cpuFit, 'too-big');
  assert.equal(qwen.versions.find(version => version.tag.startsWith('qwen4-quality:')).fit,'slower');
  assert.equal(rateCpuFit(37, pc(16, 32)), 'paging-disabled');
  assert.equal(rateCpuFit(37, pc(16, 64)), 'ram');
  assert.equal(rateCpuFit(37, pc(16, 8), { allowPaging: true }), 'too-big');
  assert.equal(chatCatalogEntry('qwen4:35b-a3b-bf16').gb, 114);
  assert.equal(chatCatalogEntry('qwen4:35b-a3b-mlx-bf16'), null);
  assert.equal(chatCatalogEntry('gemma4:12b').tag, 'gemma4:12b');
  const muse = rows.find(row => row.tag === 'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL');
  assert.equal(muse.family, 'muse');
  assert.equal(muse.fit, 'slower');
  assert.equal(chatCatalogEntry('Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL').gb, 15.7);
});

test('the catalog lists only local Gemma 4 builds and knows their other names', () => {
  for (const row of gemmaCatalog) {
    assert.ok(isGemmaModel(row.tag), row.tag);
    for (const version of row.versions) assert.ok(isGemmaModel(version.tag), version.tag);
  }
  assert.equal(catalogEntry('gemma4:12b-it-q4_K_M').tag, 'gemma4:12b', 'the Windows download of the plain tag');
  assert.equal(catalogEntry('gemma4:31b-it-q8_0').kind, 'higher quality');
  assert.equal(catalogEntry('qwen3.5:9b'), null);
  for (const name of ['qwen3.5:9b', 'gemma4:cloud', 'gemma4:31b-cloud', 'gemma4:12b-mlx', 'llama3']) assert.equal(isGemmaModel(name), false, name);
});

test('rates fit against graphics memory, then system memory', () => {
  assert.equal(rateFit(8, { vramGb: 16, ramGb: 32 }), 'fits');
  assert.equal(rateFit(18, { vramGb: 16, ramGb: 32 }), 'slower');
  assert.equal(rateFit(63, { vramGb: 16, ramGb: 32 }), 'too-big');
  assert.equal(rateFit(6.6, { vramGb: 0, ramGb: 16 }), 'cpu');
  assert.equal(rateFit(8, { vramGb: 0, ramGb: 8 }), 'too-big');
});

test('suggests a Smart and Fast pair that suits the PC', () => {
  assert.deepEqual(rateCatalog(pc(16, 32)).suggested, { smart: 'gemma4:12b', fast: 'gemma4:e4b-it-q4_K_M' }, 'this PC: the setup it already uses');
  assert.deepEqual(rateCatalog(pc(24, 32)).suggested, { smart: 'gemma4:26b', fast: 'gemma4:e4b-it-q4_K_M' });
  assert.deepEqual(rateCatalog(pc(6, 16)).suggested, { smart: 'gemma4:e4b-it-q4_K_M', fast: 'gemma4:e2b' }, 'nothing fits: no 12B spilling into RAM');
  assert.deepEqual(rateCatalog(pc(0, 16)).suggested, { smart: 'gemma4:e4b-it-q4_K_M', fast: 'gemma4:e2b' }, 'no graphics card');
  const rows = rateCatalog(pc(16, 32)).rows;
  assert.equal(rows.find(row => row.size === '26b').fit, 'slower');
});

test('reads the real graphics memory from the registry, ignoring virtual adapters', async () => {
  const adapters = [
    { DriverDesc: 'Virtual Desktop Monitor' },
    { DriverDesc: 'Meta Virtual Monitor', 'HardwareInformation.qwMemorySize': 1 },
    { DriverDesc: 'AMD Radeon RX 9070', 'HardwareInformation.qwMemorySize': 17095983104 },
    { DriverDesc: 'Intel(R) UHD Graphics', 'HardwareInformation.MemorySize': [0, 0, 0, 32] }
  ];
  assert.deepEqual(pickGpu(adapters), { name: 'AMD Radeon RX 9070', vram: 17095983104, vendor: 'amd' });
  assert.equal(pickGpu([{ DriverDesc: 'NVIDIA GeForce RTX 4060', 'HardwareInformation.qwMemorySize': 8589934592 }]).vendor, 'nvidia');
  assert.equal(pickGpu([]), null);
  assert.deepEqual(await readHardware({ run: async () => 'not json', ram: 1 }), { gpu: null, ram: 1 });
});

test('the fit estimate grows with the context and shrinks with a quantized KV cache', async () => {
  const { kvCacheGb } = await import('./gemma-models.mjs');
  assert.equal(kvCacheGb(), 1.5, 'the default (32K, f16) keeps the old estimate');
  assert.equal(kvCacheGb(131072, 'f16'), 6);
  assert.equal(kvCacheGb(131072, 'q8_0'), 3);
  assert.equal(kvCacheGb(65536, 'q4_0'), 0.75);
  // 12B on a 12 GB card: fits at 32K, but 64K with an f16 cache spills (about 12.2 GB); an 8-bit cache brings it back.
  assert.equal(rateFit(8, { vramGb: 12, ramGb: 32 }), 'fits');
  assert.equal(rateFit(8, { vramGb: 12, ramGb: 32, numCtx: 65536, kvCacheType: 'f16' }), 'slower');
  assert.equal(rateFit(8, { vramGb: 12, ramGb: 32, numCtx: 65536, kvCacheType: 'q8_0' }), 'fits');
  assert.equal(rateCatalog({ gpu: { vram: 12e9 }, ram: 32e9 }, { numCtx: 65536, kvCacheType: 'f16' }).rows.find(row => row.size === '12b').fit, 'slower');
});

// Owned Electron check for Auto CPU-helper routing, calculator routing, explicit-model pinning,
// and offline/missing helper refusal while the GPU is reserved.
// CPU-only (--disable-gpu), disposable profile, fake Ollama servers (answering GET /api/ps).
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const GPU_MODEL = 'gemma4:12b';
const FAST_MODEL = 'gemma4:e4b-it-q4_K_M';
const CPU_MODEL = 'qwen3.5:2b-q4_K_M';
const CPU_PORT = 11436;

const output = checkDir('cpu-helper-routing');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-cpu-routing-'));

const gpuChatRequests = [];
const cpuChatRequests = [];
const gpuUrls = [];
const cpuUrls = [];
let holdPreload = false;
let releasePreload = null;
let resolvePreloadArrived = null;
let preloadArrived = new Promise(r => { resolvePreloadArrived = r; });

const gpuServer = createServer(async (req, res) => {
  gpuUrls.push(req.method + ' ' + req.url);
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.40.21' }));
  if (req.url === '/api/tags') {
    return res.end(JSON.stringify({
      models: [GPU_MODEL, FAST_MODEL, CPU_MODEL, 'embeddinggemma'].map(name => ({ name, size: 512 * 1024 * 1024 }))
    }));
  }
  if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [] }));
  if (req.url === '/api/embed') return res.end(JSON.stringify({ embeddings: [[1, 0, 0]] }));
  if (req.url === '/api/generate') {
    if (holdPreload && body.keep_alive !== 0) {
      resolvePreloadArrived?.();
      await new Promise(r => { releasePreload = r; });
    }
    return res.end(JSON.stringify({ done: true }));
  }
  if (req.url === '/api/chat') {
    gpuChatRequests.push(body);
    const userText = [...(body.messages || [])].reverse().find(m => m.role === 'user')?.content || '';
    return res.end(JSON.stringify({
      message: { content: 'gpu-model-reply: ' + userText },
      done: true,
      done_reason: 'stop',
      prompt_eval_count: 140,
      eval_count: 14
    }) + '\n');
  }
  res.end(JSON.stringify({ done: true }));
});

let cpuInstalled = true;
function makeCpuServer() {
  return createServer(async (req, res) => {
    cpuUrls.push(req.method + ' ' + req.url);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.40.21' }));
    if (req.url === '/api/tags') {
      return res.end(JSON.stringify({
        models: cpuInstalled ? [{ name: CPU_MODEL, size: 512 * 1024 * 1024 }] : []
      }));
    }
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [] }));
    if (req.url === '/api/generate') return res.end(JSON.stringify({ done: true }));
    if (req.url === '/api/chat') {
      cpuChatRequests.push(body);
      const userText = [...(body.messages || [])].reverse().find(m => m.role === 'user')?.content || '';
      return res.end(JSON.stringify({
        message: { content: 'cpu-helper-reply: ' + userText },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 90,
        eval_count: 10
      }) + '\n');
    }
    res.end(JSON.stringify({ done: true }));
  });
}

await new Promise(r => gpuServer.listen(0, '127.0.0.1', r));
const gpuHost = 'http://127.0.0.1:' + gpuServer.address().port;

let cpuServer = makeCpuServer();
await new Promise(r => cpuServer.listen(CPU_PORT, '127.0.0.1', r));

const state = migrateWorkspace();
state.settings = normalizeSettings({
  model: GPU_MODEL,
  fastModel: FAST_MODEL,
  cpuModel: CPU_MODEL,
  cpuAdvisor: true,
  cpuAllowPaging: true,
  cpuContext: 8192,
  useFast: false,
  useCpuModel: false,
  inferenceBackend: 'ollama',
  pcAssistantEnabled: false,
  ollamaUrl: gpuHost,
  comfyUrl: gpuHost,
  setupDone: true,
  ollamaAutoStart: false,
  numCtx: 8192
});
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const exe = process.env.NEBULA_PC_EXECUTABLE;
const mode = exe ? 'packaged' : 'source';
let app;
const pageErrors = [];
const results = {};

try {
  app = await electron.launch({
    ...(exe ? { executablePath: exe, args: ['--disable-gpu'] } : { args: ['--disable-gpu', resolve('desktop.mjs')] }),
    env: {
      ...process.env,
      GEMMA_HARNESS_USER_DATA: profile,
      GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'outputs'),
      OLLAMA_HOST: gpuHost,
      GEMMA_PHONE_PORT: '49697'
    }
  });
  const page = await app.firstWindow();
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.locator('#prompt').waitFor({ state: 'visible', timeout: 30000 });

  // Enable Auto mode
  await page.evaluate(() => localStorage.setItem('nebula.adaptive', 'true'));
  await page.reload();
  await page.locator('#prompt').waitFor({ state: 'visible', timeout: 30000 });
  assert.equal(await page.locator('#agent-adaptive').isChecked(), true, 'Auto mode should be enabled');

  // Reserve the GPU via a real scheduler lease (model preload held open by fake GPU Ollama)
  holdPreload = true;
  await page.evaluate(() => {
    window.__preloadPromise = window.workspace.preloadModel().catch(err => ({ error: String(err?.message || err) }));
  });
  await Promise.race([
    preloadArrived,
    new Promise((_, rej) => setTimeout(() => rej(new Error('Timed out waiting for GPU preload reservation')), 15000))
  ]);

  const snapWhileReserved = await page.evaluate(() => window.workspace.recentMetrics());
  assert.ok(snapWhileReserved.scheduler?.gpu?.busy >= 1 || snapWhileReserved.scheduler?.gpu?.active >= 1 || JSON.stringify(snapWhileReserved.scheduler).includes('model-preload'),
    'Expected active GPU reservation in scheduler snapshot: ' + JSON.stringify(snapWhileReserved.scheduler));

  // Case 1: Auto + GPU reserved -> simple chat routes to CPU helper
  await page.locator('#prompt').fill('Hello, how are you?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector('#messages')?.textContent?.includes('cpu-helper-reply: Hello, how are you?') &&
    document.querySelector('#stop')?.hidden === true,
    null, { timeout: 20000 }
  );
  const afterCase1Load = await page.evaluate(() => window.workspace.load());
  const afterCase1Metrics = await page.evaluate(() => window.workspace.recentMetrics());
  assert.equal(afterCase1Load.messages.at(-1).model, CPU_MODEL, 'Case 1 saved message should use CPU helper model');
  assert.equal(cpuChatRequests.length, 1, 'Case 1 should send 1 /api/chat to CPU helper');
  assert.equal(gpuChatRequests.length, 0, 'Case 1 should send 0 /api/chat to GPU server');
  const m1 = afterCase1Metrics.records.at(-1);
  assert.equal(m1?.model, CPU_MODEL, 'Case 1 run metrics should record CPU helper model: ' + JSON.stringify(m1));
  assert.equal(m1?.profile, 'cpu', 'Case 1 run metrics should record cpu profile: ' + JSON.stringify(m1));
  assert.equal(m1?.status, 'ok', 'Case 1 run metrics status should be ok');
  await page.screenshot({ path: join(output, `${mode}-case1-cpu-helper.png`) });
  results.autoCpuHelper = { ok: true, model: m1.model, profile: m1.profile, status: m1.status, turns: m1.turns, cpuRequests: cpuChatRequests.length, gpuRequests: gpuChatRequests.length };

  // Case 2: Auto + GPU reserved -> standalone arithmetic routes to calculator (0 model requests)
  await page.evaluate(() => window.workspace.newChat());
  await page.reload();
  await page.locator('#prompt').waitFor({ state: 'visible', timeout: 20000 });
  assert.equal(await page.locator('#agent-adaptive').isChecked(), true);
  await page.locator('#prompt').fill('Calculate 17 * 23 + 19.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector('#messages')?.textContent?.includes('17 * 23 + 19 = 410') &&
    document.querySelector('#stop')?.hidden === true,
    null, { timeout: 20000 }
  );
  const afterCase2Load = await page.evaluate(() => window.workspace.load());
  const afterCase2Metrics = await page.evaluate(() => window.workspace.recentMetrics());
  assert.equal(cpuChatRequests.length, 1, 'Case 2 calculator must not call CPU helper');
  assert.equal(gpuChatRequests.length, 0, 'Case 2 calculator must not call GPU server');
  assert.ok(afterCase2Load.events.some(e => e.type === 'tool' && e.name === 'calculate' && e.result?.ok === true),
    'Case 2 events should show deterministic calculate tool');
  const m2 = afterCase2Metrics.records.at(-1);
  assert.equal(m2?.turns, 0, 'Case 2 calculator run metrics should have 0 model turns: ' + JSON.stringify(m2));
  assert.equal(m2?.toolCalls, 1, 'Case 2 calculator run metrics should have 1 tool call: ' + JSON.stringify(m2));
  assert.equal(m2?.promptTokens, 0, 'Case 2 calculator run metrics should have 0 prompt tokens');
  assert.equal(m2?.status, 'ok', 'Case 2 calculator run metrics status should be ok');
  await page.screenshot({ path: join(output, `${mode}-case2-calculator.png`) });
  results.autoCalculator = { ok: true, turns: m2.turns, toolCalls: m2.toolCalls, promptTokens: m2.promptTokens, status: m2.status, cpuRequests: cpuChatRequests.length, gpuRequests: gpuChatRequests.length };

  // Case 3: Auto + GPU reserved + CPU helper NOT installed -> clear message, no silent GPU fallback
  cpuInstalled = false;
  await page.evaluate(() => window.workspace.newChat());
  await page.reload();
  await page.locator('#prompt').waitFor({ state: 'visible', timeout: 20000 });
  await page.locator('#prompt').fill('Good evening!');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  try {
    await page.waitForFunction(() => {
      const text = document.body?.textContent || '';
      return text.includes('Another task is using the GPU, so Nebula did not switch to the Smart model') &&
        document.querySelector('#stop')?.hidden === true;
    }, null, { timeout: 10000 });
  } catch (err) {
    const diag = await page.evaluate(async () => ({
      messages: document.querySelector('#messages')?.textContent || '',
      load: await window.workspace.load(),
      metrics: await window.workspace.recentMetrics()
    }));
    throw new Error('Case 3 failed: ' + err.message + '\nDIAG: ' + JSON.stringify(diag).slice(0, 1500));
  }
  const afterCase3Metrics = await page.evaluate(() => window.workspace.recentMetrics());
  assert.equal(gpuChatRequests.length, 0, 'Case 3 must NOT fall back to GPU when CPU helper model is not installed');
  const m3 = afterCase3Metrics.records.at(-1);
  assert.equal(m3?.model, CPU_MODEL, 'Case 3 metrics should record attempted CPU helper, not GPU model: ' + JSON.stringify(m3));
  assert.equal(m3?.profile, 'cpu', 'Case 3 metrics should record cpu profile');
  assert.notEqual(m3?.status, 'ok', 'Case 3 metrics should record failure status');
  await page.screenshot({ path: join(output, `${mode}-case3-helper-missing.png`) });
  results.helperNotInstalled = { ok: true, model: m3?.model, profile: m3?.profile, status: m3?.status, gpuRequests: gpuChatRequests.length };

  // Case 4: Auto + GPU reserved + CPU helper OFFLINE -> clear message, no silent GPU fallback
  cpuServer.closeAllConnections();
  await new Promise(r => cpuServer.close(r));
  cpuServer = null;
  await page.evaluate(() => window.workspace.newChat());
  await page.reload();
  await page.locator('#prompt').waitFor({ state: 'visible', timeout: 20000 });
  await page.locator('#prompt').fill('Good morning!');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => {
    const text = document.body?.textContent || '';
    return text.includes('Another task is using the GPU, so Nebula did not switch to the Smart model') &&
      document.querySelector('#stop')?.hidden === true;
  }, null, { timeout: 20000 });
  const afterCase4Metrics = await page.evaluate(() => window.workspace.recentMetrics());
  assert.equal(gpuChatRequests.length, 0, 'Case 4 must NOT fall back to GPU when CPU helper is offline');
  const m4 = afterCase4Metrics.records.at(-1);
  assert.equal(m4?.model, CPU_MODEL, 'Case 4 metrics should record attempted CPU helper, not GPU model: ' + JSON.stringify(m4));
  assert.equal(m4?.profile, 'cpu', 'Case 4 metrics should record cpu profile');
  assert.notEqual(m4?.status, 'ok', 'Case 4 metrics should record failure status');
  await page.screenshot({ path: join(output, `${mode}-case4-helper-offline.png`) });
  results.helperOffline = { ok: true, model: m4?.model, profile: m4?.profile, status: m4?.status, gpuRequests: gpuChatRequests.length };

  // Case 5: Explicit model choice (Auto OFF) + GPU reserved -> NEVER rerouted to CPU helper; runs on GPU once free
  cpuInstalled = true;
  cpuServer = makeCpuServer();
  await new Promise(r => cpuServer.listen(CPU_PORT, '127.0.0.1', r));
  await page.evaluate(() => {
    localStorage.setItem('nebula.adaptive', 'false');
    return window.workspace.newChat();
  });
  await page.reload();
  await page.locator('#prompt').waitFor({ state: 'visible', timeout: 20000 });
  assert.equal(await page.locator('#agent-adaptive').isChecked(), false, 'Auto mode should be OFF for explicit model test');
  await page.locator('#prompt').fill('Hello, how are you?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  // Wait briefly while GPU is still reserved: CPU helper must NOT be called
  await new Promise(r => setTimeout(r, 1500));
  assert.equal(cpuChatRequests.length, 1, 'Case 5 explicit model must NEVER reroute to CPU helper while GPU is reserved');
  // Release GPU preload reservation so the explicit GPU model run proceeds
  holdPreload = false;
  releasePreload?.();
  await page.waitForFunction(() =>
    document.querySelector('#messages')?.textContent?.includes('gpu-model-reply: Hello, how are you?') &&
    document.querySelector('#stop')?.hidden === true,
    null, { timeout: 20000 }
  );
  const afterCase5Load = await page.evaluate(() => window.workspace.load());
  const afterCase5Metrics = await page.evaluate(() => window.workspace.recentMetrics());
  assert.equal(afterCase5Load.messages.at(-1).model, GPU_MODEL, 'Case 5 saved message should use explicit GPU model');
  assert.equal(gpuChatRequests.length, 1, 'Case 5 should send 1 /api/chat to explicit GPU model');
  assert.equal(cpuChatRequests.length, 1, 'Case 5 must still have 0 new /api/chat requests to CPU helper');
  const m5 = afterCase5Metrics.records.at(-1);
  assert.equal(m5?.model, GPU_MODEL, 'Case 5 run metrics should record explicit GPU model: ' + JSON.stringify(m5));
  assert.equal(m5?.profile, 'smart', 'Case 5 run metrics should record smart profile');
  assert.equal(m5?.turns, 1, 'Case 5 run metrics should record 1 model turn');
  assert.equal(m5?.status, 'ok', 'Case 5 run metrics status should be ok');
  await page.screenshot({ path: join(output, `${mode}-case5-explicit-gpu.png`) });
  results.explicitModelNotRerouted = { ok: true, model: m5.model, profile: m5.profile, status: m5.status, turns: m5.turns, cpuRequests: cpuChatRequests.length, gpuRequests: gpuChatRequests.length };

  assert.deepEqual(pageErrors, [], 'Unexpected page errors: ' + pageErrors.join('; '));
  await writeFile(join(output, `${mode}-results.json`), JSON.stringify({ ok: true, mode, results, pageErrors }, null, 2));
  console.log(`CPU-helper routing check (${mode}) PASSED:`, JSON.stringify(results));
} catch (err) {
  console.error('CHECK FAILED:', err.message);
  console.error('gpuUrls:', gpuUrls.slice(-20));
  console.error('cpuUrls:', cpuUrls.slice(-20));
  console.error('results so far:', JSON.stringify(results));
  if (app) {
    try {
      const p = app.windows()[0];
      if (p) {
        const dump = await p.evaluate(async () => ({
          messages: document.querySelector('#messages')?.textContent?.slice(-600) || '',
          stopHidden: document.querySelector('#stop')?.hidden,
          adaptiveChecked: document.querySelector('#agent-adaptive')?.checked,
          metrics: (await window.workspace.recentMetrics()).records.slice(-4)
        }));
        console.error('UI DUMP:', JSON.stringify(dump));
      }
    } catch {}
  }
  process.exitCode = 1;
} finally {
  holdPreload = false;
  releasePreload?.();
  await app?.close().catch(() => {});
  gpuServer.closeAllConnections();
  gpuServer.close();
  if (cpuServer) {
    cpuServer.closeAllConnections();
    cpuServer.close();
  }
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}

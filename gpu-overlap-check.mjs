// Live check of Blender and ComfyUI sharing the GPU through Nebula's scheduler, in a real Nebula window on a
// disposable profile with a private ComfyUI on port 8190 (never the user's own ComfyUI or profile):
//   1. work queued straight into ComfyUI (outside Nebula) makes a Blender GPU render refuse to start;
//   2. an idle ComfyUI that still holds the image model is freed before Blender renders on the GPU;
//   3. while Blender holds the GPU, starting ComfyUI is refused; the lease is released when the render ends.
// Needs ComfyUI Desktop with the Z-Image Turbo models, Blender 5.0 and the installed, signed Nebula Blender add-on.
// Usage: node gpu-overlap-check.mjs [--blender <blender.exe>]   (set NEBULA_PC_EXECUTABLE for the packaged app)
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { cp, mkdtemp, mkdir, writeFile, readdir, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { findComfy } from './comfy-launcher.mjs';
import { zImageTurboWorkflow } from './comfy.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const flag = process.argv.indexOf('--blender');
const blender = flag > 0 ? process.argv[flag + 1] : 'C:/Program Files/Blender Foundation/Blender 5.0/blender.exe';
const port = 8190, comfyUrl = 'http://127.0.0.1:' + port, prefix = 'nebula-overlap-check';
const out = checkDir('gpu-overlap'); await mkdir(out, { recursive: true });
const install = await findComfy({});
assert.ok(install?.outputDir, 'ComfyUI is installed');
await stat(blender);
const addons = join(process.env.APPDATA || '', 'Gemma Harness', 'addons');
await stat(join(addons, 'nebula-blender'));

const up = () => fetch(comfyUrl + '/system_stats', { signal: AbortSignal.timeout(2000) }).then(r => r.ok, () => false);
assert.equal(await up(), false, 'nothing may already listen on port ' + port);
const comfy = async (path, body) => {
  const response = await fetch(comfyUrl + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error(path + ' ' + response.status + ' ' + (await response.text()).slice(0, 300));
  return response.json();
};
const vram = async () => { const { devices: [device] } = await comfy('/system_stats'); return { free: device.vram_free, total: device.vram_total, name: device.name }; };
const queueOf = async () => { const q = await comfy('/queue'); return { running: q.queue_running.length, pending: q.queue_pending.length }; };
const until = async (check, label, ms, pollMs = 500) => { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) throw Error('Timed out: ' + label); await new Promise(r => setTimeout(r, pollMs)); } };
// Queue an image straight into ComfyUI, as another program would.
const queueImage = (steps, size, seed) => comfy('/prompt', { prompt: zImageTurboWorkflow({ prompt: 'a small green cactus in a terracotta pot', width: size, height: size, seed, steps, prefix }), client_id: prefix }).then(r => r.prompt_id);
const finished = id => until(async () => { const h = await comfy('/history/' + id); return h[id]?.status?.completed ? h[id] : null; }, 'ComfyUI prompt ' + id, 600000);

const profile = await mkdtemp(join(tmpdir(), 'nebula-gpu-overlap-'));
await cp(join(addons, 'nebula-blender'), join(profile, 'addons', 'nebula-blender'), { recursive: true });
await cp(join(addons, 'trusted-app-publishers.json'), join(profile, 'addons', 'trusted-app-publishers.json')).catch(() => {});
const server = createServer(async (req, res) => {
  for await (const _ of req) {}
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/api/version' ? { version: '0.40.21' } : req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b' }] } : req.url === '/api/ps' ? { models: [] } : {}));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port, state = migrateWorkspace();
state.settings = normalizeSettings({ setupDone: true, pcAssistantEnabled: false, cpuAdvisor: false, ollamaAutoStart: false, unslothAutoStart: false, preloadModel: false,
  comfyAutoStart: false, comfyIdleMinutes: 0, ollamaUrl: host, comfyUrl, swarmWorkers: 0 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const errors = [], checks = [], evidence = {}, pass = name => { checks.push(name); console.log('  ok  ' + name); };
const started = Date.now();
let app;
try {
  // Nebula's own window does not need the GPU; only Blender and ComfyUI use it here.
  app = await electron.launch({ ...(process.env.NEBULA_PC_EXECUTABLE ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: ['--disable-gpu'] } : { args: [resolve('desktop.mjs'), '--disable-gpu'] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), OLLAMA_HOST: host, GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49700' } });
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);
  await app.evaluate(({ dialog }, exe) => {
    globalThis.__blenderDialogs = 0;
    dialog.showOpenDialog = async () => { globalThis.__blenderDialogs++; return { canceled: false, filePaths: [exe] }; };
    dialog.showMessageBoxSync = () => 1;
  }, blender);
  const dialogs = () => app.evaluate(() => globalThis.__blenderDialogs);
  const scheduler = async () => (await page.evaluate(() => window.workspace.recentMetrics())).scheduler;

  // A private ComfyUI started by this Nebula, then the image model loaded into it.
  await page.evaluate(() => window.workspace.startComfy());
  assert.equal(await up(), true, 'Nebula started ComfyUI on port ' + port);
  evidence.empty = await vram();
  await finished(await queueImage(1, 256, 1));
  evidence.loaded = await vram();
  pass('Nebula starts a private ComfyUI on ' + port + ' and the image model loads (' + evidence.loaded.name + ')');

  // Blender Studio: the installed Blender and a background session. Renders use its startup scene
  // (New scene correctly refuses while that scene counts as unsaved; render jobs snapshot the scene instead).
  await page.locator('#toggle-apps').click();
  await page.locator('#app-grid .sdk-app-icon[data-app-id="nebula-blender"]').click();
  const studio = page.frameLocator('iframe[title="Blender Studio"]');
  const idle = () => studio.locator('#disconnect:not([disabled])').waitFor({ timeout: 180000 });
  // Studio ignores clicks while its first status request runs; wait until it has drawn the disconnected state.
  await studio.locator('#status', { hasText: 'Choose the installed Blender executable to connect.' }).waitFor({ timeout: 60000 });
  // A click that lands while Studio is still refreshing is dropped without a message. The stubbed file dialog
  // shows whether Nebula received it, so a dropped click is detected rather than waited out.
  evidence.connectClicks = 0;
  while (!(await dialogs()) && evidence.connectClicks < 3) {
    await studio.locator('#connect:not([disabled])').click();
    evidence.connectClicks++;
    await until(async () => (await dialogs()) > 0, 'Nebula receiving Choose Blender', 5000, 200).catch(() => {});
  }
  assert.equal(await dialogs(), 1, 'Choose Blender reached Nebula once');
  await studio.locator('#status', { hasText: 'Blender service connected' }).waitFor({ timeout: 180000 });
  await idle();
  await studio.locator('#mode').selectOption('background');
  await studio.locator('#start').click();
  await studio.locator('#details', { hasText: /background · ready/ }).waitFor({ timeout: 180000 });
  await idle();
  assert.match(await studio.locator('#status').innerText(), /Blender service connected/, 'the session started without an error');
  evidence.session = await studio.locator('#details').innerText();
  assert.match(evidence.session, /background · ready/);
  pass('Blender Studio connects to ' + blender + ', starts a background session (' + evidence.session + ')');

  // 1. ComfyUI is working on a job Nebula did not start: Blender must not take the GPU.
  const long = await queueImage(8, 768, 2);
  await until(async () => (await queueOf()).running > 0, 'ComfyUI running the queued image', 60000);
  await studio.locator('#render-gpu').click();
  // Studio re-enables its controls before it writes the error, so wait for the message itself.
  await studio.locator('#status', { hasText: /ComfyUI has active or queued work|GPU|Wait/ }).waitFor({ timeout: 60000 }).catch(() => {});
  evidence.refused = await studio.locator('#status').innerText();
  assert.match(evidence.refused, /ComfyUI has active or queued work/);
  assert.equal(await studio.locator('#job-status').isVisible(), false, 'no Blender job started');
  assert.ok((await queueOf()).running > 0 || (await comfy('/history/' + long))[long], 'ComfyUI kept its job');
  pass('while ComfyUI runs outside work, a Blender GPU render is refused: "' + evidence.refused.trim() + '"');
  await finished(long);
  await until(async () => { const q = await queueOf(); return !q.running && !q.pending; }, 'ComfyUI idle', 60000);

  // 2. ComfyUI is idle but still holds the model: Nebula frees it, then Blender renders on the GPU.
  evidence.idleBefore = await vram();
  evidence.schedulerBefore = await scheduler();
  await studio.locator('#render-gpu').click();
  // Catch the lease itself: a short HIP render can finish before Studio's "Rendering preview…" label is seen.
  evidence.schedulerDuring = await until(async () => { const s = await scheduler(); return s.gpu.active.length ? s : null; }, 'Blender taking the GPU lease', 60000, 100)
    .catch(async error => { throw Error(error.message + ' · Studio: ' + await studio.locator('#status').innerText()); });
  assert.deepEqual(evidence.schedulerDuring.gpu.active.map(l => l.ownerId), ['blender'], 'Blender holds the only GPU lease while rendering');
  // 3. While Blender holds the GPU, starting ComfyUI is refused.
  evidence.startDuring = await page.evaluate(() => window.workspace.startComfy().then(() => 'started', error => error.message));
  assert.match(evidence.startDuring, /Blender has reserved the GPU/);
  await studio.locator('#job-status', { hasText: /Preview rendered at revision|Render (failed|cancelled|interrupted)/ }).waitFor({ timeout: 600000 });
  evidence.render = await studio.locator('#job-status').innerText();
  assert.match(evidence.render, /Preview rendered at revision/);
  evidence.schedulerAfter = await until(async () => { const s = await scheduler(); return s.gpu.active.length === 0 ? s : null; }, 'GPU lease released after the render', 30000);
  // Case 1 already acquired (then released) the lease as 'blender' before the ComfyUI queue refused it, so no new hand-off is counted here.
  assert.equal(evidence.schedulerAfter.lastGpuOwner, 'blender');
  // Device-wide free VRAM after the render: a lower bound on what ComfyUI released, since anything Blender still
  // holds counts against it. (torch_vram_total does not track the model on this ROCm build.) ComfyUI must still be
  // running, so the memory came from Nebula's /free and not from a stop.
  assert.equal(await up(), true, 'ComfyUI was freed, not stopped');
  evidence.idleAfter = await vram();
  const freedGb = (evidence.idleAfter.free - evidence.idleBefore.free) / 2 ** 30;
  evidence.freedGb = Math.round(freedGb * 10) / 10;
  assert.ok(freedGb > 2, 'ComfyUI released its model memory for Blender (' + evidence.freedGb + ' GB)');
  pass('an idle ComfyUI releases ' + evidence.freedGb + ' GB it held for the model, and Blender completes its GPU render: "' + evidence.render + '"');
  pass('during the render, starting ComfyUI is refused: "' + evidence.startDuring + '"');
  await page.screenshot({ path: join(out, variant + '-rendered.png') });

  await studio.locator('#disconnect').click();
  await idle().catch(() => {});
  assert.deepEqual(errors, []);
  await app.close(); app = null;
  await until(async () => !(await up()), 'ComfyUI stops with the app', 30000);
  pass('closing Nebula stops its private ComfyUI');
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: true, variant, checks, evidence, errors }, null, 2));
  console.log(variant + ' GPU overlap checks passed (' + checks.length + ')');
} catch (e) {
  // The window may already be gone; never let the screenshot hide the original error.
  if (app) await app.firstWindow({ timeout: 2000 }).then(page => page.screenshot({ path: join(out, variant + '-failure.png') })).catch(() => {});
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: false, variant, checks, evidence, error: String(e.stack || e).slice(0, 3000), errors }, null, 2));
  throw e;
} finally {
  if (app) { await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {}); await app.close().catch(() => {}); }
  await new Promise(r => server.close(r));
  // Remove only the images this check made in ComfyUI's output folder.
  for (const name of await readdir(install.outputDir).catch(() => [])) {
    if (!name.startsWith(prefix)) continue;
    const path = join(install.outputDir, name);
    if ((await stat(path)).mtimeMs >= started - 1000) await rm(path, { force: true });
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}

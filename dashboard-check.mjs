// Electron check of the Dashboard (title-bar speedometer): live readings, loaded models with Unload, model
// performance, the model library and model settings moved from Settings, and the old Settings entry points.
// Uses a fake Ollama and a temporary profile, so no real model is loaded.
// Usage: node dashboard-check.mjs   (set NEBULA_PC_EXECUTABLE for the packaged app)
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { MetricsStore } from './run-metrics.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('dashboard'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-dashboard-'));
const loaded = new Map([['gemma4:12b', { name: 'gemma4:12b', model: 'gemma4:12b', size: 8 * 2 ** 30, size_vram: 6 * 2 ** 30, context_length: 65536,
  digest: 'sha-dashboard', expires_at: new Date(Date.now() + 4 * 60000).toISOString() }]]);
const unloads = [];
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/generate') {
    const request = JSON.parse(body || '{}');
    if (request.keep_alive === 0) { unloads.push(request.model); loaded.delete(request.model); }
    return res.end(JSON.stringify({ done: true }));
  }
  res.end(JSON.stringify(
    req.url === '/api/version' ? { version: '0.40.21' } :
    req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b', size: 8e9, details: { family: 'gemma4', parameter_size: '12B', quantization_level: 'Q4_K_M' } }, { name: 'gemma4:e4b', size: 4e9 }] } :
    req.url === '/api/ps' ? { models: [...loaded.values()] } : {}
  ));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.settings = normalizeSettings({
  setupDone: true, pcAssistantEnabled: false, cpuAdvisor: false, ollamaAutoStart: false, comfyAutoStart: false, preloadOnStart: false,
  unslothAutoStart: false, ollamaUrl: host, comfyUrl: 'http://127.0.0.1:19', swarmWorkers: 0, numCtx: 65536, model: 'gemma4:12b', fastModel: 'gemma4:e4b'
});
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
const metrics = new MetricsStore(join(profile, 'metrics'));
const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
for (const [index, speed] of [38.2, 41.5, 40.1, 43.8, 42.6].entries())
  await metrics.append({ schema: 2, runId: 'dash-' + index, at: at(50 - index * 10), backend: 'ollama', profile: 'smart', model: 'gemma4:12b', category: 'chat',
    outcome: index === 1 ? 'partial' : 'verified', turns: 2, tokPerSec: speed, promptEvalDurationMs: 1800, wallTimeMs: 9000 + index * 1000, toolCalls: 1 });
await metrics.append({ schema: 2, runId: 'dash-fast', at: at(5), backend: 'ollama', profile: 'fast', model: 'gemma4:e4b', category: 'chat', outcome: 'verified', turns: 1, tokPerSec: 96.4, promptEvalDurationMs: 300, wallTimeMs: 2100 });

const launch = () => electron.launch({
  ...(process.env.NEBULA_PC_EXECUTABLE
    ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: ['--disable-gpu'] }
    : { args: [resolve('desktop.mjs'), '--disable-gpu'] }),
  env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), OLLAMA_HOST: host,
    GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49761', OFFICE_PORT: '19', GEMMA_HARNESS_OFFICE_DIR: join(profile, 'no-office'), AGENT_OFFICE_HOME: join(profile, 'office') }
});

const errors = [], checks = [];
let app;
try {
  app = await launch();
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  await page.locator('#prompt').waitFor({ timeout: 30000 });

  // The title-bar button opens the Dashboard in the side panel.
  const button = page.locator('#toggle-dashboard');
  assert.equal(await button.getAttribute('aria-label'), 'Dashboard');
  await button.click();
  await page.locator('#dashboard').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#work-title').textContent(), 'Dashboard');
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
  checks.push('opens');

  // Live readings, the loaded model with its GPU/CPU split, and per-model performance.
  await page.locator('#dash-live').filter({ hasText: 'Live' }).waitFor({ timeout: 15000 });
  // Only the fake server's row: real Nebula servers on this PC may list models too, and must not be touched.
  const row = page.locator(`#dash-loaded .dash-model[data-host="${host}"]`, { hasText: 'gemma4:12b' });
  await row.waitFor();
  assert.match(await row.innerText(), /Active/);
  assert.match(await row.innerText(), /Smart/);
  assert.match(await row.innerText(), /75% GPU · 25% CPU/);
  assert.match(await row.innerText(), /64K context/);
  assert.match(await page.locator('[data-tile=ram] .dash-value').innerText(), /\/ \d/);
  assert.match(await page.locator('[data-tile=cpu] .dash-sub').innerText(), /threads/);
  const performance = page.locator('#dash-performance-rows tr');
  await performance.first().waitFor();
  assert.equal(await performance.count(), 2);
  assert.match(await performance.first().innerText(), /gemma4:e4b[\s\S]*96\.4 tok\/s/);
  assert.match(await performance.nth(1).innerText(), /gemma4:12b\s+5\s+41\.2 tok\/s[\s\S]*900 ms[\s\S]*80% of 5/);
  assert.match(await page.locator('[data-tile=inference] .dash-value').innerText(), /96\.4/);
  checks.push('overview');
  // Wait for the live graphics reading when this PC has the counters (Windows), then capture the overview.
  await page.waitForFunction(() => !/starting graphics/.test(document.getElementById('dash-live').textContent), null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(out, variant + '-overview.png') });
  await page.locator('#expand-panel').click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, variant + '-overview-expanded.png') });
  await page.locator('[data-tile=gpuMemory] .dash-spark').hover().catch(() => {});

  // Unload frees the model; the Load button then offers the active model.
  await row.getByRole('button', { name: 'Unload gemma4:12b from Ollama' }).click();
  await row.waitFor({ state: 'detached', timeout: 10000 });
  assert.deepEqual(unloads, ['gemma4:12b']);
  assert.equal(await page.locator('#dash-load').innerText(), 'Load gemma4:12b');
  checks.push('unload');

  // The model library and model settings now live here.
  await page.getByRole('tab', { name: 'Models', exact: true }).click();
  await page.locator('#setup-model-rows tr').first().waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#setup-models-apply').isVisible(), true);
  assert.equal(await page.locator('#manager-pull-name').isVisible(), true);
  await page.screenshot({ path: join(out, variant + '-models.png') });
  // In a narrow window the side pane is small; the role choices must stay in view without sideways scrolling.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(930, 900));
  const wasExpanded = await page.locator('main').evaluate(main => main.classList.contains('panel-expanded'));
  if (wasExpanded) await page.locator('#expand-panel').click();
  await page.waitForTimeout(400);
  const pane = await page.locator('#dash-scroll').boundingBox(), fast = await page.locator('#dash-models .setup-table').first().locator('th').last().boundingBox();
  assert.ok(fast.x + fast.width <= pane.x + pane.width, 'Fast column fits the narrow Dashboard');
  await page.screenshot({ path: join(out, variant + '-models-narrow.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  if (wasExpanded) await page.locator('#expand-panel').click();
  await page.getByRole('tab', { name: 'Model settings' }).click();
  assert.equal(await page.locator('#setting-context').isVisible(), true);
  assert.equal(await page.locator('#save-settings').isVisible(), true);
  const quality = page.locator('label[for="setting-quality"]');
  await quality.scrollIntoViewIfNeeded();
  await quality.hover();
  await page.locator('#dashboard-help-popup').waitFor({ state: 'visible' });
  assert.match(await page.locator('#dashboard-help-popup').innerText(), /Quality mode gives/);
  await page.screenshot({ path: join(out, variant + '-model-settings.png') });
  await page.locator('#setting-swarm').fill('3');
  await page.locator('#save-settings').click();
  await page.locator('#settings-status').filter({ hasText: 'Applied' }).waitFor();
  assert.equal(await page.evaluate(async () => (await window.workspace.load()).settings.swarmWorkers), 3);
  checks.push('model-views');

  // Settings keeps a Models link to the Dashboard; the status strip opens the overview.
  await page.locator('#expand-panel').click();
  await page.locator('#open-settings').click();
  assert.equal(await page.locator('[data-settings-pane="model"]').count(), 0);
  await page.locator('[data-open-dashboard="models"]').click();
  assert.equal(await page.locator('#settings-dialog').evaluate(dialog => dialog.open), false);
  assert.equal(await page.locator('#dash-tab-models').getAttribute('aria-selected'), 'true');
  await page.locator('#rt-model').click();
  assert.equal(await page.locator('#dash-tab-overview').getAttribute('aria-selected'), 'true', 'the status strip opens the overview');
  await button.click();
  assert.equal(await page.locator('#dashboard').isVisible(), false);
  await page.locator('#rt-model').click();
  assert.equal(await page.locator('#dashboard').isVisible(), true);
  checks.push('entry-points');

  // A light theme: the Dashboard takes its surfaces, lines and accent from the theme.
  await page.locator('#open-settings').click();
  await page.locator('[data-settings-tab="appearance"]').click();
  await page.locator('[data-template-id="porcelain-daylight"]').click();
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-light-theme')), true);
  await page.locator('#expand-panel').click();
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(out, variant + '-light.png') });
  await page.locator('#expand-panel').click();

  // Advanced layout docks the Dashboard like any other app.
  await page.evaluate(() => localStorage.setItem('nebula.advancedLayout', JSON.stringify({ enabled: true })));
  await page.reload();
  await page.locator('#prompt').waitFor({ timeout: 30000 });
  await page.locator('#toggle-dashboard').click();
  await page.locator('#dashboard').waitFor({ state: 'visible' });
  await page.locator('.dock-group [data-dock-tab="dashboard"]').waitFor();
  await page.locator('#dash-live').filter({ hasText: 'Live' }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(900); // meters ease in over .6 s
  await page.screenshot({ path: join(out, variant + '-advanced.png') });
  await page.locator('#dash-performance-rows').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, variant + '-advanced-lower.png') });
  checks.push('advanced-layout');

  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: true, variant, checks, errors }, null, 2));
  console.log('  ok  ' + variant + ' dashboard checks passed (' + checks.join(', ') + ') · evidence ' + out);
} finally {
  if (app) { await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {}); await app.close().catch(() => {}); }
  await new Promise(r => server.close(r));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}

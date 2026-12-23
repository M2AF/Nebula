// CPU-only Electron check exercising empty and mixed telemetry history in both Standard and Advanced layouts.
// Usage: node telemetry-layout-check.mjs   (set NEBULA_PC_EXECUTABLE for the packaged app)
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
const out = checkDir('telemetry-layout'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-telemetry-layout-')), project = join(profile, 'project');
await mkdir(project, { recursive: true });

const server = createServer(async (req, res) => {
  for await (const _ of req) {}
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(
    req.url === '/api/version' ? { version: '0.40.21' } :
    req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b' }] } :
    req.url === '/api/ps' ? { models: [] } : {}
  ));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.chats[0].folder = project;
state.settings = normalizeSettings({
  setupDone: true, pcAssistantEnabled: false, cpuAdvisor: false, ollamaAutoStart: false, comfyAutoStart: false,
  unslothAutoStart: false, preloadModel: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0, numCtx: 8192
});
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const launch = () => electron.launch({
  ...(process.env.NEBULA_PC_EXECUTABLE
    ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: ['--disable-gpu'] }
    : { args: [resolve('desktop.mjs'), '--disable-gpu'] }),
  env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), OLLAMA_HOST: host, GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49703' }
});

async function openPerformance(page, { advanced = false } = {}) {
  await page.evaluate(enabled => {
    localStorage.setItem('nebula.advancedLayout', JSON.stringify({ enabled, version: 1 }));
  }, advanced);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.workspace);
  const dock = page.locator('#toggle-dock');
  if (await dock.isVisible()) await dock.click();
  await page.locator('[data-tab="activity"]').first().click();
  const perfSummary = page.locator('#agent-performance summary, #intelligence summary').first();
  if (await perfSummary.isVisible()) await perfSummary.click().catch(() => {});
  await page.locator('#agent-overview').waitFor({ state: 'attached', timeout: 15000 });
  return page.evaluate(() => ({
    overview: document.getElementById('agent-overview')?.textContent?.trim() || '',
    dashboard: document.getElementById('agent-performance')?.textContent?.trim() || document.getElementById('activity-panel')?.textContent?.trim() || ''
  }));
}

const errors = [], checks = [];
let app;
try {
  // 1 & 2. Empty history in Standard and Advanced layouts
  app = await launch();
  let page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);

  const emptyStd = await openPerformance(page, { advanced: false });
  assert.ok(emptyStd.overview.length > 0, 'standard layout renders empty telemetry overview');
  checks.push('empty-standard');

  const emptyAdv = await openPerformance(page, { advanced: true });
  assert.ok(emptyAdv.overview.length > 0, 'advanced layout renders empty telemetry overview');
  checks.push('empty-advanced');

  await app.close(); app = null;

  // Seed mixed telemetry history (verified, partial, blocked, failed, interrupted, Ollama estimate, Unsloth exact, missing timing)
  const metricsStore = new MetricsStore(join(profile, 'metrics'));
  const now = new Date().toISOString();
  const records = [
    { schema: 2, runId: 'mix-1', at: now, backend: 'ollama', profile: 'smart', model: 'gemma4:12b', category: 'coding', status: 'completed', outcome: 'verified', toolCalls: 2, errors: 0, elapsedMs: 1400, firstActionMs: 420, initialLoads: 1, estimatedLoads: 1, loadMs: 2200, peerCalls: 0, peerMs: 0, peerErrors: 0, peakTools: 10, peakSchemaBytes: 4200, peakPromptTokens: 1850 },
    { schema: 2, runId: 'mix-2', at: now, backend: 'ollama', profile: 'fast', model: 'gemma4:e4b-it-q4_K_M', category: 'files', status: 'completed', outcome: 'partial', reason: 'verification', toolCalls: 1, errors: 1, elapsedMs: 900, firstActionMs: 310, initialLoads: 0, estimatedLoads: 0, loadMs: null, peerCalls: 1, peerMs: 180, peerErrors: 0, peakTools: 8, peakSchemaBytes: 3400, peakPromptTokens: 1420 },
    { schema: 2, runId: 'mix-3', at: now, backend: 'unsloth', profile: 'smart', model: 'gemma4:12b', category: 'editor', status: 'completed', outcome: 'blocked', reason: 'denied', toolCalls: 1, errors: 0, elapsedMs: 650, firstActionMs: null, initialLoads: 1, estimatedLoads: 0, loadMs: 1500, peerCalls: 0, peerMs: 0, peerErrors: 0, peakTools: 10, peakSchemaBytes: 4100, peakPromptTokens: 1600 },
    { schema: 2, runId: 'mix-4', at: now, backend: 'ollama', profile: 'smart', model: 'gemma4:12b', category: 'chat', status: 'failed', outcome: 'failed', reason: 'runtime', toolCalls: 0, errors: 1, elapsedMs: null, firstActionMs: null, initialLoads: 0, estimatedLoads: 0, loadMs: null, peerCalls: 0, peerMs: 0, peerErrors: 0, peakTools: 7, peakSchemaBytes: 3000, peakPromptTokens: 900 },
    { schema: 2, runId: 'mix-5', at: now, backend: 'ollama', profile: 'smart', model: 'gemma4:12b', category: 'coding', status: 'interrupted', outcome: 'interrupted', reason: 'restart', toolCalls: 1, errors: 0, elapsedMs: 500, firstActionMs: 250, initialLoads: 0, estimatedLoads: 0, loadMs: null, peerCalls: 0, peerMs: 0, peerErrors: 0, peakTools: 10, peakSchemaBytes: 4200, peakPromptTokens: 1500 }
  ];
  for (const row of records) await metricsStore.append(row);

  // 3 & 4. Mixed history in Standard and Advanced layouts
  app = await launch();
  page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);

  const mixedStd = await openPerformance(page, { advanced: false });
  assert.match(mixedStd.overview, /5 recent runs/i, 'standard layout shows 5 seeded runs: ' + mixedStd.overview);
  assert.match(mixedStd.overview, /1\/4 actions verified/i, 'standard layout computes action denominator (verified/partial/blocked/failed, excluding interrupted): ' + mixedStd.overview);
  checks.push('mixed-standard');

  const mixedAdv = await openPerformance(page, { advanced: true });
  assert.match(mixedAdv.overview, /5 recent runs/i, 'advanced layout shows 5 seeded runs: ' + mixedAdv.overview);
  assert.match(mixedAdv.overview, /1\/4 actions verified/i, 'advanced layout computes action denominator: ' + mixedAdv.overview);
  checks.push('mixed-advanced');

  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: true, variant, checks, emptyStd, emptyAdv, mixedStd, mixedAdv, errors }, null, 2));
  console.log('  ok  ' + variant + ' telemetry layout checks passed (' + checks.length + ': ' + checks.join(', ') + ')');
} finally {
  if (app) { await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {}); await app.close().catch(() => {}); }
  await new Promise(r => server.close(r));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}

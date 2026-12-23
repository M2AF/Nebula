import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const out = checkDir('kokoro-tts');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-tts-ui-'));
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/api/version' ? { version: '0.40.21' } : req.url === '/api/tags' ? { models: [] } : req.url === '/api/ps' ? { models: [] } : { done: true }));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.settings = normalizeSettings({ pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const variant = process.env.NEBULA_UI_EXECUTABLE ? 'packaged' : 'source';
const launch = () => electron.launch({
  ...(process.env.NEBULA_UI_EXECUTABLE ? { executablePath: process.env.NEBULA_UI_EXECUTABLE, args: [] } : { args: [resolve('desktop.mjs')] }),
  env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'generated'), OLLAMA_HOST: host }
});

let app = await launch();
const errors = [];
try {
  let page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.workspace);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.locator('#open-settings').click();
  await page.locator('[data-settings-tab="media"]').click();
  await page.locator('#setting-tts-engine').waitFor({ state: 'visible' });

  // Switch to Kokoro-82M engine and verify all 28 voices appear grouped
  await page.locator('#setting-tts-engine').selectOption('kokoro');
  const voiceCount = await page.locator('#setting-tts-voice option').count();
  assert.equal(voiceCount, 28, 'All 28 Kokoro voices listed');
  await page.locator('#setting-tts-voice').selectOption('bf_emma');
  await page.locator('#setting-tts-speed').fill('1.15');
  await page.locator('#setting-tts-speed').dispatchEvent('input');
  assert.equal(await page.locator('#tts-speed-label').textContent(), '1.15×');
  await page.locator('#setting-tts-quality').selectOption('fp32');
  assert.equal(await page.locator('#tts-download').isVisible(), true, 'Download Kokoro button visible when not installed');
  await page.locator('#tts-kokoro-box').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, variant + '-settings-voice.png') });

  // Save settings and verify persistence across restart
  await page.locator('#save-media').click();
  await page.waitForFunction(() => document.querySelector('#media-status')?.textContent === 'Applied');
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.workspace);
  await page.locator('#open-settings').click();
  await page.locator('[data-settings-tab="media"]').click();
  assert.equal(await page.locator('#setting-tts-engine').inputValue(), 'kokoro');
  assert.equal(await page.locator('#setting-tts-voice').inputValue(), 'bf_emma');
  assert.equal(await page.locator('#tts-speed-label').textContent(), '1.15×');
  assert.equal(await page.locator('#setting-tts-quality').inputValue(), 'fp32');

  assert.deepEqual(errors, []);
  console.log(variant + ' Kokoro TTS UI check passed');
} finally {
  await app?.close().catch(() => {});
  server.close();
}

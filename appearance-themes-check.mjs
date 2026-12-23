import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const outDir = checkDir('appearance-themes');
await mkdir(outDir, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-appearance-check-'));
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
  page.setDefaultTimeout(10000);
  page.on('pageerror', err => errors.push(err.message));
  await page.waitForFunction(() => !!window.workspace);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.locator('#open-settings').click();
  await page.locator('[data-settings-tab="appearance"]').click();
  await page.locator('#theme-templates .theme-card').first().waitFor({ state: 'visible' });

  // 1. Old style & palette dropdowns are completely removed
  assert.equal(await page.locator('#theme-style').count(), 0);
  assert.equal(await page.locator('#theme-preset').count(), 0);

  // 2. Default theme is Nebula Midnight with exact user colors (#000005, #000614, #3678fd)
  assert.equal(await page.locator('#theme-templates .theme-card').count(), 7);
  assert.equal(await page.locator('#theme-slots .theme-slot').count(), 10);
  assert.equal(await page.textContent('#theme-active-badge'), 'Nebula Midnight');
  assert.equal(await page.inputValue('#theme-background'), '#000005');
  assert.equal(await page.inputValue('#theme-surface'), '#000614');
  assert.equal(await page.inputValue('#theme-accent'), '#3678fd');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--chosen-background').trim()), '#000005');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--chosen-surface').trim()), '#000614');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--chosen-accent').trim()), '#3678fd');

  // 3. Switch templates (light & dark)
  await page.locator('[data-template-id="porcelain-daylight"]').click();
  await page.waitForTimeout(100);
  assert.equal(await page.textContent('#theme-active-badge'), 'Porcelain Daylight');
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-light-theme')), true);

  await page.locator('[data-template-id="cosmic-violet"]').click();
  await page.waitForTimeout(100);
  assert.equal(await page.textContent('#theme-active-badge'), 'Cosmic Violet');
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-light-theme')), false);
  assert.equal(await page.inputValue('#theme-accent'), '#a855f7');

  // 4. Customize colors and save into Slot 1 ("Ocean Neon") and Slot 4 ("Sunset Gold")
  await page.locator('#theme-background').fill('#04121e');
  await page.locator('#theme-surface').fill('#0a2236');
  await page.locator('#theme-accent').fill('#00d4ff');
  await page.locator('#theme-slot-name').fill('Ocean Neon');
  await page.locator('#theme-slot-select').selectOption('0');
  await page.locator('#theme-slot-save').click();
  await page.waitForTimeout(150);

  assert.equal(await page.textContent('#theme-slots-count'), '1 / 10 saved');
  assert.equal(await page.textContent('#theme-active-badge'), 'Slot 1: Ocean Neon');

  // Click empty Slot 4 to target it
  await page.locator('[data-slot-index="3"] .theme-slot-apply').click();
  assert.equal(await page.inputValue('#theme-slot-select'), '3');
  await page.locator('#theme-background').fill('#140c06');
  await page.locator('#theme-surface').fill('#24160b');
  await page.locator('#theme-accent').fill('#ff9d2e');
  await page.locator('#theme-slot-name').fill('Sunset Gold');
  await page.locator('#theme-slot-save').click();
  await page.waitForTimeout(150);
  assert.equal(await page.textContent('#theme-slots-count'), '2 / 10 saved');
  assert.equal(await page.textContent('#theme-active-badge'), 'Slot 4: Sunset Gold');

  // Reset to default preserves custom theme slots
  await page.locator('#theme-reset').click();
  await page.waitForTimeout(150);
  assert.equal(await page.textContent('#theme-active-badge'), 'Nebula Midnight');
  assert.equal(await page.textContent('#theme-slots-count'), '2 / 10 saved');

  // Capture screenshot of Appearance tab (top + scrolled slots)
  await page.locator('.settings-content').evaluate(el => { el.scrollTop = 0; });
  await page.screenshot({ path: join(outDir, variant + '-appearance-top.png') });
  await page.locator('#theme-slots').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, variant + '-appearance-slots.png') });

  // Re-apply Slot 1 and verify persistence across restart
  await page.locator('[data-slot-index="0"] .theme-slot-apply').click();
  await page.waitForTimeout(200);
  await app.close();

  app = await launch();
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  page.on('pageerror', err => errors.push(err.message));
  await page.waitForFunction(() => !!window.workspace);
  await page.locator('#open-settings').click();
  await page.locator('[data-settings-tab="appearance"]').click();
  await page.locator('#theme-slots .theme-slot').first().waitFor({ state: 'visible' });

  assert.equal(await page.textContent('#theme-active-badge'), 'Slot 1: Ocean Neon');
  assert.equal(await page.textContent('#theme-slots-count'), '2 / 10 saved');
  assert.equal(await page.inputValue('#theme-accent'), '#00d4ff');

  // Delete Slot 4 via × button
  await page.locator('[data-slot-index="3"] .theme-slot-delete').click();
  await page.waitForTimeout(150);
  assert.equal(await page.textContent('#theme-slots-count'), '1 / 10 saved');

  assert.deepEqual(errors, [], 'Unexpected renderer errors: ' + errors.join('; '));
  console.log(variant + ' appearance themes UI check passed');
} finally {
  await app?.close().catch(() => {});
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }).catch(() => {});
}

// End-to-end Electron UI check for:
// 1. Details -> Memory sharing saved width with Details -> Context
// 2. Multi-tab browser (new tab, switch tab, close tab)
// 3. Browser text highlighting, visual annotator toolbar, and Ask AI capture attachment
// 4. Real Chrome MV3 extension loading in Electron session + Settings -> Browser & extensions UI
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('browser-pro');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-browser-pro-ui-'));

// Local fixture web server + mock Ollama
const server = createServer(async (req, res) => {
  for await (const _ of req) {}
  if (req.url === '/page-a') {
    res.setHeader('content-type', 'text/html;charset=utf-8');
    res.end('<!doctype html><html><head><title>Nebula Story Alpha</title></head><body style="font-family:sans-serif;padding:32px;background:#0f172a;color:#f8fafc"><h1>Chapter Alpha</h1><p id="lead">The silver compass pointed north toward the frozen harbor.</p><button id="cta">Inspect Harbor</button></body></html>');
    return;
  }
  if (req.url === '/page-b') {
    res.setHeader('content-type', 'text/html;charset=utf-8');
    res.end('<!doctype html><html><head><title>Nebula Reference Beta</title></head><body style="font-family:sans-serif;padding:32px;background:#1e1b4b;color:#f8fafc"><h1>Reference Beta</h1><p>Second open browser tab content for parallel reading.</p></body></html>');
    return;
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(
    req.url === '/api/version' ? { version: '0.40.21' }
      : req.url === '/api/tags' ? { models: [] }
      : req.url === '/api/ps' ? { models: [] }
      : { done: true }
  ));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;

// Minimal real MV3 Chrome extension fixture
const extDir = join(profile, 'test-mv3-ext');
await mkdir(extDir, { recursive: true });
await writeFile(join(extDir, 'manifest.json'), JSON.stringify({
  manifest_version: 3,
  name: 'Nebula Test Extension',
  version: '1.0.0',
  description: 'Verifies live MV3 extension loading in Nebula browser.',
  action: { default_popup: 'popup.html' }
}));
await writeFile(join(extDir, 'popup.html'), '<!doctype html><html><body><h3>Nebula Ext Popup</h3></body></html>');

const state = migrateWorkspace();
state.settings = normalizeSettings({ pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0 });
state.panelPreferences = { version: 1, widths: { details: 420 }, terminals: {} };
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const launch = () => electron.launch({
  ...(process.env.NEBULA_PC_EXECUTABLE
    ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: [] }
    : { args: [resolve('desktop.mjs')] }),
  env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'generated'), OLLAMA_HOST: host }
});

const errors = [];
let app;
try {
  app = await launch();
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.workspace && document.getElementById('chat-list')?.children.length > 0, null, { timeout: 30000 });
  await page.setViewportSize({ width: 1440, height: 900 });

  // 1. Details -> Memory matches Details -> Context width
  await page.locator('#toggle-dock').click();
  await page.waitForTimeout(150);
  const ctxWidth = await page.locator('#work-panel').evaluate(el => Math.round(el.getBoundingClientRect().width));
  await page.locator('#inspector-tabs button[data-tab="memory"]').click();
  await page.waitForTimeout(150);
  const memWidth = await page.locator('#work-panel').evaluate(el => Math.round(el.getBoundingClientRect().width));
  assert.ok(Math.abs(ctxWidth - memWidth) <= 2, `Details Memory width (${memWidth}) should match Context width (${ctxWidth})`);

  // 2. Open Browser, navigate Tab 1 to /page-a, open Tab 2 to /page-b, switch back to Tab 1
  await page.locator('#toggle-browser').click();
  await page.locator('#url').fill(host + '/page-a');
  await page.locator('#open').click();
  await page.waitForFunction(() => document.querySelector('#browser-tabs .browser-tab.is-active .browser-tab-btn')?.textContent?.includes('Alpha'), null, { timeout: 15000 });

  await page.locator('#browser-new-tab').click();
  await page.waitForFunction(() => document.querySelectorAll('#browser-tabs .browser-tab').length === 2, null, { timeout: 5000 });
  await page.locator('#url').fill(host + '/page-b');
  await page.locator('#open').click();
  await page.waitForFunction(() => document.querySelector('#browser-tabs .browser-tab.is-active .browser-tab-btn')?.textContent?.includes('Beta'), null, { timeout: 15000 });

  // Switch back to Tab 1 without reloading
  await page.locator('#browser-tabs .browser-tab').first().locator('.browser-tab-btn').click();
  await page.waitForFunction(() => document.getElementById('url').value.endsWith('/page-a'), null, { timeout: 5000 });

  // 3. Highlight text on Tab 1 + Annotate mode + Ask AI capture
  // Select text inside the active WebContentsView via Electron main API (simulates user drag-selecting)
  await app.evaluate(async ({ webContents }) => {
    const target = webContents.getAllWebContents().find(w => w.getURL().endsWith('/page-a'));
    if (!target) throw new Error('Could not find /page-a webContents');
    await target.executeJavaScript(`(() => {
      const p = document.getElementById('lead');
      const r = document.createRange();
      r.selectNodeContents(p);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    })()`);
  });
  await page.locator('#browser-highlight-btn').click();
  await page.waitForFunction(() => document.querySelector('#browser-tabs .browser-tab.is-active .browser-tab-badge')?.textContent === '1', null, { timeout: 10000 });
  const ann = await page.evaluate(() => window.workspace.browserAnnotations());
  assert.equal(ann.count, 1);
  assert.match(ann.items[0].text, /silver compass/i);

  // Open Annotate toolbar, take screenshot, and click Ask AI to attach screenshot + highlights to chat
  await page.locator('#browser-annotate-btn').click();
  await page.locator('#browser-annot-bar').waitFor({ state: 'visible' });
  await page.screenshot({ path: join(out, variant + '-browser-annot.png') });
  await page.locator('#browser-annot-ask').click();
  await page.waitForFunction(() => document.getElementById('prompt')?.value?.includes('silver compass'), null, { timeout: 10000 });
  await page.waitForFunction(() => !document.getElementById('attachments').hidden, null, { timeout: 10000 });

  // Close Tab 2 cleanly
  await page.locator('#browser-tabs .browser-tab').nth(1).locator('.browser-tab-close').click();
  await page.waitForFunction(() => document.querySelectorAll('#browser-tabs .browser-tab').length === 1, null, { timeout: 5000 });

  // 4. Load real Chrome MV3 extension into Electron session and verify UI
  const exts = await page.evaluate(dir => window.workspace.browserExtImportDir(dir, 'test'), extDir);
  assert.equal(exts.length, 1);
  assert.equal(exts[0].loaded, true, 'Real MV3 Chrome extension loaded into persist:gemma-browser');
  assert.ok(exts[0].runtimeId.length > 5, 'Extension received a real Chromium runtimeId');
  await page.locator('#browser-ext-bar .browser-ext-btn').first().waitFor({ state: 'visible', timeout: 5000 });

  await page.locator('#browser-ext-manage').click();
  await page.locator('#browser-ext-list .browser-ext-row').first().waitFor({ state: 'visible', timeout: 5000 });
  await page.screenshot({ path: join(out, variant + '-extensions.png') });

  assert.deepEqual(errors, [], 'Zero page errors');
  console.log(`${variant} Browser Pro (tabs + highlights + annotations + Chrome extensions + Memory width) check passed`);
} finally {
  if (app) await app.close().catch(() => {});
  await new Promise(r => server.close(r));
}

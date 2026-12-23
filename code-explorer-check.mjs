import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const out = checkDir('code-explorer');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-code-ui-'));
const project = join(profile, 'demo-project');
await mkdir(join(project, 'src'), { recursive: true });
await writeFile(join(project, 'src', 'index.mjs'), [
  '// Entry point for demo project',
  'import { formatGreeting } from "./utils.mjs";',
  '',
  'export async function startApp(name = "Nebula") {',
  '  const count = 42;',
  '  return `${formatGreeting(name)} #${count}`;',
  '}'
].join('\n'), 'utf8');
await writeFile(join(project, 'src', 'utils.mjs'), [
  'export function formatGreeting(who) {',
  '  return "Hello, " + who;',
  '}'
].join('\n'), 'utf8');
await writeFile(join(project, 'package.json'), '{\n  "name": "demo-project",\n  "version": "1.0.0"\n}\n', 'utf8');

const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/api/version' ? { version: '0.40.21' } : req.url === '/api/tags' ? { models: [] } : req.url === '/api/ps' ? { models: [] } : { done: true }));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.chats[0].folder = project;
state.settings = normalizeSettings({ pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const variant = process.env.NEBULA_UI_EXECUTABLE ? 'packaged' : 'source';
const app = await electron.launch({
  ...(process.env.NEBULA_UI_EXECUTABLE ? { executablePath: process.env.NEBULA_UI_EXECUTABLE, args: [] } : { args: [resolve('desktop.mjs')] }),
  env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'generated'), OLLAMA_HOST: host }
});
const errors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.workspace);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Open Code Explorer directly from top bar (like Browser & Terminal)
  await page.locator('#toggle-code').click();
  await page.locator('#code').waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await page.locator('#work-title').innerText(), 'Code');
  assert.equal(await page.locator('#minimize-dock').isVisible(), true);
  assert.equal(await page.locator('#expand-panel').isVisible(), true);
  assert.equal(await page.locator('#close-dock').isVisible(), true);

  // Expand src folder and open two files as tabs
  await page.locator('#code .code-tree [data-path="src"]').click();
  await page.locator('#code .code-tree [data-path="src/index.mjs"]').click();
  await page.locator('#code .code-hl-layer').waitFor();

  // Verify always-editable full-color editor: both syntax layer and live textarea are mounted, no Edit toggle
  assert.equal(await page.locator('#code .code-toolbar').getByRole('button', { name: 'Edit', exact: true }).count(), 0, 'No separate Edit mode toggle');
  assert.equal(await page.locator('#code .code-input-layer').isVisible(), true, 'Editor textarea is always ready');

  // Verify pixel-identical metrics between highlight layer and live textarea (zero cursor drift)
  const metrics = await page.locator('#code .code-surface').evaluate(surface => {
    const hl = surface.querySelector('.code-hl-layer');
    const ta = surface.querySelector('.code-input-layer');
    const a = getComputedStyle(hl), b = getComputedStyle(ta);
    const ra = hl.getBoundingClientRect(), rb = ta.getBoundingClientRect();
    return {
      sameFont: a.fontFamily === b.fontFamily && a.fontSize === b.fontSize && a.lineHeight === b.lineHeight,
      samePad: a.paddingTop === b.paddingTop && a.paddingLeft === b.paddingLeft,
      lineHeight: a.lineHeight,
      widthDiff: Math.abs(ra.width - rb.width),
      heightDiff: Math.abs(ra.height - rb.height),
      transparentInput: b.color === 'rgba(0, 0, 0, 0)'
    };
  });
  assert.equal(metrics.sameFont, true, 'Font metrics must match: ' + JSON.stringify(metrics));
  assert.equal(metrics.samePad, true, 'Padding must match: ' + JSON.stringify(metrics));
  assert.equal(metrics.lineHeight, '20px');
  assert.ok(metrics.widthDiff <= 1 && metrics.heightDiff <= 1, 'Layers must align: ' + JSON.stringify(metrics));
  assert.equal(metrics.transparentInput, true, 'Input text stays transparent over colored tokens');

  // Verify VS Code–style syntax tokens exist (keywords, control, functions, strings, numbers, comments)
  const tokenStats = await page.locator('#code .code-hl-layer').evaluate(el => ({
    comments: el.querySelectorAll('.tok-comment').length,
    controls: el.querySelectorAll('.tok-control').length,
    keywords: el.querySelectorAll('.tok-keyword').length,
    fns: el.querySelectorAll('.tok-fn').length,
    strings: el.querySelectorAll('.tok-string').length,
    numbers: el.querySelectorAll('.tok-number').length,
    lines: document.querySelectorAll('#code .code-gutter-num').length
  }));
  assert.ok(tokenStats.comments >= 1 && tokenStats.controls >= 2 && tokenStats.keywords >= 2 && tokenStats.fns >= 2 && tokenStats.strings >= 1 && tokenStats.numbers >= 1,
    'Expected syntax token classes: ' + JSON.stringify(tokenStats));
  assert.equal(tokenStats.lines, 7);

  // Open a second file (package.json) and verify multi-file tab switching
  await page.locator('#code .code-tree [data-path="package.json"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#code .code-tab').length === 2);
  assert.equal(await page.locator('#code .code-tab.active .code-tab-label').textContent(), 'package.json');
  assert.ok(await page.locator('#code .code-hl-layer .tok-prop').count() >= 2);

  // Switch back to index.mjs via tab bar
  await page.locator('#code .code-tab[data-path="src/index.mjs"] .code-tab-btn').click();
  assert.equal(await page.locator('#code .code-tab.active .code-tab-label').textContent(), 'index.mjs');

  // Test inline Find (Ctrl+F) right over live syntax-highlighted editor
  await page.locator('#code .code-toolbar').getByRole('button', { name: 'Find', exact: true }).click();
  await page.locator('#code .code-find-input').fill('formatGreeting');
  await page.waitForFunction(() => document.querySelectorAll('#code .code-match').length >= 2);
  await page.screenshot({ path: join(out, variant + '-code-explorer.png') });
  await page.locator('#code .code-find-bar').getByRole('button', { name: 'Close find' }).click();

  // Test file filter search in Explorer
  await page.locator('#code .code-filter-input').fill('utils');
  await page.locator('#code .code-tree [data-path="src/utils.mjs"]').waitFor({ timeout: 5000 });
  await page.locator('#code .code-tree [data-path="src/utils.mjs"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#code .code-tab').length === 3);
  await page.locator('#code .code-filter-input').fill('');

  // Test direct always-on editing with live syntax re-highlighting & Save back to disk
  const saveButton = page.locator('#code .code-toolbar').getByRole('button', { name: 'Save', exact: true });
  const saveAsButton = page.locator('#code .code-toolbar').getByRole('button', { name: 'Save As', exact: true });
  assert.equal(await saveButton.isVisible(), true, 'Save button is visible even when clean');
  assert.equal(await saveButton.isDisabled(), true, 'Save button is disabled when clean');
  assert.equal(await saveAsButton.isVisible(), true, 'Save As button is visible');

  const editor = page.locator('#code .code-input-layer');
  await editor.fill('// Live edited with colors\nexport function formatGreeting(who) {\n  return "Welcome, " + who;\n}\n');
  await page.waitForFunction(() => document.querySelectorAll('#code .code-hl-layer .tok-comment').length >= 1 && document.querySelectorAll('#code .code-hl-layer .tok-fn').length >= 1);
  assert.equal(await saveButton.isEnabled(), true, 'Save button enabled when dirty');
  assert.equal(await page.locator('#code .code-toolbar').getByRole('button', { name: 'Revert', exact: true }).isVisible(), true, 'Revert button appears when dirty');
  await page.screenshot({ path: join(out, variant + '-code-editing.png') });
  await saveButton.click();
  await page.waitForFunction(() => document.querySelector('#code .code-status-note')?.textContent.includes('Saved utils.mjs'));
  assert.match(await readFile(join(project, 'src', 'utils.mjs'), 'utf8'), /Welcome/);

  // Test creating a new file directly in Explorer (inline input) and saving with Ctrl+S
  await page.locator('#code').getByRole('button', { name: 'New File', exact: true }).click();
  const draftInput = page.locator('#code .code-draft-input');
  await draftInput.waitFor({ state: 'visible' });
  await draftInput.fill('notes.py');
  await draftInput.press('Enter');
  await page.waitForFunction(() => document.querySelector('#code .code-tab.active .code-tab-label')?.textContent === 'notes.py');
  await page.locator('#code .code-input-layer').fill('def hello(name):\n  return f"Hi {name}"\n');
  await page.waitForFunction(() => document.querySelectorAll('#code .code-hl-layer .tok-keyword').length >= 1);
  await page.locator('#code .code-input-layer').press('Control+s');
  await page.waitForFunction(() => document.querySelector('#code .code-status-note')?.textContent.includes('Saved notes.py'));
  assert.match(await readFile(join(project, 'src', 'notes.py'), 'utf8'), /def hello/);

  // Test creating a new folder in Explorer
  await page.locator('#code').getByRole('button', { name: 'New Folder', exact: true }).click();
  await page.locator('#code .code-draft-input').fill('helpers');
  await page.locator('#code .code-draft-input').press('Enter');
  await page.locator('#code .code-tree [data-path="src/helpers"]').waitFor({ timeout: 5000 });

  // Test inline rename of notes.py -> greet.py
  await page.locator('#code .code-tree [data-path="src/notes.py"]').hover();
  await page.locator('#code .code-tree [data-path="src/notes.py"]').getByRole('button', { name: 'Rename notes.py' }).click();
  await page.locator('#code .code-draft-input').fill('greet.py');
  await page.locator('#code .code-draft-input').press('Enter');
  await page.waitForFunction(() => document.querySelector('#code .code-tab.active .code-tab-label')?.textContent === 'greet.py');
  assert.match(await readFile(join(project, 'src', 'greet.py'), 'utf8'), /def hello/);

  // Test New Untitled File (+) + Language Mode Picker + Save As (inside workspace)
  await page.locator('#code').getByRole('button', { name: 'New untitled file' }).click();
  await page.waitForFunction(() => document.querySelector('#code .code-tab.active .code-tab-label')?.textContent === 'Untitled-1');
  assert.equal(await saveButton.isEnabled(), true, 'Save button enabled for untitled tab');
  await page.locator('#code .code-statusbar').getByRole('button', { name: 'Plain Text' }).click();
  await page.locator('#code .code-lang-search').fill('TypeScript');
  await page.locator('#code .code-lang-search').press('Enter');
  await page.waitForFunction(() => document.querySelector('#code .code-statusbar')?.textContent.includes('TypeScript'));
  await page.locator('#code .code-input-layer').fill('export const answer: number = 42;\n');
  await page.screenshot({ path: join(out, variant + '-code-untitled.png') });

  const typedDest = join(project, 'src', 'typed.ts');
  await app.evaluate(({ dialog }, target) => {
    globalThis.codeSaveDialogs = [];
    dialog.showSaveDialog = async (_w, options) => {
      globalThis.codeSaveDialogs.push(options);
      return { canceled: false, filePath: target };
    };
  }, typedDest);
  await saveButton.click();
  await page.waitForFunction(() => document.querySelector('#code .code-tab.active .code-tab-label')?.textContent === 'typed.ts');
  assert.equal(await readFile(typedDest, 'utf8'), 'export const answer: number = 42;\n');
  const saveOpts = await app.evaluate(() => globalThis.codeSaveDialogs[0]);
  assert.ok(saveOpts.defaultPath.endsWith('Untitled-1.ts'), 'Default Save As path uses selected language extension: ' + saveOpts.defaultPath);
  assert.equal(saveOpts.filters[0].name, 'TypeScript');
  assert.equal(saveOpts.filters[1].name, 'All Files');
  assert.ok(saveOpts.filters.length >= 60, 'Expected full VS Code / Notepad++ Save As filter list');

  // Test Save As outside workspace (standalone file) + subsequent Ctrl+S save
  const externalDest = join(profile, 'standalone.go');
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
  }, externalDest);
  await page.locator('#code .code-input-layer').fill('package main\nfunc main() {}\n');
  await saveAsButton.click();
  await page.waitForFunction(() => document.querySelector('#code .code-tab.active .code-tab-label')?.textContent === 'standalone.go');
  assert.equal(await readFile(externalDest, 'utf8'), 'package main\nfunc main() {}\n');
  await page.locator('#code .code-input-layer').fill('package main\n// updated\nfunc main() {}\n');
  await page.locator('#code .code-input-layer').press('Control+s');
  await page.waitForFunction(() => document.querySelector('#code .code-status-note')?.textContent.includes('Saved standalone.go'));
  assert.match(await readFile(externalDest, 'utf8'), /\/\/ updated/);

  // Test Minimize (keeps all 5 open tabs) vs Close (unloads open tabs)
  await page.locator('#minimize-dock').click();
  await page.locator('.work').waitFor({ state: 'hidden' });
  await page.locator('#toggle-code').click();
  await page.locator('#code').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#code .code-tab').count(), 5, 'Minimize preserves open code tabs');

  await page.locator('#close-dock').click();
  await page.locator('.work').waitFor({ state: 'hidden' });
  await page.locator('#toggle-code').click();
  await page.locator('#code').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#code .code-tab').count(), 0, 'Close clears open code tabs');

  assert.deepEqual(errors, []);
  console.log(variant + ' Code Explorer UI check passed');
} finally {
  await app.close().catch(() => {});
  server.close();
}

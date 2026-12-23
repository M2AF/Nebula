// Isolated Electron smoke: no live Ollama calls or changes to the user's profile.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { normalizeSettings } from './ollama.mjs';
import { migrateWorkspace } from './workspace-state.mjs';
import { checkDir } from './check-output.mjs';

const profile = await mkdtemp(join(tmpdir(), 'nebula-custom-context-'));
const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  const models = ['gemma4:12b', 'gemma4:e4b-it-q4_K_M', 'embeddinggemma'];
  response.end(JSON.stringify(request.url === '/api/tags' ? { models: models.map(name => ({ name })) }
    : request.url === '/api/ps' ? { models: [] }
      : request.url === '/api/version' ? { version: '0.30.9' }
        : request.url === '/api/embed' ? { embeddings: [[1, 0, 0]] } : { done: true }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const host = 'http://127.0.0.1:' + server.address().port;
const initial = migrateWorkspace();
initial.settings = normalizeSettings({ ollamaUrl: host, ollamaAutoStart: false, setupDone: true });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(initial));
let instance;
const errors = [];
async function openSettings() {
  instance = await electron.launch({
    ...(process.env.GEMMA_CONTEXT_EXECUTABLE ? { executablePath: process.env.GEMMA_CONTEXT_EXECUTABLE, args: [] }
      : { args: [fileURLToPath(new URL('./desktop.mjs', import.meta.url))] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, OLLAMA_HOST: host } });
  const page = await instance.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  return page;
}
async function storedContext() {
  return JSON.parse(await readFile(join(profile, 'workspace-v2.json'), 'utf8')).settings.numCtx;
}
async function apply(page, expected) {
  await page.locator('#settings-status').evaluate(element => { element.textContent = ''; });
  await page.getByRole('button', { name: 'Apply model settings', exact: true }).click();
  await page.locator('#settings-status', { hasText: 'Applied' }).waitFor();
  assert.equal(await storedContext(), expected);
}
try {
  let page = await openSettings();
  const select = page.getByLabel('Context size', { exact: true });
  const input = page.getByLabel('Custom tokens', { exact: true });
  assert.equal(await input.isVisible(), false);
  await select.selectOption('custom');
  await input.fill('45000');
  await apply(page, 45000);
  assert.equal(await select.inputValue(), 'custom');
  assert.equal(await input.inputValue(), '45000');
  for (const value of ['', '8191', '131073', '45000.5']) {
    await input.fill(value);
    await page.getByRole('button', { name: 'Apply model settings', exact: true }).click();
    assert.equal(await input.evaluate(element => element.validity.valid), false);
    assert.equal(await storedContext(), 45000, 'invalid input must not replace saved settings');
  }
  await select.selectOption('65536');
  assert.equal(await input.isVisible(), false);
  await apply(page, 65536);
  await select.selectOption('custom');
  await input.fill('45000');
  await apply(page, 45000);
  const evidence = checkDir('custom-context');
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: join(evidence, 'settings.png') });
  await instance.close();
  instance = null;
  page = await openSettings();
  assert.equal(await page.getByLabel('Context size', { exact: true }).inputValue(), 'custom');
  assert.equal(await page.getByLabel('Custom tokens', { exact: true }).inputValue(), '45000');
  assert.deepEqual(errors, []);
  console.log('PASS: custom 45,000 persists after restart; presets work; empty, fractional and out-of-range values are refused; no renderer errors.');
} finally {
  await instance?.close();
  await new Promise(resolve => server.close(resolve));
  console.log('Isolated profile:', profile);
}

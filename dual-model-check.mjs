// Isolated settings smoke: no actual model calls and no changes to the user's profile.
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

const profile = await mkdtemp(join(tmpdir(), 'nebula-dual-model-'));
const evidence = checkDir('dual-model');
await mkdir(evidence, { recursive: true });
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/api/tags' ? { models: ['gemma4:12b', 'gemma4:e4b-it-q4_K_M', 'embeddinggemma'].map(name => ({ name })) }
    : req.url === '/api/ps' ? { models: [] } : req.url === '/api/version' ? { version: '0.40.21' }
      : req.url === '/api/embed' ? { embeddings: [[1, 0, 0]] } : { done: true }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const host = 'http://127.0.0.1:' + server.address().port;
const initial = migrateWorkspace();
initial.settings = normalizeSettings({ ollamaUrl: host, ollamaAutoStart: false, setupDone: true });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(initial));
let instance;
const errors = [];
async function open() {
  instance = await electron.launch({
    ...(process.env.NEBULA_DUAL_EXECUTABLE ? { executablePath: process.env.NEBULA_DUAL_EXECUTABLE, args: [] }
      : { args: [fileURLToPath(new URL('./desktop.mjs', import.meta.url))] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'outputs'), OLLAMA_HOST: host } });
  const page = await instance.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  return page;
}
try {
  let page = await open();
  await page.locator('#dual-model-profile').click();
  await page.locator('#settings-status', { hasText: 'Profile applied' }).waitFor();
  let settings = JSON.parse(await readFile(join(profile, 'workspace-v2.json'), 'utf8')).settings;
  assert.equal(settings.numCtx, 65536);
  assert.equal(settings.numGpu, 999);
  assert.equal(settings.cpuAdvisor, true);
  assert.equal(settings.swarmWorkers, 0);
  assert.equal(settings.useFast, false);
  assert.equal(settings.cpuAllowPaging, false);
  await page.locator('#setting-cpu-path').fill('C:\\portable\\ollama.exe');
  await page.locator('#setting-cpu-context-preset').selectOption('16384');
  await page.locator('#setting-cpu-paging').check();
  await page.getByRole('button', { name: 'Apply model settings', exact: true }).click();
  await page.locator('#settings-status', { hasText: 'Applied' }).waitFor();
  await page.locator('#dual-model-profile').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(evidence, 'settings.png') });
  await instance.close(); instance = null;
  page = await open();
  assert.equal(await page.locator('#setting-cpu-context-preset').inputValue(), '16384');
  assert.equal(await page.locator('#setting-cpu-path').inputValue(), 'C:\\portable\\ollama.exe');
  assert.equal(await page.locator('#setting-cpu-paging').isChecked(), true);
  assert.equal(await page.locator('#setting-placement').inputValue(), '999');
  assert.equal(await page.locator('#setting-context').inputValue(), '65536');
  assert.deepEqual(errors, []);
  settings = JSON.parse(await readFile(join(profile, 'workspace-v2.json'), 'utf8')).settings;
  await writeFile(join(evidence, process.env.NEBULA_DUAL_EXECUTABLE ? 'packaged-ui.json' : 'source-ui.json'), JSON.stringify({ ok: true, profile, settings, errors }, null, 2));
  console.log('Dual-model settings profile and restart persistence passed; no renderer errors.');
} finally {
  await instance?.close();
  server.closeAllConnections(); server.close();
}

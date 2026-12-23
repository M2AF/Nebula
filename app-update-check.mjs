// Electron check of in-app updates against an update server on this PC: the card, Settings → Updates, a cancelled and
// a finished download, and a tampered one. Nothing is installed. Usage: node app-update-check.mjs
import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDir } from './check-output.mjs';
import { normalizeSettings } from './ollama.mjs';
import { migrateWorkspace } from './workspace-state.mjs';

const out = checkDir('app-update');
const profile = await mkdtemp(join(tmpdir(), 'nebula-update-check-'));
const body = Buffer.alloc(3 * 1024 * 1024, 'nebula');
let slow = true, digest = createHash('sha256').update(body).digest('hex');
const server = createServer((request, response) => {
  if (request.url === '/latest') return response.end(JSON.stringify({ tag_name: 'v99.0.0', assets: [{ name: 'Nebula-Setup-99.0.0.exe',
    browser_download_url: host + '/Nebula-Setup-99.0.0.exe', digest: 'sha256:' + digest, size: body.length }] }));
  if (!request.url.endsWith('.exe')) { response.setHeader('content-type', 'application/json'); return response.end('{"models":[]}'); }
  const rest = body.subarray(Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0));
  response.writeHead(request.headers.range ? 206 : 200, { 'content-length': rest.length });
  if (!slow) return response.end(rest);
  let sent = 0;
  const timer = setInterval(() => { response.write(rest.subarray(sent, sent += 150000)); if (sent >= rest.length / 2) clearInterval(timer); }, 120);
  response.on('close', () => clearInterval(timer));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.settings = normalizeSettings({ setupDone: true, pcAssistantEnabled: false, ollamaAutoStart: false, comfyAutoStart: false, ollamaUrl: host, comfyUrl: 'http://127.0.0.1:19', swarmWorkers: 0 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
// As the installer leaves it: this start is the first one after an update.
await mkdir(join(profile, 'updates'));
await writeFile(join(profile, 'updates', 'handover.json'), JSON.stringify({ version: '1.0.0' }));
await writeFile(join(profile, 'updates', 'Nebula-Setup-1.0.0.exe'), 'old');
const errors = [];
let app;
try {
  app = await electron.launch({ args: [fileURLToPath(new URL('./desktop.mjs', import.meta.url)), '--disable-gpu'], env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile,
    GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), NEBULA_UPDATE_SERVER: host, OLLAMA_HOST: host, OFFICE_PORT: '19', GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49763' } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => { errors.push(error.message); console.error('page:', error.message); });
  const card = page.locator('#update-card'), pane = page.locator('#update-pane');
  await page.waitForFunction(() => /Nebula \d/.test(document.querySelector('#update-pane [data-update=version]').textContent));
  await card.getByText('Nebula was updated to').waitFor();
  await page.screenshot({ path: join(out, 'card-updated.png') });
  await card.getByRole('button', { name: 'Close' }).click();
  assert.equal(await card.isVisible(), false);
  assert.deepEqual(await readdir(join(profile, 'updates')), []);
  await page.locator('#open-settings').click();
  await page.locator('[data-settings-tab="updates"]').click();
  assert.match(await pane.innerText(), /Nebula \d+\.\d+\.\d+/);
  await page.screenshot({ path: join(out, 'settings-idle.png') });
  await pane.locator('[data-update=action]').click();
  await pane.getByText('Nebula 99.0.0 is ready to download (3 MB).').waitFor();
  await page.screenshot({ path: join(out, 'settings-available.png') });
  await page.keyboard.press('Escape');
  await card.getByText('is ready to download').waitFor();
  await page.screenshot({ path: join(out, 'card-available.png') });
  await card.locator('[data-update=action]').click();
  await page.waitForFunction(() => /[1-9]\d?%/.test(document.querySelector('#update-card [data-update=text]').textContent));
  await page.screenshot({ path: join(out, 'card-downloading.png') });
  await card.getByRole('button', { name: 'Cancel' }).click();
  await card.getByRole('button', { name: 'Download update' }).waitFor();
  slow = false;
  await card.getByRole('button', { name: 'Download update' }).click();
  await card.getByRole('button', { name: 'Close and open installer' }).waitFor();
  await page.screenshot({ path: join(out, 'card-ready.png') });
  // A source checkout never launches an installer.
  await card.getByRole('button', { name: 'Close and open installer' }).click();
  await card.getByText('running from its source code').waitFor();
  await card.getByRole('button', { name: 'Later' }).click();
  assert.equal(await card.isVisible(), false);
  await page.locator('#open-settings').click();
  await page.locator('[data-settings-tab="updates"]').click();
  await pane.locator('[data-update=auto]').uncheck();
  assert.equal((await page.evaluate(() => window.workspace.updateState())).auto, false);
  assert.ok((await readdir(join(profile, 'updates'))).includes('Nebula-Setup-99.0.0.exe'));
  assert.deepEqual(errors, []);
  console.log('In-app update check passed. Screenshots: ' + out);
} finally {
  await app?.close().catch(() => {});
  server.closeAllConnections(); server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}

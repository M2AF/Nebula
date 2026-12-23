// Live check: the app starts ComfyUI in the background (no window) for an image request, reports it in
// Settings, stops it on request, and stops it when the app closes. Uses port 8190 so a ComfyUI Desktop
// window on 8188 can stay open.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { _electron } from 'playwright';

const port = Number(process.env.GEMMA_COMFY_TEST_PORT || 8190);
const address = 'http://127.0.0.1:' + port;
const temp = await mkdtemp(join(tmpdir(), 'gemma-comfy-bg-check-'));
const shots = process.env.GEMMA_COMFY_SCREENSHOTS;
const up = async () => fetch(address + '/system_stats', { signal: AbortSignal.timeout(2000) }).then(response => response.ok, () => false);
let instance;

try {
  assert.equal(await up(), false, 'Nothing may already listen on port ' + port);
  instance = await _electron.launch({ args: ['.'], env: { ...process.env, GEMMA_HARNESS_USER_DATA: temp } });
  const page = await instance.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByText('gemma4:12b', { exact: true }).waitFor();

  // Point the app at an unused local port: ComfyUI is "not running" there.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Images & voice', exact: true }).click();
  await page.getByLabel('ComfyUI address').fill(address);
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.locator('#comfy-status', { hasText: /will start in the background/ }).waitFor({ timeout: 15000 });
  console.log('Before:', await page.locator('#comfy-status').innerText());
  await page.getByRole('button', { name: 'Close settings' }).click();

  // An image request starts ComfyUI hidden, then generates.
  await page.getByRole('button', { name: 'Image mode', exact: true }).click();
  await page.getByLabel('Message Gemma').fill('a small green cactus in a terracotta pot on a sunny windowsill');
  await page.getByRole('button', { name: 'Send' }).click();
  const statuses = new Set();
  const stripStates = new Set();
  const image = page.locator('.message.assistant:not(.live) .generated-image img').first();
  const deadline = Date.now() + 900000;
  while (!(await image.count()) && Date.now() < deadline) {
    const status = await page.locator('.message.live .live-status').innerText().catch(() => '');
    if (status) statuses.add(status.replace(/step \d+ of/, 'step N of'));
    stripStates.add(await page.locator('#rt-comfy-text').innerText().catch(() => ''));
    stripStates.add(await page.locator('#rt-model-text').innerText().catch(() => ''));
    if (shots && /Rendering · step [3-6]/.test(await page.locator('#rt-comfy-text').innerText().catch(() => ''))) {
      await page.screenshot({ path: join(shots, 'strip-rendering.png') }).catch(() => {});
    }
    await page.waitForTimeout(1000);
  }
  console.log('Statuses:', [...statuses].join(' | '));
  console.log('Strip states seen:', [...stripStates].join(' | '));
  assert.ok([...stripStates].some(text => /Starting… \d+ s of ~\d+ s/.test(text)), 'The strip shows ComfyUI starting');
  assert.ok([...stripStates].some(text => /Rendering · step \d+ of 8/.test(text)), 'The strip shows rendering progress');
  assert.ok([...statuses].some(text => /Starting ComfyUI in the background/.test(text)), 'The start should be shown');
  await page.waitForFunction(() => {
    const element = document.querySelector('.message.assistant:not(.live) .generated-image img');
    return element?.complete && element.naturalWidth > 0;
  }, null, { timeout: 30000 });
  assert.equal(await up(), true, 'Background ComfyUI keeps running until idle');
  const log = await readFile(join(temp, 'comfyui-background.log'), 'utf8');
  assert.match(log, /To see the GUI go to: http:\/\/127\.0\.0\.1:8190|Starting server/);

  // Settings shows it as a background server and can stop it.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Images & voice', exact: true }).click();
  await page.locator('#comfy-status', { hasText: 'Running in the background.' }).waitFor({ timeout: 15000 });
  if (shots) await page.screenshot({ path: join(shots, 'comfy-background.png') });
  await page.getByRole('button', { name: 'Stop background ComfyUI' }).click();
  await page.locator('#comfy-status', { hasText: /will start in the background/ }).waitFor({ timeout: 30000 });
  assert.equal(await up(), false, 'Stop ends the server');

  // Start now, then closing the app stops it too.
  await page.getByRole('button', { name: 'Start now' }).click();
  await page.locator('#comfy-status', { hasText: 'Running in the background.' }).waitFor({ timeout: 240000 });
  assert.equal(await up(), true);
  assert.deepEqual(errors, []);
  await instance.close();
  instance = null;
  await new Promise(resolve => setTimeout(resolve, 3000));
  assert.equal(await up(), false, 'Closing the app stops the background server');
  console.log('Background start, generation, Settings status, stop, start now, and stop on quit passed.');
} finally {
  await instance?.close().catch(() => {});
  const resolved = await realpath(temp);
  if (dirname(resolved) === await realpath(tmpdir()) && basename(resolved).startsWith('gemma-comfy-bg-check-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 });
  }
}

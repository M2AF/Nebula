// Live check for the Smart/Fast model switch and Image mode. Needs Ollama with both models and ComfyUI running.
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { _electron } from 'playwright';
import { loadedModels, unloadModel } from './ollama.mjs';

const temp = await mkdtemp(join(tmpdir(), 'gemma-modes-check-'));
const shots = process.env.GEMMA_MODES_SCREENSHOTS;
const fastModel = 'gemma4:e4b-it-q4_K_M';
let instance;

async function launch(expected) {
  instance = await _electron.launch({ args: ['.'], env: { ...process.env, GEMMA_HARNESS_USER_DATA: temp } });
  const page = await instance.firstWindow();
  await page.getByText(expected, { exact: true }).waitFor();
  return page;
}

try {
  let page = await launch('gemma4:12b');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  assert.equal(await page.getByRole('button', { name: 'Smart', exact: true }).getAttribute('aria-pressed'), 'true');

  // Switch to Fast: the header shows the Fast model and it is loaded before the next message.
  // Unload it first so the status strip has a real load to show.
  await unloadModel(fastModel).catch(() => {});
  await page.getByRole('button', { name: 'Fast', exact: true }).click();
  await page.locator('#model', { hasText: fastModel }).waitFor();
  await page.locator('#rt-model[data-state=busy]').waitFor({ timeout: 10000 });
  await page.waitForTimeout(4000);
  const loading = await page.locator('#rt-model-text').innerText();
  console.log('While loading:', loading);
  assert.match(loading, /Loading… \d+ s of ~\d+ s/);
  if (shots) await page.screenshot({ path: join(shots, 'modes-loading.png') });
  await page.locator('#rt-model[data-state=ready]').waitFor({ timeout: 240000 });
  assert.ok((await loadedModels()).some(model => model.name === fastModel), 'Fast model is loaded in Ollama');
  if (shots) await page.screenshot({ path: join(shots, 'modes-fast.png') });

  // A chat on Fast answers quickly, without a model reload.
  const started = Date.now();
  await page.getByLabel('Message Gemma').fill('Reply with exactly three words: fast mode works');
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant:not(.live) .message-copy').first();
  await reply.waitFor({ timeout: 120000 });
  console.log('Fast reply in', Math.round((Date.now() - started) / 1000), 's:', await reply.innerText());
  assert.match(await reply.innerText(), /fast mode works/i);

  // Image mode: a bare description (no "make an image") still produces an image via the prompting skill.
  await page.getByRole('button', { name: 'Image mode', exact: true }).click();
  assert.equal(await page.getByLabel('Message Gemma').getAttribute('placeholder'), 'Describe the image…');
  await page.getByLabel('Message Gemma').fill('a red apple on a rustic wooden table by a window');
  if (shots) await page.screenshot({ path: join(shots, 'modes-image-on.png') });
  await page.getByRole('button', { name: 'Send' }).click();
  await page.locator('.message.user .attachment-note', { hasText: 'Image mode' }).waitFor();
  const image = page.locator('.message.assistant:not(.live) .generated-image img').first();
  await image.waitFor({ timeout: 900000 });
  await page.waitForFunction(() => {
    const element = document.querySelector('.message.assistant:not(.live) .generated-image img');
    return element?.complete && element.naturalWidth > 0;
  }, null, { timeout: 30000 });
  const brief = await page.locator('.generated-image .image-prompt').first().textContent();
  console.log('Brief:', brief);
  assert.match(brief, /apple/i);
  await page.getByText(/image-prompting \(image mode\)/).first().waitFor({ state: 'attached' });
  if (shots) await page.screenshot({ path: join(shots, 'modes-image.png') });
  assert.deepEqual(errors, []);

  // Both choices survive a restart.
  await instance.close();
  page = await launch(fastModel);
  assert.equal(await page.getByRole('button', { name: 'Fast', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('button', { name: 'Image mode', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Smart', exact: true }).click();
  await page.locator('#model', { hasText: 'gemma4:12b' }).waitFor();
  console.log('Smart/Fast switch, preload, Image mode, and persistence passed.');
} finally {
  await instance?.close().catch(() => {});
  const resolved = await realpath(temp);
  if (dirname(resolved) === await realpath(tmpdir()) && basename(resolved).startsWith('gemma-modes-check-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

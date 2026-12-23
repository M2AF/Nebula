// Live check for the merged Codex features: Markdown replies (saved and streaming), the logo,
// theme persistence across restart, and chat deletion with confirmation.
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { _electron } from 'playwright';

const temp = await mkdtemp(join(tmpdir(), 'gemma-merge-check-'));
const shots = process.env.GEMMA_MERGE_SCREENSHOTS;
const markdownReply = [
  '# Release plan', '', 'Some **bold** and *italic* text.', '', '- Step one', '  - Nested detail', '- Step two', '',
  '| Item | Cost |', '| --- | ---: |', '| Apples | 3 |', '', '> A quoted line', '', '```js', 'console.log("hi")', '```', '',
  'See https://example.com/docs and [the guide](https://example.com/guide).', '',
  '<img src="https://example.com/x.png" onerror="window.__pwned = 1"> <script>window.__pwned = 2</script>',
  '![remote](https://example.com/tracker.png)'
].join('\n');
await writeFile(join(temp, 'workspace-v2.json'), JSON.stringify({
  activeId: 'a', skills: {}, memory: '',
  chats: [
    { id: 'a', title: 'Markdown sample', folder: '', activeSkill: '', events: [], context: null,
      messages: [{ role: 'user', content: 'Show markdown' }, { role: 'assistant', content: markdownReply }] },
    { id: 'b', title: 'Second chat', folder: '', activeSkill: '', events: [], context: null, messages: [] }
  ]
}));
let instance;

async function launch() {
  instance = await _electron.launch({ args: ['.'], env: { ...process.env, GEMMA_HARNESS_USER_DATA: temp } });
  const page = await instance.firstWindow();
  await page.getByText('gemma4:12b', { exact: true }).waitFor();
  return page;
}

try {
  let page = await launch();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const failedImages = [];
  page.on('request', request => { if (request.url().startsWith('https://example.com/')) failedImages.push(request.url()); });

  // Markdown rendering of a saved reply.
  const copy = page.locator('.message.assistant .markdown-copy').first();
  await copy.locator('h1', { hasText: 'Release plan' }).waitFor();
  assert.equal(await copy.locator('strong').first().innerText(), 'bold');
  assert.equal(await copy.locator('ul ul li').innerText(), 'Nested detail');
  assert.equal(await copy.locator('table td').first().innerText(), 'Apples');
  assert.match(await copy.locator('blockquote').innerText(), /A quoted line/);
  assert.match(await copy.locator('pre code').innerText(), /console\.log/);
  assert.equal(await copy.locator('a[href="https://example.com/docs"]').count(), 1);
  assert.equal(await copy.locator('img, script').count(), 0, 'Raw HTML and images must not become elements.');
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  assert.deepEqual(failedImages, [], 'No remote image may load.');

  // Logo loads.
  assert.ok(await page.locator('.brand-logo').evaluate(image => image.complete && image.naturalWidth > 0), 'Logo should load.');

  // Theme saved and restored after restart.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Palette').selectOption('dune');
  await page.waitForTimeout(400);
  const dune = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--chosen-background').trim());
  assert.equal(dune, '#f8f3e9');
  if (shots) await page.screenshot({ path: join(shots, 'merge-dune.png') });
  await instance.close();
  page = await launch();
  assert.equal(await page.getByLabel('Palette', { exact: true }).inputValue().catch(async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    return page.getByLabel('Palette').inputValue();
  }), 'dune');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--chosen-background').trim()), '#f8f3e9');

  // Streaming Markdown from Gemma keeps feedback and Save as skill.
  await page.getByRole('button', { name: 'Second chat', exact: true }).click();
  await page.getByLabel('Message Gemma').fill('Reply with a Markdown table with columns Fruit and Color and two rows (apple red, banana yellow). Nothing else.');
  await page.getByRole('button', { name: 'Send' }).click();
  const streamed = page.locator('.message.assistant .markdown-copy table').first();
  await streamed.waitFor({ timeout: 240000 });
  assert.match(await streamed.innerText(), /banana/i);
  await page.getByRole('button', { name: 'Good answer: keep for training' }).waitFor();
  await page.getByRole('button', { name: 'Save as skill' }).waitFor();

  // Deletion asks first; Cancel keeps the chat and the draft.
  const answers = [0, 1];
  await instance.evaluate(({ dialog }, responses) => {
    globalThis.__responses = responses;
    dialog.showMessageBox = async () => ({ response: globalThis.__responses.shift() ?? 0 });
  }, answers);
  await page.getByLabel('Message Gemma').fill('unsent draft');
  const row = page.locator('.chat-row', { hasText: 'Reply with a Markdown table' });
  await row.hover();
  await row.getByRole('button', { name: /Delete chat/ }).click();
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.chat-row').count(), 2, 'Cancel keeps the chat.');
  assert.equal(await page.getByLabel('Message Gemma').inputValue(), 'unsent draft');
  await row.hover();
  await row.getByRole('button', { name: /Delete chat/ }).click();
  await page.locator('.chat-row').nth(1).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.chat-row').count(), 1);
  assert.equal(await page.locator('#chat-title').innerText(), 'Markdown sample');
  await instance.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await page.locator('.chat-row').first().hover();
  await page.locator('.chat-row').first().getByRole('button', { name: /Delete chat/ }).click();
  await page.locator('#chat-title', { hasText: 'New chat' }).waitFor();
  assert.equal(await page.locator('.chat-row').count(), 1, 'Deleting the last chat leaves a blank one.');
  assert.deepEqual(errors, []);
  console.log('Markdown (saved and streaming), safe HTML and images, logo, theme persistence, and chat deletion passed.');
} finally {
  await instance?.close().catch(() => {});
  const resolved = await realpath(temp);
  if (dirname(resolved) === await realpath(tmpdir()) && basename(resolved).startsWith('gemma-merge-check-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

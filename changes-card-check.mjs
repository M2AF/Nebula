// The Changes card: a real agent run (scripted model) edits, creates and deletes files; the card counts them, folds
// extra files, opens their diffs, survives a reload and undoes the task.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { checkDir } from './check-output.mjs';
import { normalizeSettings } from './ollama.mjs';
import { migrateWorkspace } from './workspace-state.mjs';

const out = checkDir('changes-card');
const profile = await mkdtemp(join(tmpdir(), 'nebula-changes-card-'));
const folder = join(profile, 'project');
await mkdir(join(folder, 'src'), { recursive: true });
await writeFile(join(folder, 'app.txt'), 'one\ntwo\nthree\n');
await writeFile(join(folder, 'old.txt'), 'gone\nsoon\n');

const calls = [
  ['workspace_edit', { path: 'app.txt', old_text: 'two', new_text: 'TWO\nand a half' }],
  ['workspace_write', { path: 'src/first.txt', content: 'a\nb\nc\n' }],
  ['workspace_write', { path: 'src/a-long-folder-name-for-the-card/another-long-folder-name/second.txt', content: 'x\n' }],
  ['workspace_write', { path: 'src/third.txt', content: '<b>not markup</b>\n' }],
  ['workspace_delete', { path: 'old.txt' }]
];
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/chat') {
    const body = JSON.parse(raw);
    const turn = body.messages.slice(body.messages.findLastIndex(entry => entry.role === 'user'));
    const editing = body.messages.some(entry => entry.role === 'user' && String(entry.content).includes('Update the project files'))
      && !body.messages.some(entry => entry.role === 'user' && String(entry.content).includes('Say hello'));
    const made = body.messages.flatMap(entry => entry.tool_calls ?? []).filter(call => /^workspace_(write|edit|delete)$/.test(call.function.name)).length;
    const next = editing && body.tools?.length && turn.length ? calls[made] : null;
    res.end(JSON.stringify({ message: next ? { role: 'assistant', content: '', tool_calls: [{ function: { name: next[0], arguments: next[1] } }] }
      : { role: 'assistant', content: 'The files are updated.' }, done: true, eval_count: 3, prompt_eval_count: 300 }) + '\n');
    return;
  }
  res.end(JSON.stringify(req.url === '/api/version' ? { version: '0.40.21' }
    : req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b' }, { name: 'gemma4:e4b-it-q4_K_M' }, { name: 'embeddinggemma' }] }
      : req.url === '/api/ps' ? { models: [] } : req.url === '/api/embed' ? { embeddings: [[1, 0, 0]] } : { done: true }));
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.chats[0].folder = folder;
state.settings = normalizeSettings({ setupDone: true, pcAssistantEnabled: false, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0, numCtx: 8192 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

let app;
try {
  const packaged = process.env.NEBULA_UI_EXECUTABLE;
  app = await electron.launch({ ...(packaged ? { executablePath: packaged, args: [] } : { args: [resolve('desktop.mjs')] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'outputs'), OLLAMA_HOST: host } });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('#prompt').waitFor();
  const send = async text => { await page.locator('#prompt').fill(text); await page.locator('#ask').click(); };
  await send('Update the project files: edit app.txt, create the src files and delete old.txt');
  const card = page.locator('.changes-card');
  for (let tries = 0; !(await card.count()); tries++) {
    if (tries > 200) { await page.screenshot({ path: join(out, 'stuck.png') }); throw new Error('No Changes card: ' + (await page.locator('#messages').innerText()).slice(-1500)); }
    const allow = page.locator('.approval:not(.resolved) button', { hasText: /^(Allow|Allow once|Approve)$/ }).first();
    if (await allow.isVisible().catch(() => false)) await allow.click().catch(() => {});
    await page.waitForTimeout(150);
  }
  await page.waitForFunction(() => !document.querySelector('.changes-card-undo').disabled && !document.querySelector('.changes-card-undo').hidden);
  const rows = card.locator('.changes-card-file');
  const more = card.locator('.changes-card-more');
  assert.equal(await card.locator('strong').innerText(), 'Edited 5 files');
  assert.equal(await card.locator('.changes-card-counts').innerText().then(text => text.replace(/\s+/g, ' ')), '+7 −3');
  assert.equal(await rows.filter({ visible: true }).count(), 3);
  assert.equal(await more.innerText(), 'Show 2 more files');
  await page.screenshot({ path: join(out, 'folded.png') });
  await more.click();
  assert.equal(await rows.filter({ visible: true }).count(), 5);
  assert.equal(await more.innerText(), 'Show fewer files');
  assert.equal(await more.getAttribute('aria-expanded'), 'true');
  assert.match(await rows.first().innerText(), /app\.txt[\s\S]*\+2[\s\S]*−1/);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, 'expanded.png') });
  await rows.first().click();
  const diff = page.locator('#changes-content .file-change[data-path="app.txt"]');
  await diff.locator('.diff-line.add', { hasText: 'and a half' }).waitFor();
  assert.equal(await diff.locator('.diff-line.del').count(), 1);
  await page.screenshot({ path: join(out, 'diff.png') });
  // File names stay readable in the Output tab beside their counts and buttons.
  for (const name of await page.locator('#changes-content .file-change-path').all()) assert.ok((await name.boundingBox()).width >= 150);
  // The theme buttons live in Settings; a DOM click switches the theme without opening it.
  const theme = id => page.evaluate(value => document.querySelector('[data-template-id="' + value + '"]').click(), id);
  await theme('porcelain-daylight');
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-light-theme'));
  await page.waitForTimeout(400);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, 'light.png') });
  await theme('cosmic-violet');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(930, 640));
  await page.waitForTimeout(300);
  assert.ok(await card.evaluate(element => element.scrollWidth <= element.clientWidth), 'the card fits a narrow chat');
  assert.ok(await card.locator('.changes-card-name').evaluateAll(names => names.every(name => name.scrollWidth <= name.clientWidth + 1)), 'file names are not cut short');
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, 'narrow.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));

  // Saved with the reply: a reload shows the same card, still able to undo.
  await page.reload();
  await card.waitFor();
  assert.equal(await card.locator('strong').innerText(), 'Edited 5 files');
  await card.locator('.changes-card-undo').click();
  await page.getByText('Undid 5 file changes from the last task.').waitFor();
  assert.equal(await readFile(join(folder, 'app.txt'), 'utf8'), 'one\ntwo\nthree\n');
  assert.equal(await readFile(join(folder, 'old.txt'), 'utf8'), 'gone\nsoon\n');
  await assert.rejects(access(join(folder, 'src', 'first.txt')));
  // The card stays as a record, but no longer offers what it cannot do.
  assert.equal(await card.count(), 1);
  assert.equal(await card.locator('.changes-card-undo').isVisible(), false);
  assert.equal(await card.locator('.changes-card-view').isVisible(), false);
  assert.equal(await rows.first().isDisabled(), true);
  // A reply that changes nothing gets no card.
  await send('Say hello');
  await page.waitForFunction(() => document.querySelectorAll('.message.assistant').length === 3);
  assert.equal(await card.count(), 1);
  assert.deepEqual(errors, []);
  console.log('PASS: the Changes card counts, folds, opens diffs, survives a reload and undoes the task. Screenshots: ' + out);
} finally {
  await app?.close();
  await new Promise(done => server.close(done));
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }).catch(() => {});
}

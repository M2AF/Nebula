import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { _electron } from 'playwright';

const temp = await mkdtemp(join(tmpdir(), 'gemma-workspace-check-'));
const folder = join(temp, 'example project');
const data = join(temp, 'profile');
await mkdir(folder);
await mkdir(data);
await writeFile(join(folder, 'notes.txt'), 'Project identifier: GEMMA-WORKSPACE-7429\n');
await writeFile(join(data, 'workspace.json'), JSON.stringify({
  messages: [{ role: 'user', content: 'This conversation will be migrated.' }],
  skills: { 'legacy-example': 'A skill that survives migration.' }
}));
let instance;

async function launch() {
  instance = await _electron.launch({ args: ['.'], env: { ...process.env, GEMMA_HARNESS_USER_DATA: data } });
  const shell = await instance.firstWindow();
  await shell.getByText('gemma4:12b', { exact: true }).waitFor();
  return shell;
}

try {
  const page = await launch();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByText('This conversation will be migrated.').waitFor();
  await page.getByRole('button', { name: 'New chat' }).click();
  await page.getByRole('heading', { name: 'New chat', exact: true }).waitFor();
  await instance.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await page.getByRole('button', { name: 'Choose folder', exact: true }).click();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await page.locator('#context-folder').getByText(folder).waitFor();
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  await page.locator('#terminal-input').fill('(Get-Location).Path; Get-Content notes.txt');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.locator('#terminal-output').getByText(/GEMMA-WORKSPACE-7429/).waitFor();
  assert.ok((await page.locator('#terminal-output').textContent()).includes(folder));
  await page.getByRole('button', { name: 'Close terminal' }).click();
  await page.getByRole('button', { name: 'Browser', exact: true }).click();
  await page.getByLabel('Browser URL').waitFor();
  await page.getByRole('button', { name: 'Browser', exact: true }).click();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await page.getByText('Context window', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Close work panel' }).click();
  assert.equal(await page.locator('.work').isVisible(), false);
  await page.getByRole('button', { name: 'Details', exact: true }).click();

  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await page.getByLabel('Memory across chats').fill('My test nickname is Mosslight.');
  await page.getByRole('button', { name: 'Save memory' }).click();
  await page.getByText('Saved', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await page.getByLabel('Message Gemma').fill('Read notes.txt using workspace_read and tell me the project identifier plus my saved nickname.');
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant .message-copy');
  await reply.waitFor({ timeout: 165000 });
  assert.match(await reply.innerText(), /GEMMA-WORKSPACE-7429/);
  assert.match(await reply.innerText(), /Mosslight/i);
  await page.getByText('Total from Ollama for the last model call. Category sizes are estimates.').waitFor();
  assert.deepEqual(errors, []);
  if (process.env.GEMMA_WORKSPACE_SCREENSHOT) await page.screenshot({ path: process.env.GEMMA_WORKSPACE_SCREENSHOT });
  await page.getByRole('button', { name: 'Previous conversation', exact: true }).click();
  await page.getByText('This conversation will be migrated.').waitFor();
  await page.getByText('No folder selected', { exact: true }).waitFor();
  await instance.close();

  const reopened = await launch();
  const saved = await reopened.evaluate(() => window.workspace.load());
  assert.equal(saved.chats.length, 2);
  assert.equal(saved.memory, 'My test nickname is Mosslight.');
  assert.equal(saved.chats.find(chat => chat.folder)?.folder, folder);
  assert.ok(Object.hasOwn(saved.skills, 'legacy-example'));
  console.log('Migration, chats, memory recall, scoped files, terminal, panels, context, and restart passed.');
} finally {
  await instance?.close().catch(() => {});
  const resolved = await realpath(temp);
  if (dirname(resolved) === await realpath(tmpdir()) && basename(resolved).startsWith('gemma-workspace-check-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}


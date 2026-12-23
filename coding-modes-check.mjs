import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { normalizeSettings } from './ollama.mjs';
import { migrateWorkspace } from './workspace-state.mjs';
import { checkDir } from './check-output.mjs';

const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(request.url === '/api/tags' ? { models: ['gemma4:12b', 'gemma4:e4b-it-q4_K_M', 'embeddinggemma'].map(name => ({ name })) }
    : request.url === '/api/ps' ? { models: [] } : { version: '0.30.9', done: true }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const host = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(join(tmpdir(), 'nebula-coding-modes-'));
const state = migrateWorkspace();
state.settings = normalizeSettings({ setupDone: true, ollamaAutoStart: false, ollamaUrl: host });
state.chats[0].folder = profile;
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
let app;
try {
  app = await electron.launch({
    ...(process.env.GEMMA_CONTEXT_EXECUTABLE ? { executablePath: process.env.GEMMA_CONTEXT_EXECUTABLE, args: [] }
      : { args: [fileURLToPath(new URL('./desktop.mjs', import.meta.url))] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, OLLAMA_HOST: host } });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const mode = page.getByLabel('Task mode', { exact: true });
  await mode.waitFor();
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('workspace:ask');
    ipcMain.handle('workspace:ask', (_event, _task, _github, _web, _images, options) => ({
      answer: 'Mode captured: ' + (options.plan ? 'plan' : options.worktree ? 'worktree' : 'work')
    }));
  });
  for (const width of [1920, 1440, 1000]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 900), width);
    for (const selected of ['plan', 'worktree', 'work']) {
      await mode.selectOption(selected);
      assert.equal(await mode.inputValue(), selected);
    }
  }
  for (const selected of ['plan', 'worktree', 'work']) {
    await mode.selectOption(selected);
    await page.getByLabel('Message Gemma', { exact: true }).fill('Check selected task mode');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.locator('.message.assistant .message-copy', { hasText: new RegExp('^Mode captured: ' + selected + '\\s*$') }).waitFor();
  }
  const evidence = checkDir('coding-modes');
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: join(evidence, 'modes.png') });
  assert.deepEqual(errors, []);
  console.log('PASS: explicit Work normally / Plan only / Isolated worktree selection works at 1920, 1440 and 1000px; each sends the correct mutually exclusive mode to the backend.');
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

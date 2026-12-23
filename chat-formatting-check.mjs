// Reproduce interrupted HTML in an isolated profile without calling the user's Ollama.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { runAgent } from './agent.mjs';
import { normalizeSettings } from './ollama.mjs';
import { migrateWorkspace } from './workspace-state.mjs';
import { checkDir } from './check-output.mjs';

const answer = await runAgent({ task: 'Edit the Nebula section', settings: { maxSteps: 10 },
  infer: async () => ({ content: 'Edit 3: Nebula Section\n\n```html\n<section id="nebula">\n  <h1>Your Local AI Workspace</h1>\n  <div class="feature-list">', doneReason: 'repetition' }) });
const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(request.url === '/api/tags' ? { models: ['gemma4:12b', 'gemma4:e4b-it-q4_K_M', 'embeddinggemma'].map(name => ({ name })) }
    : request.url === '/api/ps' ? { models: [] } : { version: '0.30.9', done: true }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const host = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(join(tmpdir(), 'nebula-chat-formatting-'));
const state = migrateWorkspace();
state.settings = normalizeSettings({ setupDone: true, ollamaAutoStart: false, ollamaUrl: host });
state.chats[0].messages = [{ role: 'user', content: 'Edit the Nebula section' }, { role: 'assistant', content: answer }];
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
  const reply = page.locator('.message.assistant .message-copy');
  await reply.locator('pre code').waitFor();
  assert.match(await reply.locator('pre code').textContent(), /<section id="nebula">/);
  assert.doesNotMatch(await reply.locator('pre').textContent(), /I stopped because/);
  assert.match(await reply.locator(':scope > p').last().textContent(), /^I stopped because/);
  if (!(await page.locator('[data-tab="preview"]').isVisible())) await page.getByRole('button', { name: 'Details', exact: true }).click();
  await page.locator('[data-tab="preview"]').click();
  assert.doesNotMatch(await page.locator('#preview-content pre').textContent(), /I stopped because/);
  const evidence = checkDir('chat-formatting');
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: join(evidence, 'chat.png') });
  assert.deepEqual(errors, []);
  console.log('PASS: interrupted HTML stays in its code block; repetition notice is a separate chat paragraph; copied/output code excludes the notice; no renderer errors.');
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

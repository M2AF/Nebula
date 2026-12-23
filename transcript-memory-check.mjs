// End-to-end Electron UI check for Past coding sessions (TranscriptMemory) and Funes MCP card.
// Source by default; set NEBULA_PC_EXECUTABLE to test packaged Nebula.exe.
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { TranscriptStore } from './learning.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('transcript-memory');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-tx-ui-'));

const server = createServer(async (req, res) => {
  for await (const _ of req) {}
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(
    req.url === '/api/version' ? { version: '0.40.21' }
      : req.url === '/api/tags' ? { models: [] }
      : req.url === '/api/ps' ? { models: [] }
      : { done: true }
  ));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;

const state = migrateWorkspace();
state.settings = normalizeSettings({ pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const store = new TranscriptStore(join(profile, 'transcripts'));
await store.save({
  chatId: state.chats[0].id,
  folder: 'C:\\work\\nebula',
  task: 'Fix Kokoro Windows npm.cmd EINVAL error',
  answer: 'Switched to invoking npm-cli.js directly via ELECTRON_RUN_AS_NODE=1.',
  tools: ['shell_run', 'workspace_patch'],
  failed: ['shell_run'],
  messages: [
    { role: 'assistant', content: 'Testing npm spawn', tool_calls: [{ function: { name: 'shell_run', arguments: { command: 'npm.cmd install kokoro-js' } } }] },
    { role: 'tool', tool_name: 'shell_run', content: 'Error: spawn npm.cmd EINVAL (CVE-2024-27980)' }
  ]
});
await store.save({
  chatId: state.chats[0].id,
  folder: 'C:\\work\\nebula',
  task: 'Add Nebula Midnight theme template',
  answer: 'Added 7 color templates and 10 custom theme slots.',
  tools: ['workspace_edit'],
  failed: [],
  messages: [
    { role: 'assistant', content: 'Updating appearance.js', tool_calls: [{ function: { name: 'workspace_edit', arguments: { path: 'appearance.js' } } }] },
    { role: 'tool', tool_name: 'workspace_edit', content: 'Updated appearance-preferences.cjs and appearance.js.' }
  ]
});

const launch = () => electron.launch({
  ...(process.env.NEBULA_PC_EXECUTABLE
    ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: [] }
    : { args: [resolve('desktop.mjs')] }),
  env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'generated'), OLLAMA_HOST: host }
});

const errors = [];
let app;
try {
  app = await launch();
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.workspace && document.getElementById('chat-list')?.children.length > 0, null, { timeout: 30000 });
  await page.setViewportSize({ width: 1440, height: 900 });

  // 1. Open Details -> Memory and test Past coding sessions search + full exchange expansion
  await page.locator('#toggle-dock').click();
  await page.locator('#inspector-tabs button[data-tab="memory"]').click();
  await page.locator('#transcript-memory').waitFor({ state: 'visible' });
  await page.waitForFunction(() => /2 runs/i.test(document.querySelector('#transcript-stats')?.textContent || ''), null, { timeout: 10000 });

  await page.locator('#transcript-search-input').fill('EINVAL npm-cli');
  await page.locator('#transcript-search-form button[type="submit"]').click();
  await page.locator('#transcript-results .transcript-row').first().waitFor({ state: 'visible', timeout: 10000 });
  await page.locator('#transcript-results .transcript-details summary').first().click();
  await page.waitForFunction(
    () => (document.querySelector('#transcript-results .transcript-full')?.textContent || '').includes('EINVAL'),
    null,
    { timeout: 10000 }
  );
  await page.locator('#transcript-memory').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, variant + '-memory.png') });

  // 2. Open Settings -> Connections and verify Funes card renders cleanly
  await page.locator('#open-settings').click();
  await page.locator('[data-settings-tab="connections"]').click();
  await page.locator('#funes-card').waitFor({ state: 'visible' });
  await page.waitForFunction(
    () => (document.querySelector('#funes-chip')?.textContent || '') !== 'checking…',
    null,
    { timeout: 10000 }
  );
  const funesDetail = await page.locator('#funes-detail').textContent();
  assert.ok(funesDetail && funesDetail.length > 10, 'Funes card shows live install or binary status');
  await page.screenshot({ path: join(out, variant + '-connections.png') });

  assert.deepEqual(errors, [], 'Zero page errors');
  console.log(`${variant} Transcript Memory + Funes UI check passed`);
} finally {
  if (app) await app.close().catch(() => {});
  await new Promise(r => server.close(r));
}

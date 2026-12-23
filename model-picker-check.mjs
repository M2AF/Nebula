// Isolated model-picker UI fixture; no live CPU port or model downloads.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { rateChatModels } from './chat-models.mjs';
import { checkDir } from './check-output.mjs';
const profile = await mkdtemp(join(tmpdir(), 'nebula-picker-'));
const evidence = checkDir('model-picker');
await mkdir(evidence, { recursive: true });
let chatCalls = 0;
const tags = ['gemma4:12b', 'gemma4:e4b-it-q4_K_M', 'qwen4:35b-a3b-q4_K_M', 'embeddinggemma'];
const server = createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  res.setHeader('content-type', 'application/json');
  if (req.url === '/system_stats') { res.statusCode = 503; return res.end('{}'); }
  if (req.url === '/api/chat') {
    chatCalls++;
    const denied = body.messages.some(message => message.role === 'tool' && message.tool_name === 'workspace_write');
    const message = denied ? { content: 'The file change was denied, so that step remains unfinished.' }
      : { thinking: 'Inspecting the requested steps.\n'.repeat(120), tool_calls: [
        { function: { name: 'todo_write', arguments: { items: [
          { id: '1', text: 'Review the request', status: 'completed' },
          { id: '2', text: 'Create the requested file', status: 'in_progress' },
          { id: '3', text: 'Verify and report the result', status: 'pending' }
        ] } } },
        { function: { name: 'workspace_write', arguments: { path: 'permission-probe.txt', content: 'fixture only' } } }
      ] };
    return res.end(JSON.stringify({ message, done: true, done_reason: 'stop' }) + '\n');
  }
  if (req.url === '/api/delete' && req.method === 'DELETE') {
    const idx = tags.indexOf(body.model);
    if (idx >= 0) tags.splice(idx, 1);
    return res.end('{}');
  }
  res.end(JSON.stringify(req.url === '/api/tags' ? { models: tags.map(name => ({ name, size: 8e9 })) }
    : req.url === '/api/ps' ? { models: [] } : req.url === '/api/version' ? { version: '0.40.21' }
      : req.url === '/api/embed' ? { embeddings: [[1, 0, 0]] } : { done: true }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.settings = normalizeSettings({ ollamaUrl: host, comfyUrl: host, setupDone: true, ollamaAutoStart: false, cpuAdvisor: false, cpuAllowPaging: true });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
const persisted = async () => JSON.parse(await readFile(join(profile, 'workspace-v2.json'), 'utf8')).settings;
let app;
const errors = [];
async function open() {
  app = await electron.launch({ ...(process.env.NEBULA_PICKER_EXECUTABLE ? { executablePath: process.env.NEBULA_PICKER_EXECUTABLE, args: [] }
    : { args: [fileURLToPath(new URL('./desktop.mjs', import.meta.url))] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'outputs'), OLLAMA_HOST: host } });
  const page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message)); return page;
}
// Models and model settings live in the Dashboard (moved out of Settings on December 18).
async function openDashboardTab(page, name) {
  if (await page.locator('#toggle-dashboard').getAttribute('aria-pressed') !== 'true') await page.locator('#toggle-dashboard').click();
  await page.locator('#dashboard').waitFor({ state: 'visible' });
  await page.getByRole('tab', { name, exact: true }).click();
}
try {
  let page = await open();
  assert.deepEqual(await page.locator('#model-switch button').allTextContents(), ['Fast', 'Smart', 'Quality']);
  assert.equal(await page.locator('#use-smart').textContent(), 'Smart');
  assert.equal(await page.locator('#use-qwen').textContent(), 'Quality');
  await page.waitForFunction(() => document.querySelector('#rt-comfy-text').textContent === 'Auto');
  await page.locator('#prompt').fill('Call cpu_second_opinion to check 2 + 3.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText(/Task failed\. Second opinions are disabled/).waitFor();
  assert.equal(chatCalls, 0, 'disabled peer must be reported before model inference');
  await page.locator('#prompt').fill('Create a test file using a checklist.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.locator('#pending-approvals .approval').waitFor();
  await page.locator('#messages').evaluate(box => { box.scrollTop = 0; });
  const pinned = await page.locator('#pending-approvals').boundingBox(), composer = await page.locator('#composer').boundingBox();
  assert.ok(pinned.y + pinned.height <= composer.y + 1, 'active permission is directly above composer');
  assert.ok(pinned.y >= 0 && pinned.y + pinned.height < await page.evaluate(() => window.innerHeight));
  assert.ok(await page.locator('#pending-approvals').getByRole('button', { name: 'Deny', exact: true }).isVisible());
  assert.equal(await page.locator('#todo-strip').evaluate(el => el.open), false);
  assert.match(await page.locator('#todo-summary').textContent(), /1\/3 done/);
  assert.ok((await page.locator('#todo-strip').boundingBox()).width < composer.width);
  await page.locator('#todo-summary').click();
  assert.equal(await page.locator('#todo-items .todo-item').count(), 3);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('workspace:event', { type: 'status', text: 'CPU advisor: still reasoning…' }));
  await page.getByText('CPU advisor: still reasoning…', { exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('workspace:event', { type: 'status', scope: 'office', text: 'Starting Agent Office (a few seconds)…' }));
  assert.equal(await page.locator('.live-status').last().textContent(), 'CPU advisor: still reasoning…');
  await page.screenshot({ path: join(evidence, 'chat-controls.png') });
  await page.locator('#todo-summary').click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 800));
  const narrow = await page.locator('#pending-approvals').boundingBox();
  assert.ok(narrow.y + narrow.height < await page.evaluate(() => window.innerHeight));
  assert.ok((await page.locator('#todo-strip').boundingBox()).height < 45, 'collapsed checklist stays compact');
  await page.screenshot({ path: join(evidence, 'chat-controls-narrow.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  await page.locator('#pending-approvals').getByRole('button', { name: 'Deny', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#pending-approvals').hidden && document.querySelector('#stop').hidden);
  assert.match(await page.locator('#messages .approval.resolved').textContent(), /Denied/);
  assert.match(await page.locator('#todo-summary').textContent(), /1\/3 done/, 'denied work must not be auto-completed');
  await openDashboardTab(page, 'Model settings');
  await page.locator('#setting-cpu-advisor').check();
  await page.getByText('Second opinions enabled and saved.', { exact: true }).waitFor();
  assert.equal((await persisted()).cpuAdvisor, true);
  await page.locator('#setting-quality').check();
  await page.locator('#setting-qwen-context-preset').selectOption('65536');
  await page.locator('#setting-qwen-output-preset').selectOption('24576');
  await page.locator('#setting-qwen-effort').selectOption('xhigh');
  assert.ok((await page.locator('#setting-context-fit').textContent()).trim().length > 0);
  assert.ok((await page.locator('#setting-qwen-context-fit').textContent()).trim().length > 0);
  assert.ok((await page.locator('#setting-qwen-output-fit').textContent()).trim().length > 0);
  assert.ok((await page.locator('#setting-cpu-context-fit').textContent()).trim().length > 0);
  await page.locator('#save-settings').click();
  await page.locator('#settings-status').filter({ hasText: 'Applied' }).waitFor();
  assert.equal((await persisted()).qualityMode, true);
  assert.equal((await persisted()).qwenContext,65536);
  await page.screenshot({path:join(evidence,'quality-settings.png')});
  await openDashboardTab(page, 'Models');
  await page.getByRole('radio', { name: 'Smart: gemma4:12b', exact: true }).waitFor();
  for (const id of ['setup-model-rows', 'setup-cpu-model-rows']) {
    const installed = await page.locator('#' + id + ' tr:not([hidden])').evaluateAll(rows => rows.map(row => row.dataset.installed === 'true'));
    assert.equal(installed[0], true, 'downloaded model appears first');
    assert.deepEqual(installed, [...installed].sort((a,b)=>Number(b)-Number(a)));
    assert.equal(await page.locator('#' + id + ' td.model-size .download-check').count(), installed.filter(Boolean).length);
  }
  assert.match(await page.locator('#setup-downloaded-note').textContent(), /3 downloaded chat models/);
  assert.equal(await page.getByRole('radio', { name: 'Quality: qwen3.5:9b-q4_K_M', exact: true }).isDisabled(), true, 'a model that is not downloaded cannot be chosen');
  await page.getByRole('radio', { name: 'Smart: gemma4:e4b-it-q4_K_M', exact: true }).check();
  await page.getByRole('radio', { name: 'Quality: qwen4:35b-a3b-q4_K_M', exact: true }).check();
  await page.locator('#setup-more-versions').check();
  const cpuRows = page.locator('#setup-cpu-model-rows');
  assert.ok(await cpuRows.locator('.model-sub', { hasText: 'CPU: Fits in RAM' }).count(), 'CPU fit shown: Fits in RAM');
  assert.ok(await cpuRows.locator('.model-sub', { hasText: 'CPU: Needs SSD paging' }).count(), 'CPU fit shown: Needs SSD paging');
  assert.ok(await cpuRows.locator('.model-sub', { hasText: 'CPU: Too big for this PC' }).count(), 'CPU fit shown: Too big for this PC');
  await cpuRows.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(evidence, 'cpu-models.png') });
  await page.locator('#setup-models-apply').click();
  await page.waitForFunction(() => !document.querySelector('#setup-models-apply').disabled);
  assert.equal((await persisted()).model, 'gemma4:e4b-it-q4_K_M');
  assert.equal((await persisted()).cpuModel, 'qwen4:35b-a3b-q4_K_M');
  await page.locator('#model-manager-block').scrollIntoViewIfNeeded();
  assert.ok((await page.locator('#manager-models-dir').textContent()).trim().length > 0);
  assert.match(await page.locator('#manager-total-size').textContent(), /4 models/);
  assert.equal(await page.locator('#manager-installed-rows tr').count(), 4);
  await page.screenshot({ path: join(evidence, 'model-manager.png') });
  // The installed-model table has been hidden in the UI since c1196fe, so its Delete buttons are not reachable; only its contents are checked.
  await app.close(); app = null;
  page = await open();
  await openDashboardTab(page, 'Model settings');
  assert.equal(await page.locator('#setting-cpu-advisor').isChecked(), true);
  assert.equal(await page.locator('#setting-cpu-model').inputValue(), 'qwen4:35b-a3b-q4_K_M');
  assert.equal(await page.locator('#setting-quality').isChecked(),true);
  assert.equal(await page.locator('#setting-qwen-output-preset').inputValue(),'24576');
  assert.equal(await page.locator('#setting-qwen-effort').inputValue(),'xhigh');
  await page.locator('#toggle-dashboard').click();
  await page.locator('#dashboard').waitFor({ state: 'hidden' });
  await page.locator('#prompt').fill('Check this draft');
  await page.locator('#request-opinion').click();
  assert.match(await page.locator('#prompt').inputValue(),/^Check this draft\n\nUse second_opinion/);
  assert.deepEqual(errors, []);
  await writeFile(join(evidence, process.env.NEBULA_PICKER_EXECUTABLE ? 'packaged-ui.json' : 'source-ui.json'), JSON.stringify({ ok: true, profile, errors, chatCalls }, null, 2));
  console.log('Model labels, Auto, Dashboard model selection, fit labels, not-downloaded models disabled, immediate toggle save and persistence passed.');
} catch (error) {
  const page = app?.windows()[0];
  if (page) {
    console.error('Status at failure:', await page.locator('#rt-comfy').textContent());
    console.error('Saved fixture settings:', JSON.stringify({ comfyAutoStart: (await persisted()).comfyAutoStart, comfyUrl: (await persisted()).comfyUrl }));
    await page.screenshot({ path: join(evidence, 'failure.png') });
  }
  throw error;
} finally { await app?.close(); server.closeAllConnections(); server.close(); }

// End-to-end check of the agent's Margin (Markdown) tools in the real app, with a scripted model: the agent opens a
// Markdown file from the chat folder in a Margin tab, fixes a typo, opens a new preview tab and saves the file after
// the user allows it in the approval card; a second request to discard the unsaved preview is denied and the tab
// stays. No real model runs.
// Usage: node margin-agent-check.mjs   (set NEBULA_PC_EXECUTABLE for the packaged app)
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('margin-agent'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-margin-agent-')), project = join(profile, 'project');
await mkdir(join(project, 'docs'), { recursive: true });
const notes = join(project, 'docs', 'notes.md'), original = '# Release notes\n\nTeh launch is on Friday.\n';
await writeFile(notes, original);

let scenario = 'edit', calls = [];
const results = messages => messages.filter(m => m.role === 'tool').map(m => { try { return JSON.parse(m.content); } catch { return { raw: m.content }; } });
const step = body => {
  const done = results(body.messages), has = name => body.tools?.some(t => t.function.name === name);
  const opened = done.find(r => r.opened?.file)?.opened, preview = done.find(r => r.opened && !r.opened.file)?.opened;
  const mdCalls = body.messages.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || []).map(c => c.function.name).filter(n => n.startsWith('md_'));
  // Like a small model, search for each tool that is not loaded yet (small contexts load two at a time).
  const call = (name, args) => ({ tool_calls: [{ function: has(name) ? { name, arguments: args } : { name: 'tool_search', arguments: { query: name.replace(/_/g, ' ') } } }] });
  if (scenario === 'edit') {
    if (!mdCalls.includes('md_open')) return call('md_open', { path: 'docs/notes.md' });
    if (!mdCalls.includes('md_replace')) return call('md_replace', { tab: opened.tab, find: 'Teh launch', replace: 'The launch' });
    if (!mdCalls.includes('md_new')) return call('md_new', { name: 'preview.md', text: '# Preview\n\nA draft for you to read.\n' });
    if (!mdCalls.includes('md_save')) return call('md_save', { tab: opened.tab });
    return { content: 'Fixed the typo and saved notes.md. I opened preview.md for you to read.' };
  }
  if (!mdCalls.includes('md_list')) return call('md_list', {});
  const tab = done.find(r => Array.isArray(r.open))?.open?.find(t => t.name === 'preview.md')?.tab;
  if (!mdCalls.includes('md_close')) return call('md_close', { tab, discard: true });
  return { content: 'You kept preview.md open.' };
};
const server = createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/chat') { const body = JSON.parse(raw), message = step(body); calls.push(message.tool_calls?.[0]?.function?.name || 'answer'); res.end(JSON.stringify({ message, done: true, eval_count: 3, prompt_eval_count: 300 }) + '\n'); return; }
  res.end(JSON.stringify(req.url === '/api/version' ? { version: '0.40.21' } : req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b' }, { name: 'gemma4:e4b-it-q4_K_M' }, { name: 'embeddinggemma' }] } : req.url === '/api/ps' ? { models: [] } : req.url === '/api/embed' ? { embeddings: [[1, 0, 0]] } : { done: true }));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port, state = migrateWorkspace();
state.chats[0].folder = project;
state.settings = normalizeSettings({ setupDone: true, pcAssistantEnabled: false, cpuAdvisor: false, ollamaAutoStart: false, comfyAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0, numCtx: 8192 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
const errors = [], checks = [], pass = name => { checks.push(name); console.log('  ok  ' + name); };
let app;
try {
  app = await electron.launch({ ...(process.env.NEBULA_PC_EXECUTABLE ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: [] } : { args: [resolve('desktop.mjs')] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), OLLAMA_HOST: host, GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49698' } });
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);
  const frame = page.frameLocator('#margin-frame');

  await page.locator('#prompt').fill('Fix the typo in docs/notes.md, save it, and draft a preview for me.');
  await page.locator('#ask').click();
  const card = page.locator('#pending-approvals .approval');
  await card.waitFor({ state: 'visible', timeout: 60000 });
  await expect(card).toContainText('Save over notes.md');
  await expect(card).toContainText('1 line added, 1 removed');
  await expect(page.locator('#margin-frame')).toBeVisible();
  await expect(frame.locator('.margin-tab-name')).toHaveText(['• notes.md', '• preview.md']);
  await expect(frame.locator('.margin-tab-active .margin-tab-name')).toHaveText('• preview.md');
  await expect(frame.locator('.margin-agent-badge')).toBeVisible();
  await frame.locator('.margin-tab-name', { hasText: 'notes.md' }).click();
  assert.equal(await frame.locator('#editor').inputValue(), '# Release notes\n\nThe launch is on Friday.\n');
  assert.equal(await readFile(notes, 'utf8'), original, 'nothing is written before the user allows the save');
  pass('agent opens notes.md in a Margin tab, fixes the typo and opens a preview tab; the panel follows with an Agent editing label');
  await page.screenshot({ path: join(out, variant + '-approval.png') });
  assert.equal(await card.getByRole('button', { name: /Always allow/ }).count(), 0, 'saving over a file never offers Always allow');
  await card.getByRole('button', { name: 'Allow once', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#stop').hidden, null, { timeout: 60000 });
  await expect(page.locator('#messages')).toContainText('saved notes.md');
  assert.equal(await readFile(notes, 'utf8'), '# Release notes\n\nThe launch is on Friday.\n');
  await expect(frame.locator('.margin-tab-name')).toHaveText(['notes.md', '• preview.md']);
  pass('the save waits for Allow once, then notes.md on disk has the fix and its tab shows no unsaved changes');

  scenario = 'deny';
  await page.locator('#prompt').fill('Close the preview without saving.');
  await page.locator('#ask').click();
  await card.waitFor({ state: 'visible', timeout: 60000 });
  await expect(card).toContainText('Close preview.md without saving?');
  await card.getByRole('button', { name: 'Deny', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#stop').hidden, null, { timeout: 60000 });
  await expect(frame.locator('.margin-tab-name')).toHaveText(['notes.md', '• preview.md']);
  pass('a denied discard keeps the unsaved preview tab open');
  await page.screenshot({ path: join(out, variant + '-done.png') });
  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: true, variant, checks, calls, errors }, null, 2));
  console.log(variant + ' Margin agent checks passed (' + checks.length + ')');
} catch (e) {
  if (app) await (await app.firstWindow()).screenshot({ path: join(out, variant + '-failure.png') }).catch(() => {});
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: false, variant, checks, calls, error: String(e.stack || e).slice(0, 3000), errors }, null, 2));
  throw e;
} finally {
  if (app) { await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {}); await app.close().catch(() => {}); }
  await new Promise(r => server.close(r));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}

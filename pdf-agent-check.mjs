// End-to-end check of the agent's Margin PDF tools in the real app, with a scripted model: the agent opens a PDF from
// the chat folder, finds and fixes a typo, highlights a clause and saves after the user allows it in the approval card;
// a second request to delete a page is denied and leaves the document unchanged. No real model runs.
// Usage: node pdf-agent-check.mjs   (set NEBULA_PC_EXECUTABLE for the packaged app)
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import { createServer } from 'node:http';
import { cp, mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import mupdf from 'mupdf';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('pdf-agent'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-pdf-agent-')), project = join(profile, 'project');
await mkdir(join(project, 'docs'), { recursive: true });
const lease = join(project, 'docs', 'lease.pdf');
{
  const d = new mupdf.PDFDocument(), font = d.addSimpleFont(new mupdf.Font('Helvetica'));
  for (const lines of [['Lease term starts Novmber 2026.', 'Rent is 1850 per month.'], ['Page two.']])
    d.insertPage(-1, d.addPage([0, 0, 612, 792], 0, { Font: { F1: font } }, 'BT /F1 14 Tf 50 720 Td ' + lines.map(l => '(' + l + ') Tj 0 -24 Td').join(' ') + ' ET'));
  await writeFile(lease, d.saveToBuffer('garbage=4').asUint8Array()); d.destroy();
}
const hash = async () => createHash('sha256').update(await readFile(lease)).digest('hex');
const textOf = async () => { const d = mupdf.Document.openDocument(await readFile(lease), 'application/pdf'); try { return d.loadPage(0).toStructuredText().asText(); } finally { d.destroy(); } };
const original = await hash();

let scenario = 'edit', calls = [];
const results = messages => messages.filter(m => m.role === 'tool').map(m => { try { return JSON.parse(m.content); } catch { return { raw: m.content }; } });
const step = body => {
  const done = results(body.messages), has = name => body.tools?.some(t => t.function.name === name);
  const opened = done.find(r => r.opened)?.opened, found = done.find(r => Array.isArray(r.matches))?.matches?.[0];
  const pdfCalls = body.messages.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || []).map(c => c.function.name).filter(n => n.startsWith('pdf_'));
  // Like a small model, search for each tool that is not loaded yet (small contexts load two at a time).
  const call = (name, args) => ({ tool_calls: [{ function: has(name) ? { name, arguments: args } : { name: 'tool_search', arguments: { query: name.replace(/_/g, ' ') } } }] });
  if (scenario === 'edit') {
    if (!pdfCalls.includes('pdf_open')) return call('pdf_open', { path: 'docs/lease.pdf' });
    if (!pdfCalls.includes('pdf_find')) return call('pdf_find', { id: opened.id, text: 'Novmber' });
    if (!pdfCalls.includes('pdf_edit_text')) return call('pdf_edit_text', { id: opened.id, page: found.page, line: found.line, text: 'Lease term starts November 2026.' });
    if (!pdfCalls.includes('pdf_annotate')) return call('pdf_annotate', { id: opened.id, page: 1, kind: 'highlight', text: 'Rent is 1850' });
    if (!pdfCalls.includes('pdf_save')) return call('pdf_save', { id: opened.id });
    return { content: 'Fixed the typo, highlighted the rent clause and saved lease.pdf.' };
  }
  if (!pdfCalls.includes('pdf_list')) return call('pdf_list', {});
  const id = done.find(r => Array.isArray(r.open))?.open?.[0]?.id;
  if (!pdfCalls.includes('pdf_pages')) return call('pdf_pages', { id, operation: 'delete', page: 2 });
  return { content: 'You declined deleting page 2, so I left it.' };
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
  if (process.env.NEBULA_PC_EXECUTABLE) {
    const installedAddon = join(process.env.APPDATA, 'Gemma Harness', 'addons', 'margin-pdf');
    await cp(installedAddon, join(profile, 'addons', 'margin-pdf'), { recursive: true });
  }
  app = await electron.launch({ ...(process.env.NEBULA_PC_EXECUTABLE ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: [] } : { args: [resolve('desktop.mjs')] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), OLLAMA_HOST: host, GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49697' } });
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);

  await page.locator('#prompt').fill('Open docs/lease.pdf, fix the Novmber typo, highlight the rent clause and save it.');
  await page.locator('#ask').click();
  const card = page.locator('#pending-approvals .approval');
  await card.waitFor({ state: 'visible', timeout: 60000 });
  await expect(card).toContainText('Save over lease.pdf');
  await expect(page.locator('#pdf')).toBeVisible();
  await expect(page.locator('#pdf .pdf-tab-active .pdf-tab-name')).toHaveAttribute('aria-label', 'lease.pdf');
  await expect(page.locator('#pdf .pdf-agent-badge')).toBeVisible();
  await expect(page.locator('#pdf .pdf-text')).toContainText('November 2026');
  assert.equal(await hash(), original, 'nothing is written before the user allows the save');
  pass('agent opens the PDF from the chat folder, fixes the text and highlights; the panel follows with an Agent editing label');
  await page.screenshot({ path: join(out, variant + '-approval.png') });
  assert.equal(await card.getByRole('button', { name: /Always allow/ }).count(), 0, 'saving over a file never offers Always allow');
  await card.getByRole('button', { name: 'Allow once', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#stop').hidden, null, { timeout: 60000 });
  await expect(page.locator('#messages')).toContainText('saved lease.pdf');
  await expect(page.locator('#messages .agent-outcome').last()).toHaveText('verified');
  assert.notEqual(await hash(), original);
  assert.match(await textOf(), /November 2026/);
  { const d = mupdf.Document.openDocument(await readFile(lease), 'application/pdf'); try { assert.deepEqual(d.loadPage(0).getAnnotations().map(a => a.getType()), ['Highlight']); } finally { d.destroy(); } }
  await expect(page.locator('#pdf .pdf-tab-active .pdf-tab-name')).toHaveText('lease.pdf');
  pass('the save waits for Allow once, then lease.pdf on disk has the fixed text and the highlight');

  scenario = 'deny';
  const saved = await hash();
  await page.locator('#prompt').fill('Delete page 2 of the lease.');
  await page.locator('#ask').click();
  await card.waitFor({ state: 'visible', timeout: 60000 });
  await expect(card).toContainText('Delete page 2 of lease.pdf');
  await card.getByRole('button', { name: 'Deny', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#stop').hidden, null, { timeout: 60000 });
  await expect(page.locator('#pdf .pdf-page-strip span')).toHaveText('/ 2');
  assert.equal(await hash(), saved);
  pass('a denied page delete leaves the document and file unchanged');
  await page.screenshot({ path: join(out, variant + '-done.png') });
  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: true, variant, checks, calls, errors }, null, 2));
  console.log(variant + ' PDF agent checks passed (' + checks.length + ')');
} catch (e) {
  if (app) await (await app.firstWindow()).screenshot({ path: join(out, variant + '-failure.png') }).catch(() => {});
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: false, variant, checks, calls, error: String(e.stack || e).slice(0, 3000), errors }, null, 2));
  throw e;
} finally {
  if (app) { await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {}); await app.close().catch(() => {}); }
  await new Promise(r => server.close(r));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}

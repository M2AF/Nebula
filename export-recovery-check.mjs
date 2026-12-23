// Durable recovery for a real app operation, end to end, in a disposable profile with a scripted model:
// 1. A queued task makes a Margin Markdown note and saves a copy as report.md (the real editor writes it into
//    Files). Nebula is exited after the file lands and before the run completes. On restart nothing is replayed;
//    the resumed run asks to save the copy again and Nebula reconciles the receipt instead of writing report (2).md.
// 2. A queued task edits notes.md and asks to save over it. Nebula is exited while the save waits for approval.
//    The resume needs review, and the retried save asks for approval again before anything is written.
// Final queue, journal and on-disk state are checked after each part. No real model runs; the GPU is off.
// Usage: node export-recovery-check.mjs   (set NEBULA_PC_EXECUTABLE for the packaged app)
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { cp, mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { RunJournal } from './run-journal.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('export-recovery'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-export-recovery-')), project = join(profile, 'project');
const filesDir = join(profile, 'output', 'Files');
await mkdir(project, { recursive: true });
await mkdir(filesDir, { recursive: true });
if (process.env.NEBULA_PC_EXECUTABLE)
  await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-markdown'), join(profile, 'addons', 'margin-markdown'), { recursive: true });
const REPORT = '# Report\n\nTotal: 42\n';
const DRAFT = '# Release Notes\n\n- Status: draft\n', DONE = '# Release Notes\n\n- Status: verified\n';
await writeFile(join(project, 'notes.md'), DRAFT, 'utf8');
const tasks = {
  export: 'In Margin Markdown, make a note called report and save a copy as report.md. EXPORT_RECOVERY',
  approval: 'In Margin Markdown, open notes.md, replace "- Status: draft" with "- Status: verified", and save notes.md. APPROVAL_RECOVERY',
  intent: 'In Margin Markdown, make a note and save a copy as intent-report.md. INTENT_RECOVERY',
  torn: 'In Margin Markdown, make a note and save a copy as torn-report.md. TORN_RECOVERY'
};

let stage = 'export', held = null;
const calls = [], toolResults = [];
const step = body => {
  const marker = stage.startsWith('approval') ? 'APPROVAL_RECOVERY' : stage.startsWith('intent') ? 'INTENT_RECOVERY' : stage === 'torn' ? 'TORN_RECOVERY' : 'EXPORT_RECOVERY';
  const start = body.messages.findLastIndex(m => m.role === 'user' && String(m.content).includes(marker));
  const turn = body.messages.slice(start + 1);
  const done = turn.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || []).map(c => c.function.name);
  for (const m of turn.filter(m => m.role === 'tool')) { try { toolResults.push({ stage, name: m.tool_name, ...JSON.parse(m.content) }); } catch {} }
  const has = name => body.tools?.some(t => t.function.name === name);
  const call = (name, args) => ({ tool_calls: [{ function: has(name) ? { name, arguments: args } : { name: 'tool_search', arguments: { query: name } } }] });
  if (done.filter(n => n === 'tool_search').length > 6) return { content: 'The Margin Markdown tools could not be loaded.' };
  if (stage === 'export') {
    if (!done.includes('md_new')) return call('md_new', { name: 'report', text: REPORT });
    if (!done.includes('md_save_copy')) return call('md_save_copy', { name: 'report.md' });
    return null;                                     // hold: the copy is on disk, the run has not finished
  }
  if (stage === 'export resumed') {                  // a model that does not trust the earlier save
    if (!done.includes('md_save_copy')) return call('md_save_copy', { name: 'report.md' });
    return { content: 'Saved a copy as report.md in Files.' };
  }
  if (marker === 'INTENT_RECOVERY' || marker === 'TORN_RECOVERY') {
    const name = marker === 'INTENT_RECOVERY' ? 'intent-report.md' : 'torn-report.md';
    if (stage !== 'intent resumed' && !done.includes('md_new')) return call('md_new', { name: 'report', text: REPORT });
    if (!done.includes('md_save_copy')) return call('md_save_copy', { name });
    return { content: 'Saved a copy as ' + name + ' in Files.' };
  }
  if (!done.includes('md_open')) return call('md_open', { path: 'notes.md' });
  if (!done.includes('md_replace')) return call('md_replace', { find: '- Status: draft', replace: '- Status: verified' });
  if (!done.includes('md_save')) return call('md_save', {});
  return { content: 'Opened notes.md, updated the status line, and saved notes.md.' };
};
const server = createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/chat') {
    const message = step(JSON.parse(raw));
    calls.push(stage + ':' + (message?.tool_calls?.[0]?.function?.name || (message ? 'answer' : 'held')));
    if (!message) { held = stage; return; }
    return res.end(JSON.stringify({ message, done: true, eval_count: 3, prompt_eval_count: 300 }) + '\n');
  }
  res.end(JSON.stringify(req.url === '/api/version' ? { version: '0.40.21' } :
    req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b' }, { name: 'gemma4:e4b-it-q4_K_M' }, { name: 'embeddinggemma' }] } :
    req.url === '/api/ps' ? { models: [] } : req.url === '/api/embed' ? { embeddings: [[1, 0, 0]] } : {}));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.chats[0].folder = project;
state.settings = normalizeSettings({ setupDone: true, pcAssistantEnabled: false, cpuAdvisor: false, ollamaAutoStart: false, comfyAutoStart: false,
  unslothAutoStart: false, preloadModel: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0, numCtx: 8192 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
const journal = new RunJournal(join(profile, 'agent-journal'));
const errors = [], checks = [], pass = name => { checks.push(name); console.log('  ok  ' + name); };
const until = async (probe, what, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await probe(); if (value) return value; await new Promise(r => setTimeout(r, 80)); }
  throw Error('Timed out waiting for ' + what + ' (' + stage + ')');
};

let app, page;
async function launch() {
  app = await electron.launch({
    ...(process.env.NEBULA_PC_EXECUTABLE ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: ['--disable-gpu'] }
      : { args: [resolve('desktop.mjs'), '--disable-gpu'] }),
    timeout: 60000,
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), OLLAMA_HOST: host,
      GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49702' }
  });
  page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.workspace && !!document.querySelector('#prompt'));
}
// Exits only the Electron child this check launched, against its own disposable profile.
async function restart() {
  const closed = app.waitForEvent('close', { timeout: 30000 });
  const exiting = app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await closed;
  await exiting;
  app = null; held = null;
  await launch();
  return until(async () => (await page.evaluate(async () => (await window.workspace.agentJobs('list')).interrupted))?.[0], 'the interrupted run');
}
const jobs = () => page.evaluate(() => window.workspace.agentJobs('list'));
const files = async () => (await readdir(filesDir)).filter(name => name.endsWith('.md')).sort();
const allow = () => page.getByRole('button', { name: 'Allow once', exact: true }).first();

// Interpose only in the disposable child through Playwright. The real editor
// and file writer still run. Production has no forced-exit switch.
async function holdFileWrite(target, torn) {
  await app.evaluate((_electron, { target, torn }) => {
    const fs = process.getBuiltinModule('node:fs/promises');
    const open = fs.open;
    fs.open = async (path, flags, ...args) => {
      const handle = await open(path, flags, ...args);
      if (path !== target || flags !== 'wx') return handle;
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async (bytes, ...options) => {
        await write(torn ? String(bytes).slice(0, 8) : bytes, ...options);
        await handle.sync();
        await new Promise(() => {});
      };
      return handle;
    };
    process.getBuiltinModule('node:module').syncBuiltinESMExports();
  }, { target, torn });
}

try {
  await launch();
  // 1. Export lands, Nebula exits before completion, the resume reconciles instead of saving a second copy.
  await page.evaluate(async task => {
    await window.workspace.agentJobs('enqueue', { task });
    void window.workspace.agentJobs('start');
  }, tasks.export);
  await until(() => held === 'export', 'the run to reach its answer after the save');
  assert.deepEqual(await files(), ['report.md']);
  assert.equal((await readFile(join(filesDir, 'report.md'), 'utf8')).replace(/\r\n/g, '\n'), REPORT);
  const saved = toolResults.find(r => r.name === 'md_save_copy');
  assert.equal(saved?.documentVerified, true, 'host readback verified the copy: ' + JSON.stringify(saved));
  let interrupted = await restart();
  assert.deepEqual(await files(), ['report.md'], 'startup must not replay the save');
  const receipts = (await journal.listInterrupted())[0]?.evidence?.artifactReceipts ?? [];
  assert.deepEqual(receipts.map(r => [r.name, r.path]), [['md_save_copy', join(filesDir, 'report.md')]]);
  assert.equal((await jobs()).items[0].status, 'interrupted');
  stage = 'export resumed';
  await page.evaluate(async ({ id }) => {
    try { await window.workspace.agentJobs('resume', { id }); }
    catch (error) { if (!/Review possible effects/.test(error.message)) throw error; await window.workspace.agentJobs('resume', { id, reviewed: true }); }
  }, { id: interrupted.id });
  await until(async () => (await jobs()).items[0]?.status === 'verified', 'the resumed export to verify');
  assert.deepEqual(await files(), ['report.md'], 'no report (2).md');
  const reconciled = toolResults.find(r => r.stage === 'export resumed' && r.name === 'md_save_copy');
  assert.equal(reconciled?.reconciled, true, JSON.stringify(reconciled));
  assert.equal((await journal.listInterrupted()).length, 0);
  pass('an export that landed before an exit is reconciled on resume: one report.md, run verified, journal clear');
  await page.screenshot({ path: join(out, variant + '-export.png') });

  // 2. Exit while a save waits for approval: resume needs review and the retried save asks again.
  stage = 'approval';
  await page.evaluate(async task => {
    await window.workspace.agentJobs('clearFinished');
    await window.workspace.agentJobs('enqueue', { task });
    void window.workspace.agentJobs('start');
  }, tasks.approval);
  await allow().waitFor({ timeout: 60000 });
  const asked = await journal.listInterrupted().then(() => null);
  void asked;
  interrupted = await restart();
  assert.equal((await readFile(join(project, 'notes.md'), 'utf8')).replace(/\r\n/g, '\n'), DRAFT, 'nothing saved without approval');
  assert.ok(interrupted.pending?.includes('md_save') || (await journal.listInterrupted())[0]?.pendingTools?.includes('md_save'),
    'the save is recorded as a possible effect: ' + JSON.stringify(interrupted));
  await assert.rejects(page.evaluate(id => window.workspace.agentJobs('resume', { id }), interrupted.id), /Review possible effects/);
  stage = 'approval resumed';
  await page.evaluate(id => { void window.workspace.agentJobs('resume', { id, reviewed: true }); }, interrupted.id);
  await allow().waitFor({ timeout: 60000 });
  assert.equal((await readFile(join(project, 'notes.md'), 'utf8')).replace(/\r\n/g, '\n'), DRAFT, 'the retry waits for the fresh approval');
  await allow().click();
  await until(async () => (await jobs()).items[0]?.status === 'verified', 'the resumed save to verify');
  assert.equal((await readFile(join(project, 'notes.md'), 'utf8')).replace(/\r\n/g, '\n'), DONE);
  assert.equal((await journal.listInterrupted()).length, 0);
  assert.deepEqual(await files(), ['report.md']);
  pass('a save interrupted at its approval resumes only after review, asks again, and then saves once');
  await page.screenshot({ path: join(out, variant + '-approval.png') });
  for (const scenario of ['intent', 'torn']) {
    stage = scenario;
    const torn = stage === 'torn';
    const name = torn ? 'torn-report.md' : 'intent-report.md';
    const path = join(filesDir, name);
    await holdFileWrite(path, torn);
    await page.evaluate(async task => {
      await window.workspace.agentJobs('clearFinished');
      await window.workspace.agentJobs('enqueue', { task });
      void window.workspace.agentJobs('start');
    }, tasks[stage]);
    const bytes = torn ? REPORT.slice(0, 8) : REPORT;
    await until(async () => (await readFile(path, 'utf8').catch(() => '')) === bytes, 'the effect before its receipt');
    const row = (await journal.listInterrupted())[0];
    assert.equal(row.intent?.tool, 'md_save_copy');
    assert.equal(row.intent.targets[0].path, path);
    assert.equal(row.intent.targets[0].before.exists, false);
    assert.equal(row.evidence?.artifactReceipts?.length ?? 0, 0);
    interrupted = await restart();
    assert.equal((await jobs()).items[0].status, 'interrupted');
    if (torn) {
      await assert.rejects(page.evaluate(id => window.workspace.agentJobs('resume', { id, reviewed: true }), interrupted.id), /Recovery blocked.*torn-report.md/);
      assert.equal((await jobs()).items[0].status, 'interrupted');
      assert.equal((await journal.load(row.runId)).intent.tool, 'md_save_copy');
      assert.equal(await readFile(path, 'utf8'), bytes);
      pass('torn native export blocks resume and preserves the interrupted queue and intent');
    } else {
      stage = 'intent resumed';
      await page.evaluate(id => window.workspace.agentJobs('resume', { id, reviewed: true }), interrupted.id);
      await until(async () => (await jobs()).items[0]?.status === 'verified', 'the no-receipt export to verify');
      assert.equal((await journal.listInterrupted()).length, 0);
      assert.equal(await readFile(path, 'utf8'), bytes);
      pass('complete native export without a receipt reconciles to one copy and a verified queue');
    }
    assert.deepEqual((await files()).filter(file => file.startsWith(name.slice(0, -3))), [name]);
  }
  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: true, variant, checks, calls, toolResults: toolResults.map(r => ({ stage: r.stage, name: r.name, ok: r.ok, reconciled: r.reconciled, documentVerified: r.documentVerified })) }, null, 2));
  console.log(variant + ' export recovery checks passed (' + checks.length + ')');
} catch (error) {
  console.error({ stage, calls, errors, results: toolResults.map(r => [r.stage, r.name, r.ok, r.reconciled, r.documentVerified, r.error?.slice(0, 200)]) });
  if (page) console.error(JSON.stringify((await page.evaluate(async () => (await window.workspace.recentMetrics()).records).catch(() => [])).slice(-2)
    .map(r => ({ outcome: r.outcome, reason: r.reason, missing: r.missing, status: r.status }))));
  if (page) console.error(await page.evaluate(() => ['job-list', 'job-status', 'chat-state'].map(id => document.getElementById(id)?.textContent.slice(-300))).catch(() => ''));
  process.exitCode = 1;
  throw error;
} finally {
  await app?.close().catch(() => {});
  server.closeAllConnections(); server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
}

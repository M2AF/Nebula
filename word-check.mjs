// End-to-end check of Margin Word in a real Nebula window on an isolated profile (never the user's).
// Source by default; set NEBULA_PC_EXECUTABLE to a packaged Nebula.exe for the shipped build.
import {_electron as electron} from 'playwright';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {cp, mkdtemp, mkdir, writeFile, readFile, readdir, stat, utimes} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('margin-word'); await mkdir(out, {recursive: true});
const profile = await mkdtemp(join(tmpdir(), 'nebula-word-')), workspace = join(profile, 'workspace'), files = join(profile, 'generated', 'Files');
await mkdir(workspace); await mkdir(files, {recursive: true});
const notes = join(workspace, 'notes.md');
await writeFile(notes, '# Meeting notes\n\nSome **bold** points:\n\n- first\n- second\n');
let inference = 0;
const server = createServer(async (req, res) => { for await (const _ of req) {} if (req.url === '/api/chat') inference++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url === '/api/version' ? {version: '0.40.21'} : req.url === '/api/tags' ? {models: [{name: 'gemma4:12b'}]} : req.url === '/api/ps' ? {models: []} : {done: true})); });
await new Promise(r => server.listen(0, '127.0.0.1', r)); const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace(); state.settings = normalizeSettings({pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0}); state.chats[0].folder = workspace;
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
if (process.env.NEBULA_PC_EXECUTABLE) await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-word'), join(profile, 'addons', 'margin-word'), {recursive: true});
const launchEnv = {...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'generated'), OLLAMA_HOST: host};
const launch = () => electron.launch({...(process.env.NEBULA_PC_EXECUTABLE ? {executablePath: process.env.NEBULA_PC_EXECUTABLE, args: []} : {args: [resolve('desktop.mjs')]}), env: launchEnv});
// A second Nebula started by another program (margin_open_in_app): it hands its arguments to the running one and exits.
const secondLaunch = extra => new Promise((done, fail) => {
  const [command, args] = process.env.NEBULA_PC_EXECUTABLE ? [process.env.NEBULA_PC_EXECUTABLE, []] : [createRequire(import.meta.url)('electron'), [resolve('desktop.mjs')]];
  const child = spawn(command, [...args, ...extra], {env: launchEnv, stdio: 'ignore'}); child.on('exit', done); child.on('error', fail);
});
// No upstream branding anywhere in the editor's interface (its automation tree lists every visible control and label).
const upstream = /Discord|ArtCraft|FilmCraft|WordCraft|getartcraft|storytold/;
const errors = [], results = {};
let app;
const ready = page => page.waitForFunction(() => !!window.workspace && document.getElementById('chat-list')?.children.length > 0, null, {timeout: 30000});
// Runs in the editor frame. Playwright passes the <body> element first, so functions taking a value use (_body, value).
const fc = (frame, fn, arg) => frame.locator('body').evaluate(fn, arg);
const waitFor = async (check, label, ms = 60000) => { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) throw Error('Timed out: ' + label); await new Promise(r => setTimeout(r, 250)); } };
// Dialogs are mocked in main: the next open returns `globalThis.wordOpen`, the next save `globalThis.wordSave`.
const mockDialogs = () => app.evaluate(({dialog}) => {
  globalThis.wordDialogs = [];
  dialog.showOpenDialog = async (_w, options) => { globalThis.wordDialogs.push(['open', options.filters?.[0]?.name]); return {filePaths: globalThis.wordOpen || [], canceled: !globalThis.wordOpen}; };
  dialog.showSaveDialog = async (_w, options) => { globalThis.wordDialogs.push(['save', options.defaultPath]); return {filePath: globalThis.wordSave, canceled: !globalThis.wordSave}; };
  dialog.showMessageBoxSync = () => 1;
});
const setDialog = (kind, value) => app.evaluate((_e, [kind, value]) => { globalThis[kind] = value; }, [kind, value]);
const dialogCount = () => app.evaluate(() => globalThis.wordDialogs.length);
const job = frame => fc(frame, () => document.getElementById('job').textContent);

try {
  app = await launch(); const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !(m.location().url.endsWith('/desktop.html') && m.text().startsWith('Applying inline style'))) errors.push('console: ' + m.location().url + ' ' + m.text().slice(0, 140)); });
  await ready(page); await page.setViewportSize({width: 1440, height: 900}); await mockDialogs();
  assert.equal(await page.locator('#toggle-word').evaluate(el => el.hidden), false, 'Word tile is offered');
  await page.locator('#toggle-apps').click();
  await page.locator('#toggle-word img').waitFor(); await page.waitForTimeout(400); await page.screenshot({path: join(out, variant + '-drawer.png')});
  await page.locator('#toggle-word').click();
  const frame = page.frameLocator('#word-frame');
  await frame.locator('.mw-header').waitFor({timeout: 30000});
  const started = Date.now();
  await waitFor(() => fc(frame, () => !document.getElementById('save').disabled && typeof window.wordcraft === 'object' && document.getElementById('doc-name').textContent === 'Start'), 'WordCraft start', 120000);
  results.startMs = Date.now() - started;
  const exec = (command, params = {}) => fc(frame, (_b, [c, p]) => wordcraft.execute(c, p), [command, params]);
  assert.equal(await fc(frame, () => document.getElementById('doc-name').textContent), 'Start', 'starts on the WordCraft start page');
  assert.equal(await page.locator('.work>.section-title').isVisible(), false, 'no duplicate host heading');
  await page.screenshot({path: join(out, variant + '-1440-start.png')});

  // Isolation: no Node, no Nebula bridge, no reach into the host page.
  assert.deepEqual(await fc(frame, () => ({node: typeof require, workspace: typeof window.workspace})), {node: 'undefined', workspace: 'undefined'});
  await assert.rejects(fc(frame, () => parent.document.title));

  // Write through the agent bridge, as main sends it.
  const agent = (op, args = {}) => page.evaluate(([op, args]) => new Promise((resolve, reject) => {
    const frame = document.getElementById('word-frame'), requestId = 'check-' + Math.random();
    const listen = event => {
      if (event.source !== frame.contentWindow || event.data?.type !== 'agent-reply' || event.data.requestId !== requestId) return;
      removeEventListener('message', listen);
      if (event.data.error) reject(Error(event.data.error)); else { const v = event.data.value; resolve(v?.bytes ? {...v, bytes: [...v.bytes.slice(0, 4)], size: v.bytes.length} : v); }
    };
    addEventListener('message', listen);
    frame.contentWindow.postMessage({nebulaWord: true, type: 'agent', requestId, op, args}, 'nebula-word://app');
  }), [op, args]);
  const found = await agent('commands', {query: 'style apply'});
  results.commands = {total: found.total, styles: found.commands.map(c => c.id + ' ' + c.params).slice(0, 4)};

  // The MCP server's catalog (skills/margin-word/commands.json) must match the editor; UPDATE_CATALOG=1 rewrites it.
  const live = (await agent('commands', {query: '', limit: 100000})).commands.map(c => ({id: c.id, label: c.label, menu: c.location, params: c.params}));
  const catalogFile = resolve('skills/margin-word/commands.json');
  if (process.env.UPDATE_CATALOG) await writeFile(catalogFile, JSON.stringify(live, null, 1) + '\n');
  else assert.deepEqual(JSON.parse(await readFile(catalogFile, 'utf8')).map(c => c.id), live.map(c => c.id), 'commands.json is current (run with UPDATE_CATALOG=1)');
  assert.ok(!live.some(c => upstream.test(c.label + ' ' + c.params)), 'no upstream names in the command catalog');
  results.catalog = live.length;
  assert.doesNotMatch(JSON.stringify(await fc(frame, () => wordcraft.uiInspect())).replace(/"showDiscord":(true|false)/g, ""), upstream, 'no upstream branding in the interface');
  console.log('commands:', JSON.stringify(results.commands));
  // With no document open, the agent's first call makes a blank one.
  await agent('run', {command: 'text.insert', params: {text: 'Quarterly report\nRevenue grew in every region.\nNext steps follow.', paragraphs: true}});
  await agent('run', {command: 'caret.docStart', params: {}});
  const styled = await agent('run', {command: 'para.style', params: {style: 'Heading1'}}).then(() => true, error => String(error.message));
  let s = await agent('state');
  results.state = {words: s.active.words, blocks: s.blocks.map(b => b.style + ':' + b.text), styled};
  console.log('state:', JSON.stringify(results.state));
  assert.equal(s.blocks.length, 3); assert.equal(s.blocks[1].text, 'Revenue grew in every region.');
  assert.deepEqual(s.blocks.map(b => b.style), ['Heading1', 'Normal', 'Normal'], 'heading on the first paragraph only: ' + styled);
  assert.match((await agent('read')).text, /Quarterly report\s+Revenue grew/);
  assert.deepEqual((await agent('view')).bytes, [137, 80, 78, 71]);

  // First Save: WordCraft hands it over as a Save As; the (mocked) dialog says where. The header follows the name.
  const docx = join(files, 'Report.docx'); await setDialog('wordSave', docx);
  await frame.locator('#save').click();
  await waitFor(async () => /^Saved Report\.docx/.test(await job(frame)), 'first save');
  assert.equal((await readFile(docx)).subarray(0, 2).toString(), 'PK');
  await waitFor(() => fc(frame, () => document.getElementById('doc-name').textContent === 'Report' && document.getElementById('dirty-dot').hidden), 'header shows the saved name');
  // Second Save goes straight back over the file, no dialog.
  const dialogsBefore = await dialogCount(), sizeBefore = (await stat(docx)).size;
  await exec('caret.docEnd'); await exec('text.insert', {text: ' Appendix attached.'});
  await frame.locator('#save').click();
  await waitFor(async () => (await stat(docx)).size !== sizeBefore, 'save in place');
  assert.equal(await dialogCount(), dialogsBefore, 'saved without a dialog');
  results.saves = {first: sizeBefore, second: (await stat(docx)).size};

  // PDF from the header.
  const pdf = join(files, 'Report.pdf'); await setDialog('wordSave', pdf);
  await frame.locator('#pdf').click();
  await waitFor(async () => /^Exported Report\.pdf/.test(await job(frame)), 'pdf export');
  assert.equal((await readFile(pdf)).subarray(0, 5).toString(), '%PDF-');
  results.pdf = (await stat(pdf)).size;

  // Open a Markdown file from disk: a new window; the Word document stays open.
  await setDialog('wordOpen', [notes]);
  await frame.locator('#open').click();
  await waitFor(() => fc(frame, () => document.getElementById('doc-name').textContent === 'notes'), 'open notes.md');
  const docs = (await exec('view.switchWindows')).documents;
  assert.deepEqual(docs.map(d => d.title), ['Report', 'notes']);
  s = await agent('state');
  assert.equal(s.blocks[0].style, 'Heading1'); assert.equal(s.blocks[0].text, 'Meeting notes');
  await new Promise(r => setTimeout(r, 1200));
  await page.screenshot({path: join(out, variant + '-1440-notes.png')});

  // Agent copy in another format: bytes come back through the bridge, nothing is offered to the user.
  const dialogsNow = await dialogCount();
  const odt = await agent('copy', {format: 'odt'});
  assert.equal(odt.name, 'notes.odt'); assert.deepEqual(odt.bytes.slice(0, 2), [80, 75]);
  assert.equal(await dialogCount(), dialogsNow);

  // The Word file changed outside Nebula: Save keeps both versions by asking where this one goes.
  await exec('view.switchWindows', {id: docs[0].id});
  await waitFor(() => fc(frame, () => document.getElementById('doc-name').textContent === 'Report'), 'switch back');
  await utimes(docx, new Date(), new Date(Date.now() + 60000));
  await exec('text.insert', {text: ' Edited again.'});
  const conflict = join(files, 'Report (kept).docx'); await setDialog('wordSave', conflict);
  await frame.locator('#save').click();
  await waitFor(async () => /^Saved Report \(kept\)\.docx/.test(await job(frame)), 'conflict save');
  assert.equal((await readFile(conflict)).subarray(0, 2).toString(), 'PK');

  // A cancelled Save leaves the document marked unsaved.
  await exec('text.insert', {text: ' More.'}); await setDialog('wordSave', null);
  await utimes(conflict, new Date(), new Date(Date.now() + 120000));
  await frame.locator('#save').click();
  await waitFor(async () => /^Not saved/.test(await job(frame)), 'cancelled save');
  assert.equal(await fc(frame, () => document.getElementById('dirty-dot').hidden), false);

  // Another program opens a document: a second launch with --open-word hands it to this Nebula.
  const external = join(workspace, 'external.md'); await writeFile(external, '# From outside\n\nOpened by a second launch.\n');
  await secondLaunch(['--open-word', external]);
  await waitFor(() => fc(frame, () => document.getElementById('doc-name').textContent === 'external'), 'open from the command line');
  results.commandLine = (await agent('state')).blocks[0];
  assert.equal(results.commandLine.text, 'From outside');

  // Narrow pane: header buttons collapse to icons.
  await page.setViewportSize({width: 930, height: 800}); await new Promise(r => setTimeout(r, 1000));
  await page.screenshot({path: join(out, variant + '-930.png')});
  await page.setViewportSize({width: 1440, height: 900}); await new Promise(r => setTimeout(r, 1000));
  await page.screenshot({path: join(out, variant + '-1440-final.png')});

  results.dialogs = await app.evaluate(() => globalThis.wordDialogs);
  assert.deepEqual(errors, []); assert.equal(inference, 0);
  assert.deepEqual((await readdir(files)).filter(n => n.endsWith('.tmp')), []);
  Object.assign(results, {ok: true, variant, profile, errors, inference});
  await writeFile(join(out, variant + '.json'), JSON.stringify(results, null, 2));
  console.log(variant + ' margin word check passed');
} catch (error) {
  results.error = String(error?.stack || error); results.errors = errors;
  await writeFile(join(out, variant + '-failed.json'), JSON.stringify(results, null, 2));
  try { const page = await app?.firstWindow(); await page?.screenshot({path: join(out, variant + '-failed.png')}); } catch {}
  throw error;
} finally { await app?.close().catch(() => {}); server.close(); }

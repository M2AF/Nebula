// End-to-end check of Margin Videoshoot in a real Nebula window on an isolated profile (never the user's).
// Source by default; set NEBULA_PC_EXECUTABLE to a packaged Nebula.exe for the shipped build.
// Needs ffmpeg on PATH to make the test clip (the export check then also runs the FFmpeg MP4 step).
import {_electron as electron} from 'playwright';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {cp, mkdtemp, mkdir, writeFile, readFile, readdir} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('margin-video'); await mkdir(out, {recursive: true});
const profile = await mkdtemp(join(tmpdir(), 'nebula-video-')), workspace = join(profile, 'workspace'), files = join(profile, 'generated', 'Files');
await mkdir(workspace); await mkdir(files, {recursive: true});
const clip = join(workspace, 'bars.mp4');
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '3',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
let inference = 0;
const server = createServer(async (req, res) => { for await (const _ of req) {} if (req.url === '/api/chat') inference++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url === '/api/version' ? {version: '0.40.21'} : req.url === '/api/tags' ? {models: [{name: 'gemma4:12b'}]} : req.url === '/api/ps' ? {models: []} : {done: true})); });
await new Promise(r => server.listen(0, '127.0.0.1', r)); const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace(); state.settings = normalizeSettings({pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0}); state.chats[0].folder = workspace;
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
if (process.env.NEBULA_PC_EXECUTABLE) await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-video'), join(profile, 'addons', 'margin-video'), {recursive: true});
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
// Dialogs are mocked in main: the next open returns `globalThis.videoOpen`, the next save `globalThis.videoSave`.
const mockDialogs = () => app.evaluate(({dialog}) => {
  globalThis.videoDialogs = [];
  dialog.showOpenDialog = async (_w, options) => { globalThis.videoDialogs.push(['open', options.filters?.[0]?.name]); return {filePaths: globalThis.videoOpen || [], canceled: !globalThis.videoOpen}; };
  dialog.showSaveDialog = async (_w, options) => { globalThis.videoDialogs.push(['save', options.defaultPath]); return {filePath: globalThis.videoSave, canceled: !globalThis.videoSave}; };
  dialog.showMessageBoxSync = () => 1;
});
const setDialog = (kind, value) => app.evaluate((_e, [kind, value]) => { globalThis[kind] = value; }, [kind, value]);

try {
  app = await launch(); const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !(m.location().url.endsWith('/desktop.html') && m.text().startsWith('Applying inline style'))) errors.push('console: ' + m.location().url + ' ' + m.text().slice(0, 140)); });
  await ready(page); await page.setViewportSize({width: 1440, height: 900}); await mockDialogs();
  assert.equal(await page.locator('#toggle-video').evaluate(el => el.hidden), false, 'Video tile is offered');
  await page.locator('#toggle-apps').click();
  await page.locator('#toggle-video img').waitFor(); await page.waitForTimeout(400); await page.screenshot({path: join(out, variant + '-drawer.png')});
  await page.locator('#toggle-video').click();
  const frame = page.frameLocator('#video-frame');
  await frame.locator('.mv-header').waitFor({timeout: 30000});
  await waitFor(() => fc(frame, () => !document.getElementById('import').disabled && typeof window.filmcraft === 'object'), 'FilmCraft start', 90000);
  results.info = await fc(frame, () => filmcraft.info());
  console.log('FilmCraft:', results.info.backend, results.info.compositor, 'startup', Math.round(results.info.startupMs), 'ms');
  assert.equal(await page.locator('.work>.section-title').isVisible(), false, 'no duplicate host heading');
  assert.equal(await frame.locator('.mv-header').count(), 1);
  await page.screenshot({path: join(out, variant + '-1440-start.png')});

  // Isolation: no Node, no Nebula bridge, no reach into the host page.
  assert.deepEqual(await fc(frame, () => ({node: typeof require, workspace: typeof window.workspace})), {node: 'undefined', workspace: 'undefined'});
  await assert.rejects(fc(frame, () => parent.document.title));

  // Import through the native dialog: the frame reads the clip from a nebula-video:// media URL.
  await setDialog('videoOpen', [clip]);
  await frame.locator('#import').click();
  const imported = await waitFor(() => fc(frame, async () => (await filmcraft.execute('project.inspect', {})).root.children.find(c => c.name === 'bars.mp4')), 'import');
  results.imported = imported;
  results.newSequence = await fc(frame, (_body, item) => filmcraft.execute('file.newSequence', {name: 'Check cut', fromItem: item}), imported.item);
  await waitFor(() => fc(frame, async () => (await filmcraft.execute('project.inspect', {})).activeSequence != null), 'sequence');
  results.sequence = JSON.stringify(await fc(frame, () => filmcraft.execute('sequence.inspect', {}))).slice(0, 1500);
  console.log('new sequence:', JSON.stringify(results.newSequence), results.sequence.slice(0, 600));
  await new Promise(r => setTimeout(r, 1500));
  await page.screenshot({path: join(out, variant + '-1440-sequence.png')});

  // Agent ops through the frame bridge, as main sends them.
  const agent = (op, args = {}) => page.evaluate(([op, args]) => new Promise((resolve, reject) => {
    const frame = document.getElementById('video-frame'), requestId = 'check-' + Math.random();
    const listen = event => {
      if (event.source !== frame.contentWindow || event.data?.type !== 'agent-reply' || event.data.requestId !== requestId) return;
      removeEventListener('message', listen);
      if (event.data.error) reject(Error(event.data.error)); else { const v = event.data.value; resolve(v?.bytes ? {...v, bytes: [...v.bytes.slice(0, 4)], size: v.bytes.length} : v); }
    };
    addEventListener('message', listen);
    frame.contentWindow.postMessage({nebulaVideo: true, type: 'agent', requestId, op, args}, 'nebula-video://app');
  }), [op, args]);
  const s = await agent('state');
  assert.ok(s.sequence?.video?.[0]?.items?.length >= 1, 'the clip is on the timeline'); assert.equal(s.project.dirty, true);
  const found = await agent('commands', {query: 'razor'}); assert.ok(found.commands.some(c => c.id === 'timeline.razor'));

  // The MCP server's catalog (skills/margin-video/commands.json) must match the editor; UPDATE_CATALOG=1 rewrites it.
  const live = (await agent('commands', {query: '', limit: 100000})).commands.map(c => ({id: c.id, label: c.label, menu: c.menu, params: c.params}));
  const catalogFile = resolve('skills/margin-video/commands.json');
  if (process.env.UPDATE_CATALOG) await writeFile(catalogFile, JSON.stringify(live, null, 1) + '\n');
  else assert.deepEqual(JSON.parse(await readFile(catalogFile, 'utf8')).map(c => c.id), live.map(c => c.id), 'commands.json is current (run with UPDATE_CATALOG=1)');
  assert.ok(!live.some(c => upstream.test(c.label + ' ' + c.params)), 'no upstream names in the command catalog');
  results.catalog = live.length;
  assert.doesNotMatch(JSON.stringify(await fc(frame, () => filmcraft.uiInspect())), upstream, 'no upstream branding in the interface');
  const view = await agent('view'); assert.deepEqual(view.bytes, [137, 80, 78, 71]);
  await agent('run', {command: 'playhead.set', params: {seconds: 1.5}}).catch(() => agent('run', {command: 'playhead.set', params: {frame: 45}}));
  results.agent = {tracks: s.sequence.video.length, commands: found.total};

  // Export MP4 from the header: FilmCraft renders, main makes the MP4 where the (mocked) dialog says.
  const mp4 = join(files, 'check-export.mp4'); await setDialog('videoSave', mp4);
  await frame.locator('#export').click();
  await waitFor(() => fc(frame, () => /^Exported|Export cancelled|failed|could not|Install/i.test(document.getElementById('job').textContent) && document.getElementById('job').textContent), 'export', 300000);
  const job = await fc(frame, () => document.getElementById('job').textContent);
  assert.match(job, /^Exported check-export\.mp4/, job);
  const mp4Bytes = await readFile(mp4);
  assert.equal(mp4Bytes.subarray(4, 8).toString(), 'ftyp', 'a real MP4');
  results.export = {bytes: mp4Bytes.length, probe: execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', mp4]).toString().trim().split(/\r?\n/)};
  console.log('export:', JSON.stringify(results.export));
  assert.ok(results.export.probe.some(line => line.startsWith('h264,640,360')));

  // Save the project (Ctrl+S path: FilmCraft hands the file to Nebula; a new project asks where).
  const project = join(files, 'Check.fcproj'); await setDialog('videoSave', project);
  await frame.locator('#save').click();
  await waitFor(() => fc(frame, () => /^Saved/.test(document.getElementById('job').textContent)), 'save');
  const saved = JSON.parse(await readFile(project, 'utf8'));
  assert.equal(saved.format, 'filmcraft.project');
  assert.equal(await fc(frame, () => document.getElementById('dirty-dot').hidden), true, 'saved state shown');

  // Reopen it: the clip this computer gave Margin Videoshoot comes back online with no duplicate in the bin.
  await setDialog('videoOpen', [project]);
  await frame.locator('#open').click();
  await waitFor(() => fc(frame, () => /reconnected|offline/i.test(document.getElementById('job').textContent) || null), 'reopen', 60000).catch(() => null);
  const after = await fc(frame, async () => ({missing: (await filmcraft.execute('media.findMissing', {})).missing.length,
    clips: (await filmcraft.execute('project.inspect', {})).root.children.filter(c => c.name === 'bars.mp4').length}));
  assert.deepEqual(after, {missing: 0, clips: 1});
  results.reopen = after;

  // Another program opens a clip: a second launch with --open-video imports it into the open project.
  // (A new file: the editor keeps one bin item per file, so importing bars.mp4 again adds nothing.)
  const extra = join(workspace, 'tone.wav');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=660', '-t', '2', extra]);
  const mainLog = []; app.process().stdout?.on('data', d => mainLog.push(String(d))); app.process().stderr?.on('data', d => mainLog.push(String(d)));
  await app.evaluate(({app}) => { globalThis.secondArgs = []; app.on('second-instance', (_e, argv) => globalThis.secondArgs.push(argv)); });
  const exitCode = await secondLaunch(['--open-video', extra]);
  await waitFor(() => fc(frame, async () => (await filmcraft.execute('project.inspect', {})).root.children.some(c => c.name === 'tone.wav')), 'import from the command line')
    .catch(async error => { throw Error(error.message + ' | second exit ' + exitCode + ' | argv ' + JSON.stringify(await app.evaluate(() => globalThis.secondArgs)) + ' | main ' + mainLog.join('').slice(-1500)); });
  results.commandLine = true;

  // Narrow pane: header buttons collapse to icons.
  await page.setViewportSize({width: 930, height: 800}); await new Promise(r => setTimeout(r, 800));
  await page.screenshot({path: join(out, variant + '-930.png')});
  await page.setViewportSize({width: 1440, height: 900}); await new Promise(r => setTimeout(r, 800));
  await page.screenshot({path: join(out, variant + '-1440-final.png')});

  results.dialogs = await app.evaluate(() => globalThis.videoDialogs);
  assert.deepEqual(errors, []); assert.equal(inference, 0);
  assert.deepEqual((await readdir(files)).filter(n => n.endsWith('.tmp')), []);
  Object.assign(results, {ok: true, variant, profile, errors, inference});
  await writeFile(join(out, variant + '.json'), JSON.stringify(results, null, 2));
  console.log(variant + ' margin video check passed');
} catch (error) {
  results.error = String(error?.stack || error); results.errors = errors;
  await writeFile(join(out, variant + '-failed.json'), JSON.stringify(results, null, 2));
  try { const page = await app?.firstWindow(); await page?.screenshot({path: join(out, variant + '-failed.png')}); } catch {}
  throw error;
} finally { await app?.close().catch(() => {}); server.close(); }

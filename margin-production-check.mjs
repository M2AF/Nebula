// End-to-end production check for the Margin Videoshoot and Margin Word skills: builds a finished video (two clips, a
// cross dissolve, a title, music with gain and a fade, MP4 export) and a finished document (title, table of contents,
// headings, lists, a table, a picture, a footnote, header and page numbers, .docx and .pdf) through the same editor
// bridge Gemma's video_command and word_command tools use, following the recipes in skills/margin-video and
// skills/margin-word. Runs in a real Nebula window on an isolated profile (never the user's). Needs ffmpeg on PATH.
// Source by default; set NEBULA_PC_EXECUTABLE to a packaged Nebula.exe for the shipped build.
import {_electron as electron} from 'playwright';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {cp, mkdtemp, mkdir, writeFile, readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import {runMediaMcpTool} from './margin-mcp-media.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('margin-production'); await mkdir(out, {recursive: true});
const profile = await mkdtemp(join(tmpdir(), 'nebula-production-')), workspace = join(profile, 'workspace'), files = join(profile, 'generated', 'Files');
await mkdir(workspace); await mkdir(files, {recursive: true});
const ffmpeg = args => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args]);
const intro = join(workspace, 'intro.mp4'), outro = join(workspace, 'outro.mp4'), music = join(workspace, 'music.wav'), picture = join(workspace, 'chart.png');
ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', intro]);
ffmpeg(['-f', 'lavfi', '-i', 'smptehdbars=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=550', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', outro]);
ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '10', music]);
ffmpeg(['-f', 'lavfi', '-i', 'mandelbrot=size=480x270', '-frames:v', '1', picture]);

const server = createServer(async (req, res) => { for await (const _ of req) {} res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url === '/api/version' ? {version: '0.40.21'} : req.url === '/api/tags' ? {models: [{name: 'gemma4:12b'}]} : req.url === '/api/ps' ? {models: []} : {done: true})); });
await new Promise(r => server.listen(0, '127.0.0.1', r)); const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace(); state.settings = normalizeSettings({pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0}); state.chats[0].folder = workspace;
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
if (process.env.NEBULA_PC_EXECUTABLE) for (const id of ['margin-video', 'margin-word']) await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', id), join(profile, 'addons', id), {recursive: true});
const env = {...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'generated'), OLLAMA_HOST: host};
const app = await electron.launch({...(process.env.NEBULA_PC_EXECUTABLE ? {executablePath: process.env.NEBULA_PC_EXECUTABLE, args: []} : {args: [resolve('desktop.mjs')]}), env});
const results = {variant, profile}, errors = [];
const fc = (frame, fn, arg) => frame.locator('body').evaluate(fn, arg);
const waitFor = async (check, label, ms = 60000) => { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) throw Error('Timed out: ' + label); await new Promise(r => setTimeout(r, 250)); } };
const setDialog = (kind, value) => app.evaluate((_e, [kind, value]) => { globalThis[kind] = value; }, [kind, value]);
await app.evaluate(({dialog}) => {
  dialog.showOpenDialog = async () => { const paths = globalThis.videoOpen || globalThis.wordOpen; return {filePaths: paths || [], canceled: !paths}; };
  dialog.showSaveDialog = async () => { const path = globalThis.videoSave || globalThis.wordSave; return {filePath: path, canceled: !path}; };
  dialog.showMessageBoxSync = () => 1;
});
// The editor bridge, exactly as main's videoAgent / wordAgent send it (Gemma's video_command and word_command).
const bridge = (page, frameId, flag, origin) => (op, args = {}) => page.evaluate(([frameId, flag, origin, op, args]) => new Promise((resolve, reject) => {
  const frame = document.getElementById(frameId), requestId = 'production-' + Math.random();
  const listen = event => {
    if (event.source !== frame.contentWindow || event.data?.type !== 'agent-reply' || event.data.requestId !== requestId) return;
    removeEventListener('message', listen);
    if (event.data.error) reject(Error(event.data.error)); else { const v = event.data.value; resolve(v?.bytes ? {...v, bytes: undefined, size: v.bytes.length} : v); }
  };
  addEventListener('message', listen);
  frame.contentWindow.postMessage({[flag]: true, type: 'agent', requestId, op, args}, origin);
}), [frameId, flag, origin, op, args]);

try {
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.workspace && document.getElementById('chat-list')?.children.length > 0, null, {timeout: 30000});
  await page.setViewportSize({width: 1600, height: 1000});

  // ---- Video: two clips with a cross dissolve, a title over the intro, music under both with a fade out ----
  await page.locator('#toggle-apps').click(); await page.locator('#toggle-video').click();
  const vf = page.frameLocator('#video-frame');
  await waitFor(() => fc(vf, () => !document.getElementById('import').disabled && typeof window.filmcraft === 'object'), 'video editor start', 120000);
  const video = bridge(page, 'video-frame', 'nebulaVideo', 'nebula-video://app'), run = (command, params = {}) => video('run', {command, params});
  await setDialog('videoOpen', [intro, outro, music]);
  await vf.locator('#import').click(); await setDialog('videoOpen', null);
  const bin = await waitFor(async () => { const s = await video('state'); const items = s.project?.items || s.items || (await run('project.inspect')).root.children; return items.filter(i => /^(intro|outro|music)\./.test(i.name)).length === 3 && items; }, 'import three files');
  const item = name => bin.find(i => i.name === name).item ?? bin.find(i => i.name === name).id;
  results.sequence = await run('file.newSequence', {name: 'Production', fromItem: item('intro.mp4')});
  results.placeOutro = await run('timeline.place', {item: item('outro.mp4'), track: 'V1', seconds: 4});
  results.placeMusic = await run('timeline.place', {item: item('music.wav'), track: 'A2', seconds: 0, duration: {seconds: 8}});
  // sequence.inspect: video[] / audio[] tracks ("Video 1", "Audio 2"), each with items[] whose `clip` is the clip id.
  let seq = await run('sequence.inspect');
  const clips = (kind, n) => seq[kind][n - 1].items;
  results.tracks = {V1: clips('video', 1).map(c => c.name), A2: clips('audio', 2).map(c => c.name)};
  assert.deepEqual(results.tracks, {V1: ['intro.mp4', 'outro.mp4'], A2: ['music.wav']});
  const second = clips('video', 1)[1].clip, secondSound = clips('audio', 1)[1].clip, song = clips('audio', 2)[0].clip;
  // A transition on the cut: the second clip's in edge, centred on the cut.
  results.dissolve = await run('sequence.applyVideoTransition', {clip: second, effect: 'cross_dissolve', frames: 20, edge: 'in', align: 'center'});
  results.audioCrossfade = await run('sequence.applyAudioTransition', {clip: secondSound, effect: 'constant_power', frames: 20, edge: 'in', align: 'center'});
  // A title on the next free video track for its first 3 seconds, then styled.
  results.title = await run('graphics.newText', {text: 'Margin Videoshoot', seconds: 3, size: 110, position: [640, 380], time: 0});
  results.titleStyle = await run('graphics.set', {clip: results.title.clip, props: {align: 'center', fill_color: '#ffffff', shadow: true}});
  // Music 12 dB down, fading out over the last 1.5 seconds.
  results.gain = await run('clip.audioGain', {clips: [song], mode: 'set', db: -12});
  results.fadeOut = await run('sequence.applyAudioTransition', {clip: song, effect: 'constant_power', frames: 45, edge: 'out'});
  seq = await run('sequence.inspect');
  await writeFile(join(out, 'video-sequence.json'), JSON.stringify(seq, null, 1));
  const v1 = seq.video[0], a1 = seq.audio[0], a2 = seq.audio[1];
  assert.ok(v1.transitions.some(t => t.effect === 'cross_dissolve' && t.from === clips('video', 1)[0].clip && t.to === second), 'dissolve between the two clips: ' + JSON.stringify(v1.transitions));
  assert.ok(a1.transitions.some(t => t.from != null && t.to === secondSound), 'audio crossfade on the cut');
  assert.ok(a2.transitions.some(t => t.from === song && t.to == null), 'music fades out');
  assert.equal(a2.items[0].gainDb, -12);
  assert.equal(seq.video[1].items[0].name, 'Margin Videoshoot');
  await run('playhead.set', {seconds: 1}); await new Promise(r => setTimeout(r, 1500));
  await page.screenshot({path: join(out, variant + '-video.png')});
  const mp4 = join(files, 'Production.mp4'); await setDialog('videoSave', mp4);
  await vf.locator('#export').click();
  const job = await waitFor(() => fc(vf, () => /^Exported|failed|could not|Install/i.test(document.getElementById('job').textContent) && document.getElementById('job').textContent), 'export', 600000);
  await setDialog('videoSave', null);
  assert.match(job, /^Exported Production\.mp4/, job);
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', mp4]).toString());
  results.export = probe;
  assert.ok(Math.abs(Number(probe.format.duration) - 8) < 0.2, 'eight seconds: ' + probe.format.duration);
  assert.deepEqual(probe.streams.map(st => st.codec_name).sort(), ['aac', 'h264']);
  for (const [name, at] of [['title', 1], ['dissolve', 3.85], ['outro', 6]]) ffmpeg(['-ss', String(at), '-i', mp4, '-frames:v', '1', join(out, `frame-${name}.png`)]);
  console.log('video:', JSON.stringify({tracks: results.tracks, export: probe.format.duration, streams: probe.streams.map(s => s.codec_name)}));

  // ---- Word: a complete report ----
  await page.locator('#toggle-apps').click(); await page.locator('#toggle-word').click();
  const wf = page.frameLocator('#word-frame');
  await waitFor(() => fc(wf, () => !document.getElementById('save').disabled && typeof window.wordcraft === 'object'), 'word start', 120000);
  const word = bridge(page, 'word-frame', 'nebulaWord', 'nebula-word://app'), w = (command, params = {}) => word('run', {command, params});
  // Each paragraph: type it, style it, then text.newParagraph. Table cells: text.tab moves to the next cell. A footnote
  // moves the caret into the note, so footnotes go in last: edit.find selects the phrase, caret.right goes to its end.
  const tableStyle = (await w('styles.list')).styles?.map?.(st => st.name ?? st).find(name => /^Grid Table 4/.test(name)) ?? 'Table Grid';
  const para = (text, style) => [['text.insert', {text}], ['para.style', {style}], ['text.newParagraph']];
  const steps = [
    ...para('Annual Report 2026', 'Title'), ...para('Prepared by the Nebula team', 'Subtitle'),
    ['references.toc', {levels: 2, title: 'Contents'}], ['caret.docEnd'],
    ['text.insert', {text: 'Overview'}], ['para.style', {style: 'Heading1'}], ['para.pageBreakBefore', {value: true}], ['text.newParagraph'], ['para.pageBreakBefore', {value: false}],
    ['para.style', {style: 'Normal'}], ['text.insert', {text: 'Revenue grew in every region this year.'}],
    ['text.newParagraph'],
    ...para('Highlights', 'Heading2'),
    ['para.style', {style: 'Normal'}], ['para.bullets', {}],
    ['text.insert', {text: 'New offices opened'}], ['text.newParagraph'], ['text.insert', {text: 'Customer count doubled'}], ['text.newParagraph'],
    ['text.insert', {text: 'Costs fell'}], ['text.newParagraph'], ['para.bullets', {off: true}],
    ...para('Results by region', 'Heading1'), ['para.style', {style: 'Normal'}],
    ['insert.table', {rows: 3, cols: 3, style: tableStyle}],
    ...['Region', '2025', '2026', 'North', '1.2m', '1.5m', 'South', '0.9m'].flatMap(text => [['text.insert', {text}], ['text.tab']]), ['text.insert', {text: '1.1m'}],
    ['caret.docEnd'], ['text.newParagraph'],
    ['insert.picture', {data: (await readFile(picture)).toString('base64'), width: 320, alt: 'Revenue chart'}],
    ['insert.header', {text: 'Annual Report 2026'}], ['insert.closeHeader'],
    ['insert.pageNumber', {position: 'bottom', align: 'center'}], ['insert.closeHeader'],
    ['references.updateToc'],
    ['edit.find', {text: 'in every region this year.'}], ['caret.right'], ['references.footnote', {text: 'Figures are unaudited.'}]
  ];
  results.word = [];
  for (const [command, params] of steps) {
    try { await w(command, params); results.word.push(command); }
    catch (error) { results.word.push(command + ' FAILED: ' + error.message); console.log('word', command, 'failed:', error.message); }
  }
  assert.deepEqual(results.word.filter(step => /FAILED/.test(step)), []);
  const doc = await word('state');
  await writeFile(join(out, 'word-state.json'), JSON.stringify(doc, null, 1));
  await new Promise(r => setTimeout(r, 1500)); await page.screenshot({path: join(out, variant + '-word.png')});
  const docx = join(files, 'Annual Report.docx'); await setDialog('wordSave', docx);
  await wf.locator('#save').click();
  await waitFor(async () => /^Saved Annual Report\.docx/.test(await fc(wf, () => document.getElementById('job').textContent)), 'save docx');
  const pdf = join(files, 'Annual Report.pdf'); await setDialog('wordSave', pdf);
  await wf.locator('#pdf').click();
  await waitFor(async () => /^Exported Annual Report\.pdf/.test(await fc(wf, () => document.getElementById('job').textContent)), 'export pdf');
  results.docx = await runMediaMcpTool('margin_word_read', {path: docx});
  results.pdfPages = ((await readFile(pdf, 'latin1')).match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
  assert.equal(results.pdfPages, 2, 'title and contents on page 1, the rest on page 2');
  const outline = results.docx.outline.map(h => h.style + ':' + h.text.trim());
  assert.deepEqual(outline, ['Title:Annual Report 2026', 'Subtitle:Prepared by the Nebula team', 'Heading1:Overview', 'Heading2:Highlights', 'Heading1:Results by region']);
  assert.deepEqual([results.docx.tables, results.docx.pictures, results.docx.footnotes, results.docx.tableOfContents], [1, 1, 1, true]);
  assert.ok(results.docx.headers >= 1 && results.docx.footers >= 1);
  assert.equal(results.docx.paragraphs.filter(p => p.style === 'ListParagraph' || /^(New offices|Customer count|Costs fell)/.test(p.text)).length >= 3, true);
  console.log('word:', JSON.stringify({outline: results.docx.outline, tables: results.docx.tables, pictures: results.docx.pictures, footnotes: results.docx.footnotes, headers: results.docx.headers, footers: results.docx.footers, toc: results.docx.tableOfContents}));
  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify(results, null, 2));
  console.log(variant + ' production check finished');
} catch (error) {
  results.error = String(error?.stack || error); results.errors = errors;
  await writeFile(join(out, variant + '-failed.json'), JSON.stringify(results, null, 2));
  try { await (await app.firstWindow()).screenshot({path: join(out, variant + '-failed.png')}); } catch {}
  throw error;
} finally { await app.close().catch(() => {}); server.close(); }

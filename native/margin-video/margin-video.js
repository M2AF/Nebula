// Margin Videoshoot: FilmCraft's editor (storytold/filmcraft web build) in page host mode, inside the Margin header.
// FilmCraft hands every file it would download (project saves, exports) to this page as a `filmcraft:save` event, and
// opens what this page sends with `filmcraft:open`. This page relays those to Nebula by postMessage; Nebula's main
// process owns every dialog and every disk write. Media is fetched from nebula-video://app/media/<token> URLs that
// main issues only for files the user picked or the agent was allowed to open.
import init, {start} from './filmcraft_web.js';
import {icon} from './icons.js';

const $ = id => document.getElementById(id);
const canvas = $('filmcraft_canvas');
const EXPORT_PATH = '/exports/margin-export.mov';
let ready = false, dirty = false, project = {token: null, name: ''}, busy = null, nextId = 1;
// Files Margin Videoshoot writes inside FilmCraft for itself (exports, recovery and agent copies) are read back from FilmCraft's
// file table; if FilmCraft also offers them as a save, that offer is ignored instead of opening a dialog.
const internal = new Set(['margin-export.mov', 'margin-recovery.fcproj', 'margin-agent-copy.fcproj']);
const pending = new Map();

function post(data, transfer) { window.parent.postMessage({marginVideo: true, ...data}, '*', transfer); }
/** Ask Nebula (the panel host, then main) to do something; resolves with its reply. */
function request(action, data = {}, transfer) {
  const id = String(nextId++);
  return new Promise((resolve, reject) => { pending.set(id, {resolve, reject}); post({type: 'request', id, action, ...data}, transfer); });
}
const setJob = (text, error = false) => { $('job').textContent = text || ''; $('job').classList.toggle('error', error); };
const fileName = name => String(name || 'Untitled').replace(/\.fcproj$/i, '');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

for (const button of document.querySelectorAll('[data-icon]')) button.insertAdjacentHTML('afterbegin', icon(button.dataset.icon));

window.addEventListener('message', event => {
  if (event.source !== window.parent || !event.data?.nebulaVideo) return;
  const data = event.data;
  if (data.type === 'theme' && typeof data.css === 'string') $('theme').textContent = data.css;
  if (data.type === 'expanded') { $('mv-minimize').hidden = $('mv-expand').hidden = $('mv-close').hidden = false; $('mv-expand').innerHTML = icon(data.value ? 'restore' : 'expand'); $('mv-expand').title = data.value ? 'Restore Margin Videoshoot' : 'Expand Margin Videoshoot'; }
  if (data.type === 'reply') { const item = pending.get(data.id); if (!item) return; pending.delete(data.id); data.error ? item.reject(Error(data.error)) : item.resolve(data.value); }
  if (data.type === 'agent' && typeof data.requestId === 'string') void (async () => {
    try { post({type: 'agent-reply', requestId: data.requestId, value: await agent(data.op, data.args || {})}); }
    catch (error) { post({type: 'agent-reply', requestId: data.requestId, error: String(error?.message || error)}); }
  })();
  if (data.type === 'persist') void snapshot();
});

// ---- FilmCraft host events (listeners go on before init: `ready` fires while init runs) ----
canvas.addEventListener('filmcraft:ready', () => {
  ready = true; $('loading').hidden = true;
  for (const id of ['new', 'open', 'import', 'save', 'export']) $(id).disabled = false;
  post({type: 'ready'});
  void refreshName().then(restoreRecovery).catch(error => setJob(error.message, true));
});
canvas.addEventListener('filmcraft:failed', event => { $('loading').hidden = false; $('loading').classList.add('error'); $('loading').textContent = 'The video editor could not start:\n' + (event.detail?.error || 'unknown error'); post({type: 'failed', error: String(event.detail?.error || '')}); });
canvas.addEventListener('filmcraft:dirty', event => { dirty = !!event.detail?.dirty; $('dirty-dot').hidden = !dirty; post({type: 'dirty', value: dirty}); void refreshName(); });
canvas.addEventListener('filmcraft:save', event => {
  const {name, saveAs, bytes} = event.detail || {};
  if (internal.has(name)) return;
  void saveFile(name, !!saveAs, new Uint8Array(bytes)).catch(error => setJob(error.message, true));
});

/** A file FilmCraft wrote: projects go back to the file they came from when that is safe, everything else to a dialog. */
async function saveFile(name, saveAs, bytes) {
  const isProject = /\.fcproj$/i.test(name);
  const token = isProject && !saveAs && project.token && fileName(name) === fileName(project.name) ? project.token : null;
  const result = await request('save', {name, token, project: isProject, bytes}, [bytes.buffer]);
  if (!result) { setJob('Not saved.'); return null; }
  if (isProject) { project = {token: result.token, name: result.name}; $('doc-name').textContent = fileName(result.name); }
  setJob('Saved ' + result.name);
  return result;
}

async function refreshName() {
  const info = await filmcraft.execute('project.inspect', {}).catch(() => null);
  if (info?.name) $('doc-name').textContent = info.name;
  return info;
}

// ---- Media: fetched from URLs main issued, imported as Files (FilmCraft reads them in chunks) ----
async function importUrls(files) {
  const picked = [];
  for (const file of files) {
    const response = await fetch(file.url);
    if (!response.ok) throw Error('Could not read ' + file.name + '.');
    picked.push(new File([await response.blob()], file.name, {type: file.type || ''}));
  }
  if (!picked.length) return {items: [], errors: [], paths: []};
  const result = await filmcraft.importFiles(picked);
  // FilmCraft reads a file's index in the background after import; wait until the new items are usable (online)
  // so the next command (a sequence from the clip, say) sees their real size, rate and duration.
  const items = new Set(result.items || []);
  for (let i = 0; i < 120 && items.size; i++) {
    const status = await filmcraft.execute('media.status', {}).catch(() => []);
    if ((Array.isArray(status) ? status : []).filter(s => items.has(s.item)).every(s => s.status === 'online')) break;
    await sleep(250);
  }
  return result;
}

/** After opening a project, bring back media Nebula knows the location of: importing a file with the same name puts the
 * project's clip back online; the import itself is then undone so the bin has no duplicate. */
async function reconnectMedia() {
  const {missing = []} = await filmcraft.execute('media.findMissing', {}).catch(() => ({}));
  if (!missing.length) return {reconnected: 0, missing: 0};
  const wanted = [...new Map(missing.filter(m => /^\/files\/[^/]+$/.test(m.path || '')).map(m => [m.fileName || m.name, {name: m.fileName || m.name}])).values()];
  const found = wanted.length ? await request('locate-media', {files: wanted}) : [];
  if (!found?.length) return {reconnected: 0, missing: missing.length};
  setJob('Reconnecting media…');
  const before = (await filmcraft.execute('history.list', {})).undo?.length ?? 0;
  await importUrls(found);
  for (let i = 0; i < 20 && ((await filmcraft.execute('history.list', {})).undo?.length ?? 0) > before; i++) await filmcraft.execute('edit.undo', {});
  await filmcraft.execute('history.deleteRedoable', {}).catch(() => {});
  const left = (await filmcraft.execute('media.findMissing', {}).catch(() => ({missing: []}))).missing?.length ?? 0;
  setJob(left ? left + ' media file' + (left === 1 ? ' is' : 's are') + ' offline. Use File › Link Media to find ' + (left === 1 ? 'it' : 'them') + '.' : 'Media reconnected.');
  return {reconnected: missing.length - left, missing: left};
}

async function openProject(file) {
  // FilmCraft opens a sent project at /projects/<name>; wait until that is the open project.
  const before = (await filmcraft.execute('project.inspect', {}).catch(() => null))?.revision;
  canvas.dispatchEvent(new CustomEvent('filmcraft:open', {detail: {name: file.name, bytes: file.bytes}}));
  let info = null;
  for (let i = 0; i < 100 && !info; i++) {
    await sleep(150);
    const now = await filmcraft.execute('project.inspect', {}).catch(() => null);
    if (now?.path?.endsWith('/' + file.name) && (now.revision !== before || i > 6)) info = now;
  }
  if (!info) throw Error('Margin Videoshoot did not open ' + file.name + '.');
  project = {token: file.token || null, name: file.name};
  $('doc-name').textContent = fileName(file.name);
  return {project: info.name, ...(await reconnectMedia())};
}

// ---- Export: FilmCraft renders an intermediate (its web build cannot encode H.264 yet); Nebula makes the MP4 ----
async function waitForJob(job, label) {
  for (;;) {
    const jobs = await filmcraft.execute('jobs.list', {}), entry = (Array.isArray(jobs) ? jobs : jobs.jobs || []).find(j => j.id === job);
    if (!entry) throw Error(label + ' stopped.');
    if (entry.finished) { if (!entry.result) throw Error(entry.status || label + ' failed.'); return entry.result; }
    setJob(label + ' ' + Math.round((entry.progress || 0) * 100) + '%');
    await sleep(400);
  }
}

async function renderSequence({sequence, range, quality = 92} = {}) {
  const info = await filmcraft.execute('project.inspect', {});
  const target = sequence ?? info.activeSequence;
  if (target == null) throw Error('Open a sequence on the timeline first (File › New › Sequence, or double-click one in the Project panel).');
  const started = await filmcraft.execute('file.exportMedia', {format: 'mjpeg', path: EXPORT_PATH, quality, sequence: target, ...(range ? {range} : {})});
  await waitForJob(started.job, 'Rendering');
  const bytes = await filmcraft.readFile(EXPORT_PATH);
  const name = (info.root?.children || []).find(child => child.item === target)?.name || info.name || 'Sequence';
  return {name, bytes: new Uint8Array(bytes)};
}

async function exportMp4() {
  if (busy) return;
  busy = 'export'; $('export').disabled = true;
  try {
    const rendered = await renderSequence();
    setJob('Making MP4…');
    const result = await request('export-mp4', {name: rendered.name, bytes: rendered.bytes}, [rendered.bytes.buffer]);
    setJob(result ? 'Exported ' + result.name : 'Export cancelled.');
  } catch (error) { setJob(error.message, true); }
  finally { busy = null; $('export').disabled = false; }
}

// ---- Recovery: a copy of an unsaved project is kept by Nebula, offered again after a restart ----
let snapshotting = false;
async function snapshot() {
  if (!ready || !dirty || snapshotting || busy) return;
  snapshotting = true;
  try {
    const path = '/recovery/margin-recovery.fcproj';
    await filmcraft.execute('file.saveCopy', {path});
    const bytes = new Uint8Array(await filmcraft.readFile(path));
    const info = await filmcraft.execute('project.inspect', {});
    await request('recovery-save', {name: (info.name || 'Untitled') + '.fcproj', token: project.token, bytes}, [bytes.buffer]);
  } catch {} finally { snapshotting = false; }
}
setInterval(() => void snapshot(), 60000);

async function restoreRecovery() {
  const saved = await request('recovery-get').catch(() => null);
  if (!saved) return;
  if (!confirm('Margin Videoshoot kept unsaved changes to ' + fileName(saved.name) + '. Restore them?')) { await request('recovery-clear'); return; }
  await openProject(saved);
  project = {token: saved.token || null, name: saved.name};
  setJob('Restored unsaved changes. Save to keep them.');
}

// ---- Header ----
$('new').onclick = async () => {
  if (dirty && !confirm('Start a new project? Unsaved changes to the open project stay open in another tab of the editor until you close it.')) return;
  await filmcraft.execute('file.newProject', {name: 'Untitled'}).catch(error => setJob(error.message, true));
  project = {token: null, name: 'Untitled.fcproj'}; await refreshName();
};
$('open').onclick = async () => {
  try { const file = await request('open-project'); if (file) { await openProject(file); await request('recovery-clear'); } }
  catch (error) { setJob(error.message, true); }
};
$('import').onclick = async () => {
  try {
    const picked = await request('pick-media'); if (!picked?.length) return;
    setJob('Importing…'); const result = await importUrls(picked);
    setJob(result.errors?.length ? result.errors.join('; ') : 'Imported ' + picked.length + ' file' + (picked.length === 1 ? '' : 's') + '.', !!result.errors?.length);
  } catch (error) { setJob(error.message, true); }
};
// A project FilmCraft has not saved yet has no path: Save As inside FilmCraft, which hands the file to Nebula (a dialog).
$('save').onclick = async () => {
  try {
    const info = await filmcraft.execute('project.inspect', {});
    if (info.path) await filmcraft.execute('file.save', {});
    else await filmcraft.execute('file.saveAs', {path: '/projects/' + fileName(info.name).replace(/[\\/]/g, '-') + '.fcproj'});
  } catch (error) { setJob(error.message, true); }
};
$('export').onclick = () => void exportMp4();
$('mv-minimize').onclick = () => { void snapshot(); post({type: 'host-action', action: 'minimize'}); };
$('mv-expand').onclick = () => post({type: 'host-action', action: 'expand'});
$('mv-close').onclick = async () => { await snapshot().catch(() => {}); post({type: 'host-action', action: 'close'}); };

// ---- The agent's video_ tools ----
async function agent(op, args) {
  if (!ready) throw Error('Margin Videoshoot is still loading.');
  switch (op) {
    case 'state': {
      const info = await filmcraft.execute('project.inspect', {});
      const sequence = info.activeSequence != null ? await filmcraft.execute('sequence.inspect', {}).catch(() => null) : null;
      const missing = (await filmcraft.execute('media.findMissing', {}).catch(() => ({}))).missing || [];
      return {project: {...info, file: project.name || null, dirty}, sequence, offlineMedia: missing.map(m => m.fileName || m.name)};
    }
    case 'commands': {
      const all = await filmcraft.commands(), list = (Array.isArray(all) ? all : all.commands || []).map(c => ({...c, label: unmangle(c.label), params: unmangle(c.params), menu: (c.menu || []).map(unmangle)}));
      const words = String(args.query || '').toLowerCase().split(/\s+/).filter(Boolean);
      const hits = list.filter(c => words.every(w => (c.id + ' ' + (c.label || '') + ' ' + (c.menu || []).join(' ')).toLowerCase().includes(w)));
      return {total: list.length, matches: hits.length, commands: hits.slice(0, args.limit || 40).map(c => ({id: c.id, label: c.label, menu: (c.menu || []).join(' › '), params: c.params, enabled: c.enabled}))};
    }
    case 'run': {
      const result = await filmcraft.execute(args.command, args.params || {});
      if (result && typeof result === 'object' && Number.isInteger(result.job) && result.poll === 'jobs.list') return {...result, result: await waitForJob(result.job, args.command)};
      return result;
    }
    case 'view': {
      const shot = await filmcraft.screenshot(args.panel ? {panel: args.panel} : {});
      return {width: shot.width, height: shot.height, bytes: Uint8Array.from(atob(shot.pngBase64), c => c.charCodeAt(0))};
    }
    case 'import': { const result = await importUrls(args.files || []); return result; }
    case 'open-project': return openProject(args);
    case 'save-project': {
      const info = await filmcraft.execute('project.inspect', {}), path = '/agent/margin-agent-copy.fcproj';
      await filmcraft.execute('file.saveCopy', {path});
      return {name: (info.name || 'Untitled') + '.fcproj', bytes: new Uint8Array(await filmcraft.readFile(path))};
    }
    case 'render': return renderSequence(args);
    default: throw Error('Unknown Margin Videoshoot action.');
  }
}

// The editor's command catalog has some UTF-8 text decoded as Windows-1252 ("â€¦" for "…"); turn it back.
const cp1252 = {0x20ac: 0x80, 0x201a: 0x82, 0x192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x2c6: 0x88, 0x2030: 0x89, 0x160: 0x8a,
  0x2039: 0x8b, 0x152: 0x8c, 0x17d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x2dc: 0x98,
  0x2122: 0x99, 0x161: 0x9a, 0x203a: 0x9b, 0x153: 0x9c, 0x17e: 0x9e, 0x178: 0x9f};
function unmangle(text) {
  if (typeof text !== 'string' || !/[Â-ô][-¿ŒœŠšŸŽžƒˆ˜–—‘-„†-•…‰‹›€™]/.test(text)) return text;
  const bytes = [];
  for (const ch of text) { const code = ch.codePointAt(0); const byte = code < 0x100 ? code : cp1252[code]; if (byte === undefined) return text; bytes.push(byte); }
  const fixed = new TextDecoder('utf-8', {fatal: false}).decode(new Uint8Array(bytes));
  return fixed.includes('�') ? text : fixed;
}

// ---- Start FilmCraft ----
try {
  await init({module_or_path: new URL('filmcraft_web_bg.wasm', location.href)});
  await start('filmcraft_canvas');
} catch (error) {
  $('loading').hidden = false; $('loading').classList.add('error');
  $('loading').textContent = 'The video editor could not start:\n' + String(error?.message || error);
  post({type: 'failed', error: String(error?.message || error)});
}

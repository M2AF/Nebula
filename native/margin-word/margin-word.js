// Margin Word: WordCraft's word processor (storytold/wordcraft web build) in page host mode, inside the Margin header.
// WordCraft hands every file it would download (saves, Save As, PDF and other exports) to this page as a
// `wordcraft:save` event, and opens what this page sends with `wordcraft:open`. This page relays those to Nebula by
// postMessage; Nebula's main process owns every dialog and every disk write.
//
// WordCraft keeps several documents open (one window each). Nebula gives each document it opened a token naming its
// file; Save goes back over that file only while it is unchanged on disk, everything else goes to a Save dialog.
import init from './wordcraft_web.js';
import {icon} from './icons.js';

const $ = id => document.getElementById(id);
const canvas = $('wordcraft_canvas');
let ready = false, dirty = false, busy = null, nextId = 1, polling = false;
/** WordCraft document id -> {token, name, unsaved}: the file Nebula opened it from or saved it to. `unsaved` marks a
 * save the user cancelled (WordCraft already counts the document as saved). */
const docs = new Map();
const pending = new Map();
// Files Margin Word writes for itself (recovery copies, agent copies) are taken from the save event, not offered to the user.
const captures = new Map();
const INTERNAL = /^margin-(recovery|agent-copy)\.[a-z]+$/;

function post(data, transfer) { window.parent.postMessage({marginWord: true, ...data}, '*', transfer); }
/** Ask Nebula (the panel host, then main) to do something; resolves with its reply. */
function request(action, data = {}, transfer) {
  const id = String(nextId++);
  return new Promise((resolve, reject) => { pending.set(id, {resolve, reject}); post({type: 'request', id, action, ...data}, transfer); });
}
const setJob = (text, error = false) => { $('job').textContent = text || ''; $('job').classList.toggle('error', error); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const baseName = path => String(path || '').split(/[\\/]/).pop();
const stem = name => String(name || 'Document').replace(/\.[A-Za-z0-9]{1,8}$/, '');
const exec = (command, params = {}) => wordcraft.execute(command, params);

for (const button of document.querySelectorAll('[data-icon]')) button.insertAdjacentHTML('afterbegin', icon(button.dataset.icon));

window.addEventListener('message', event => {
  if (event.source !== window.parent || !event.data?.nebulaWord) return;
  const data = event.data;
  if (data.type === 'theme' && typeof data.css === 'string') $('theme').textContent = data.css;
  if (data.type === 'expanded') { $('mw-minimize').hidden = $('mw-expand').hidden = $('mw-close').hidden = false; $('mw-expand').innerHTML = icon(data.value ? 'restore' : 'expand'); $('mw-expand').title = data.value ? 'Restore Margin Word' : 'Expand Margin Word'; }
  if (data.type === 'reply') { const item = pending.get(data.id); if (!item) return; pending.delete(data.id); data.error ? item.reject(Error(data.error)) : item.resolve(data.value); }
  if (data.type === 'agent' && typeof data.requestId === 'string') void (async () => {
    try { post({type: 'agent-reply', requestId: data.requestId, value: await agent(data.op, data.args || {})}); }
    catch (error) { post({type: 'agent-reply', requestId: data.requestId, error: String(error?.message || error)}); }
  })();
  if (data.type === 'persist') void snapshot();
  if (data.type === 'read-aloud-text' && typeof data.requestId === 'string') void (async () => {
    try {
      if (!ready) throw Error('Margin Word is still loading.');
      const list = await documents();
      const active = list.find(d => d.active) || null;
      if (!active) { post({type: 'read-aloud-reply', requestId: data.requestId, value: {hasDocument: false, text: '', title: ''}}); return; }
      const text = (await exec('document.text')).text || '';
      post({type: 'read-aloud-reply', requestId: data.requestId, value: {hasDocument: true, text, title: active.title || 'Document'}});
    } catch (error) {
      post({type: 'read-aloud-reply', requestId: data.requestId, error: String(error?.message || error)});
    }
  })();
});

// ---- Documents ----
async function documents() {
  try { return (await exec('view.switchWindows')).documents || []; }
  catch (error) { if (/no document is open/i.test(error.message)) return []; throw error; }
}
/** Header and unsaved state from WordCraft's open documents. */
async function refresh() {
  const list = await documents();
  for (const id of docs.keys()) if (!list.some(d => d.id === id)) docs.delete(id);
  const active = list.find(d => d.active) || null;
  const isDirty = d => d.dirty || docs.get(d.id)?.unsaved === true;
  const any = list.some(isDirty);
  if (any !== dirty) { dirty = any; post({type: 'dirty', value: dirty}); }
  $('dirty-dot').hidden = !(active && isDirty(active));
  $('doc-name').textContent = active ? active.title || 'Untitled' : 'Start';
  return {list, active};
}
// WordCraft has no event for switching documents or renaming one, so the header checks while the editor is on screen.
setInterval(() => {
  if (!ready || polling || document.visibilityState !== 'visible') return;
  polling = true; void refresh().catch(() => {}).finally(() => { polling = false; });
}, 1500);

/** Open bytes Nebula read from disk (or a recovery copy) as a new WordCraft document. A blank, untouched document
 * left over from startup is closed so it does not linger. */
async function openDocument(file) {
  const before = await documents();
  canvas.dispatchEvent(new CustomEvent('wordcraft:open', {detail: {name: file.name, bytes: file.bytes}}));
  let opened = null;
  for (let i = 0; i < 100 && !opened; i++) {
    await sleep(150);
    opened = (await documents()).find(d => d.active && !before.some(b => b.id === d.id)) || null;
  }
  if (!opened) throw Error('Margin Word could not open ' + file.name + '.');
  docs.set(opened.id, {token: file.token || null, name: file.name});
  for (const blank of before.filter(d => !d.path && !d.dirty && !docs.has(d.id)))
    await exec('file.closeDocument', {id: blank.id}).catch(() => {});
  await refresh();
  const info = await exec('file.info');
  return {document: opened.id, name: file.name, pages: info.pages, words: info.words};
}

/** A file WordCraft wrote. The document's own file goes back over the file it came from when that is safe; Save As,
 * a first save and copies (PDF and other exports) go to a Save dialog. */
async function saveFile(name, saveAs, bytes) {
  const {active} = await refresh();
  const entry = active ? docs.get(active.id) : null;
  const isDocument = saveAs || (!!active?.path && name === baseName(active.path));
  const token = isDocument && !saveAs && entry?.name === name ? entry.token : null;
  const result = await request('save', {name, token, document: isDocument, bytes}, [bytes.buffer]);
  if (!result) {
    if (isDocument && active) docs.set(active.id, {...(entry || {token: null, name}), unsaved: true});
    setJob(isDocument ? 'Not saved. The document still has unsaved changes.' : 'Export cancelled.');
    await refresh();
    return null;
  }
  if (isDocument && active) {
    docs.set(active.id, {token: result.token || null, name: result.name});
    // The user may pick another name in the dialog: WordCraft saves under that name from now on.
    if (result.name !== name) await exec('file.rename', {name: stem(result.name)}).catch(() => {});
    void request('recovery-clear').catch(() => {});
  }
  setJob((isDocument ? 'Saved ' : 'Exported ') + result.name);
  await refresh();
  return result;
}

/** Have WordCraft write a copy of the active document under an internal name and return its bytes. */
function capture(name, run, ms = 120000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { captures.delete(name); reject(Error('Margin Word did not write ' + name + '.')); }, ms);
    captures.set(name, bytes => { clearTimeout(timer); captures.delete(name); resolve(bytes); });
    Promise.resolve().then(run).catch(error => { clearTimeout(timer); captures.delete(name); reject(error); });
  });
}
const copyOf = format => capture('margin-agent-copy.' + format, () => exec('file.save', {path: 'margin-agent-copy.' + format, copy: true}));

// ---- WordCraft host events (listeners go on before init: `ready` fires while init runs) ----
canvas.addEventListener('wordcraft:ready', () => {
  ready = true; $('loading').hidden = true;
  for (const id of ['new', 'open', 'save', 'pdf']) $(id).disabled = false;
  post({type: 'ready', capabilities: ['read-text']});
  // WordCraft starts on its start page (templates, recent files) with no document open; offer any recovered work.
  void (async () => {
    await refresh();
    await restoreRecovery();
  })().catch(error => setJob(error.message, true));
});
canvas.addEventListener('wordcraft:failed', event => { $('loading').hidden = false; $('loading').classList.add('error'); $('loading').textContent = 'The word processor could not start:\n' + (event.detail?.error || 'unknown error'); post({type: 'failed', error: String(event.detail?.error || '')}); });
canvas.addEventListener('wordcraft:dirty', () => { void refresh().catch(() => {}); });
canvas.addEventListener('wordcraft:save', event => {
  const {name, saveAs, bytes} = event.detail || {};
  const data = new Uint8Array(bytes);
  if (captures.has(name)) { captures.get(name)(data); return; }
  if (INTERNAL.test(name || '')) return;
  void saveFile(String(name || 'Document.docx'), !!saveAs, data).catch(error => setJob(error.message, true));
});

// ---- Recovery: a copy of the active document's unsaved changes is kept by Nebula, offered again after a restart ----
let snapshotting = false;
async function snapshot() {
  if (!ready || snapshotting || busy) return;
  snapshotting = true;
  try {
    const {active} = await refresh();
    if (!active?.dirty) return;
    const bytes = await capture('margin-recovery.docx', () => exec('file.save', {path: 'margin-recovery.docx', copy: true}));
    const entry = docs.get(active.id);
    await request('recovery-save', {name: entry?.name || (active.title || 'Document') + '.docx', token: entry?.token ?? null, bytes}, [bytes.buffer]);
  } catch {} finally { snapshotting = false; }
}
setInterval(() => void snapshot(), 60000);

async function restoreRecovery() {
  const saved = await request('recovery-get').catch(() => null);
  if (!saved) return;
  if (!confirm('Margin Word kept unsaved changes to ' + saved.name + '. Restore them?')) { await request('recovery-clear'); return; }
  await openDocument(saved);
  setJob('Restored unsaved changes. Save to keep them.');
}

// ---- Header ----
$('new').onclick = () => void exec('file.new').then(refresh).catch(error => setJob(error.message, true));
$('open').onclick = async () => {
  try { const file = await request('open-document'); if (file) { setJob('Opening ' + file.name + '…'); await openDocument(file); setJob(''); } }
  catch (error) { setJob(error.message, true); }
};
// WordCraft names a first save itself (from the first line) and hands it over as a Save As.
$('save').onclick = () => void exec('file.save').catch(error => setJob(error.message, true));
$('pdf').onclick = async () => {
  try {
    const {active} = await refresh();
    if (!active) { setJob('Open or create a document first.', true); return; }
    await exec('file.exportPdf', {path: stem(active.path ? baseName(active.path) : active.title) + '.pdf'});
  }
  catch (error) { setJob(error.message, true); }
};
$('mw-minimize').onclick = () => { void snapshot(); post({type: 'host-action', action: 'minimize'}); };
$('mw-expand').onclick = () => post({type: 'host-action', action: 'expand'});
$('mw-close').onclick = async () => { await snapshot().catch(() => {}); post({type: 'host-action', action: 'close'}); };

// ---- The agent's word_ tools ----
const blockSummary = block => ({index: block.index, type: block.type, style: block.style, text: typeof block.text === 'string' ? (block.text.length > 160 ? block.text.slice(0, 160) + '…' : block.text) : undefined});
async function agent(op, args) {
  if (!ready) throw Error('Margin Word is still loading.');
  if (!(await documents()).length) await exec('file.new');
  // Show the page the agent is working on, not the Home screen the editor starts on.
  if (op === 'run' || op === 'open') await exec('ui.backstage', {value: false}).catch(() => {});
  switch (op) {
    case 'state': {
      const {list, active} = await refresh();
      const info = await exec('file.info'), doc = await wordcraft.docInspect();
      const blocks = doc.blocks || [], from = Math.max(0, args.fromBlock || 0), count = Math.min(200, args.blocks || 60);
      return {documents: list.map(d => ({id: d.id, title: d.title, file: docs.get(d.id)?.name || (d.path ? baseName(d.path) : null), dirty: d.dirty, active: d.active})),
        active: active && {id: active.id, title: active.title, pages: info.pages, words: info.words, paragraphs: info.paragraphs, sections: info.sections, comments: info.comments, trackChanges: info.trackChanges},
        selection: doc.selection, blockCount: blocks.length, blocks: blocks.slice(from, from + count).map(blockSummary)};
    }
    case 'read': {
      const text = (await exec('document.text')).text || '', offset = Math.max(0, args.offset || 0), limit = Math.min(50000, args.limit || 20000);
      return {length: text.length, offset, text: text.slice(offset, offset + limit), more: offset + limit < text.length};
    }
    case 'commands': {
      const all = await wordcraft.commands(), list = Array.isArray(all) ? all : all.commands || [];
      const words = String(args.query || '').toLowerCase().split(/\s+/).filter(Boolean);
      const hits = list.filter(c => !c.id.startsWith('ui.') && words.every(w => (c.id + ' ' + (c.label || '') + ' ' + (c.location || '')).toLowerCase().includes(w)));
      return {total: list.length, matches: hits.length, commands: hits.slice(0, args.limit || 40).map(c => ({id: c.id, label: c.label, location: c.location, params: c.params, enabled: c.enabled}))};
    }
    case 'run': { const result = await exec(args.command, args.params || {}); void refresh().catch(() => {}); return result; }
    case 'view': {
      const shot = await wordcraft.screenshot({});
      return {width: shot.width, height: shot.height, bytes: Uint8Array.from(atob(shot.base64 || shot.data), c => c.charCodeAt(0))};
    }
    case 'open': return openDocument(args);
    case 'copy': {
      const format = String(args.format || 'docx');
      if (!/^(docx|odt|rtf|html|md|tex|txt|pdf)$/.test(format)) throw Error('Unknown format ' + format + '.');
      const {active} = await refresh();
      return {name: stem(docs.get(active?.id)?.name || active?.title) + '.' + format, bytes: await copyOf(format)};
    }
    default: throw Error('Unknown Margin Word action.');
  }
}

// ---- Start WordCraft ----
try {
  await init({module_or_path: new URL('wordcraft_web_bg.wasm', location.href)});
} catch (error) {
  $('loading').hidden = false; $('loading').classList.add('error');
  $('loading').textContent = 'The word processor could not start:\n' + String(error?.message || error);
  post({type: 'failed', error: String(error?.message || error)});
}

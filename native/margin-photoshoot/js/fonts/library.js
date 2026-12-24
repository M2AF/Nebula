// The font library: what families exist, where their files are (bundled, saved, online, uploaded, installed) and loading
// exactly the faces a text needs. No DOM building here, so it can be tested without a browser.
import {FAMILIES, RANGES} from './catalog.js';
import {MAX_FONT_BYTES, cleanName, describeFont, fontFormat} from './parse.js';

export const CATEGORIES = Object.freeze([['retro', 'Retro'], ['script', 'Script'], ['logo', 'Bold logo'], ['streetwear', 'Streetwear'], ['luxury', 'Luxury'], ['modern', 'Modern'], ['serif', 'Serif'],
  ['gothic', 'Gothic'], ['gaming', 'Gaming'], ['cartoon', 'Cartoon'], ['handwritten', 'Handwritten']]);
export const MAX_RECENT = 12;
const PARALLEL = 4, OFFLINE_PAUSE = 30000;
const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji']);
// The document default "Inter, system-ui" must keep drawing as it always did, so the library's Inter has its own CSS name.
const CSS_NAMES = {inter: 'Inter Variable'};
/** Fonts that come with Windows, macOS or Office, offered when the host cannot list this computer's fonts. */
const COMMON_INSTALLED = ['Arial', 'Arial Black', 'Arial Narrow', 'Bahnschrift', 'Baskerville', 'Bodoni MT', 'Book Antiqua', 'Bookman Old Style', 'Broadway', 'Brush Script MT', 'Calibri', 'Cambria', 'Candara', 'Century Gothic', 'Comic Sans MS',
  'Consolas', 'Constantia', 'Cooper Black', 'Copperplate', 'Corbel', 'Courier New', 'Didot', 'Edwardian Script ITC', 'Elephant', 'Franklin Gothic Medium', 'Futura', 'Gabriola', 'Garamond', 'Georgia', 'Gill Sans', 'Gill Sans MT', 'Harlow Solid Italic',
  'Helvetica', 'Helvetica Neue', 'Impact', 'Ink Free', 'Jokerman', 'Lucida Handwriting', 'Magneto', 'Mistral', 'Old English Text MT', 'Optima', 'Palatino', 'Palatino Linotype', 'Papyrus', 'Playbill', 'Ravie', 'Rockwell', 'Segoe Print', 'Segoe Script',
  'Segoe UI', 'Segoe UI Black', 'Showcard Gothic', 'Snap ITC', 'Stencil', 'Sylfaen', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'Vivaldi', 'Vladimir Script'];

const lower = value => String(value).toLowerCase();
export const abortError = () => new DOMException('Cancelled', 'AbortError');
export const isAbort = error => error?.name === 'AbortError';

/** The family names in a CSS font stack, without quotes. */
export function stackNames(stack) { return (String(stack || '').match(/"[^"]*"|'[^']*'|[^,]+/g) || []).map(part => part.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean); }
export const primaryName = stack => stackNames(stack)[0] || '';
/** A stack for a layer's font field. The generic fallback keeps a missing font roughly in style. */
export function fontStack(css, generic = 'sans-serif') { return `"${cleanName(css)}", ${generic}`; }

/** The weight CSS would pick from the available ones (CSS Fonts 4, font matching). */
export function matchWeight(weights, wanted, variable = false) {
  if (!weights?.length) return wanted;
  if (variable) return Math.min(weights[1], Math.max(weights[0], wanted));
  const up = weights.filter(w => w >= wanted).sort((a, b) => a - b), down = weights.filter(w => w < wanted).sort((a, b) => b - a);
  if (up[0] === wanted) return wanted;
  if (wanted >= 400 && wanted <= 500) return up.find(w => w <= 500) ?? down[0] ?? up[0];
  return wanted < 400 ? down[0] ?? up[0] : up[0] ?? down[0];
}

const parsedRanges = new Map();
function rangeOf(value) {
  const text = typeof value === 'number' ? RANGES[value] : value; if (!text) return null;
  if (!parsedRanges.has(text)) parsedRanges.set(text, text.split(',').map(part => { const [from, to = from] = part.trim().slice(2).split('-'); return from.includes('?') ? [parseInt(from.replace(/\?/g, '0'), 16), parseInt(from.replace(/\?/g, 'F'), 16)] : [parseInt(from, 16), parseInt(to, 16)]; }));
  return {text, list: parsedRanges.get(text)};
}
const inRange = (range, code) => range.list.some(([from, to]) => code >= from && code <= to);
const letters = text => [...new Set(String(text ?? ''))].map(c => c.codePointAt(0)).filter(code => code > 32);

/** Which subsets a text needs, and whether some of its letters are in none of them. */
export function subsetsFor(record, text) {
  const entries = Object.entries(record.sub).map(([name, value]) => [name, rangeOf(value)]), needed = new Set(); let uncovered = 0;
  for (const code of letters(text)) {
    const hits = entries.filter(([, range]) => !range || inRange(range, code));
    if (!hits.length) uncovered++; else for (const [name] of hits) needed.add(name);
  }
  if (!needed.size) needed.add('latin' in record.sub ? 'latin' : entries[0][0]);
  return {subsets: [...needed], uncovered};
}

const genericFor = (cat, name) => (cat.some(c => ['script', 'handwritten', 'handwriting'].includes(c)) ? 'cursive' : cat.includes('serif') ? 'serif' : /mono|courier|2p$|vt323/i.test(name) || cat.includes('monospace') ? 'monospace' : 'sans-serif');
function fromRecord(record, source) {
  const css = CSS_NAMES[record.id] || cleanName(record.name), italicOnly = !Object.keys(record.files).some(key => key.endsWith('-normal'));
  return {key: (source === 'library' ? 'lib:' : 'web:') + record.id, id: record.id, name: record.name, css, stack: fontStack(css, genericFor(record.cat, record.name)), source, cat: record.cat, variable: Boolean(record.vf), weights: record.w,
    italic: Object.keys(record.files).some(key => key.endsWith('-italic')), italicOnly, bundled: Boolean(record.here), record, license: record.lic, by: record.by, from: record.from};
}

async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) return null; // plain-http phone page: the host has already checked the download
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))));
}
function quickHash(bytes) { let a = 0x811c9dc5, b = bytes.length; for (const byte of bytes) { a = Math.imul(a ^ byte, 0x01000193) >>> 0; b = (Math.imul(b, 31) + byte) >>> 0; } return `q${a.toString(16)}${b.toString(16)}${bytes.length}`; }

/**
 * request(action, data) reaches the host (see host.mjs). fonts/FontFace default to the page's own.
 * assetUrl(name) gives the address of a bundled file; installedTest(name) reports whether the computer has a font.
 */
export function createLibrary({store, request, fonts = globalThis.document?.fonts, Face = globalThis.FontFace, assetUrl, installedTest = () => false, now = () => Date.now()}) {
  const catalog = FAMILIES.map(record => fromRecord(record, 'library')), byCss = new Map(catalog.map(f => [lower(f.css), f]));
  const web = new Map(), uploads = new Map(), saved = new Set(), faces = new Map(), listeners = new Set(), queue = [];
  let favourites = [], recents = [], uploadList = [], webIndex = null, installedList = null, opening = null, opened = false, running = 0, offlineUntil = 0, saving = Promise.resolve();
  const emit = what => { for (const listener of [...listeners]) listener(what); };

  function addUploads(list) {
    uploadList = list; uploads.clear();
    for (const item of list) {
      const key = 'my:' + lower(item.css), family = uploads.get(key) || {key, name: item.label, css: item.css, stack: fontStack(item.css), source: 'upload', cat: [], files: [], italic: false, bundled: true};
      family.files.push(item); family.italic ||= item.italic; uploads.set(key, family);
    }
    for (const family of uploads.values()) {
      const wide = family.files.find(f => f.weightMax > f.weight); family.variable = Boolean(wide);
      family.weights = wide ? [wide.weight, wide.weightMax] : [...new Set(family.files.map(f => f.weight))].sort((a, b) => a - b);
      family.italicOnly = family.files.every(f => f.italic);
    }
  }
  const open = () => (opening ??= (async () => {
    try {
      const [keys, fav, rec, ups, extra] = await Promise.all([store.keys('files'), ...['favourites', 'recents', 'uploads', 'web'].map(name => store.get('meta', name))]);
      for (const key of keys) saved.add(key);
      favourites = Array.isArray(fav) ? fav : []; recents = Array.isArray(rec) ? rec : []; addUploads(Array.isArray(ups) ? ups : []);
      for (const record of Array.isArray(extra) ? extra : []) addWeb(record);
    } catch { store = null; } // storage refused: everything still works, but nothing is remembered
    opened = true;
  })());
  /** Preference and upload writes run one after another, so a slow one cannot overwrite a newer one. */
  function write(changes) { const next = saving.then(() => { if (!store) throw Error('This browser does not allow Photoshoot to store fonts.'); return store.write(changes); }); saving = next.catch(() => {}); return next; }

  function addWeb(record) {
    const family = fromRecord(record, 'web'); if (byCss.has(lower(family.css))) return byCss.get(lower(family.css));
    web.set(family.key, family); return family;
  }
  const uploadByCss = name => uploads.get('my:' + lower(name));
  /** The library family behind a CSS family name, or null for installed and unknown fonts. */
  function resolve(name) { const n = lower(name); return uploadByCss(n) || byCss.get(n) || [...web.values()].find(f => lower(f.css) === n) || null; }
  function byKey(key) {
    if (key.startsWith('pc:')) return installedFamily(installedList?.find(f => f.name === key.slice(3)) || {name: key.slice(3)});
    return key.startsWith('lib:') ? catalog.find(f => f.key === key) || null : uploads.get(key) || web.get(key) || null;
  }
  const installedFamily = item => ({key: 'pc:' + item.name, name: item.name, css: item.name, stack: fontStack(item.name), source: 'installed', cat: [], variable: Boolean(item.vf), weights: item.weights?.length ? item.weights : null, italic: item.italic ?? true, italicOnly: false, bundled: true});

  // ----- Files -----
  const fileId = (record, key) => `${record.pkg}@${record.v}/${key}`;
  function pump() {
    while (running < PARALLEL && queue.length) {
      const job = queue.shift(); if (!job.waiting) { faces.delete(job.id); job.reject(abortError()); continue; }
      running++; job.started = true;
      job.run().then(job.resolve, job.reject).finally(() => { running--; pump(); });
    }
  }
  async function download(record, key) {
    const [size, hash] = record.files[key];
    if (now() < offlineUntil) throw Error('Fonts could not be downloaded. Check your internet connection.');
    let bytes;
    try { bytes = await request('font-download', {pkg: record.pkg, v: record.v, file: key, size, sha256: hash}); }
    catch (error) { if (/internet|interrupted/i.test(error.message)) offlineUntil = now() + OFFLINE_PAUSE; throw error; }
    if (!(bytes instanceof Uint8Array) || bytes.length !== size || fontFormat(bytes) !== 'woff2' || ![hash, null].includes(await sha256(bytes))) throw Error('The downloaded font was damaged, so it was not used.');
    if (store) await write([['files', fileId(record, key), {bytes, sha256: hash}]]).then(() => saved.add(fileId(record, key)), () => {}); // usable now even when it cannot be kept
    return bytes;
  }
  /** Loads one face once. Waiting downloads are dropped when nobody wants them any more; running ones finish and stay saved. */
  function face(id, run, signal) {
    let job = faces.get(id);
    if (!job) {
      job = {id, run, waiting: 0, started: false}; job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
      job.promise.catch(() => { if (faces.get(id) === job) faces.delete(id); }); // a failed face may be tried again
      faces.set(id, job); queue.push(job);
    }
    job.waiting++;
    let release; const gone = new Promise((_, reject) => { release = () => reject(abortError()); signal?.addEventListener('abort', release, {once: true}); });
    gone.catch(() => {});
    pump();
    return Promise.race([job.promise, gone]).finally(() => { job.waiting--; signal?.removeEventListener('abort', release); });
  }
  async function register(css, source, descriptors) { const item = new Face(css, source, descriptors); await item.load(); fonts.add(item); return item; }

  function facesFor(family, {weight = 400, italic = false, text = ''}) {
    if (family.source === 'installed') return [];
    const chosen = matchWeight(family.weights, weight, family.variable);
    if (family.source === 'upload') {
      const styled = family.files.filter(f => f.italic === italic), pool = styled.length ? styled : family.files;
      const pick = pool.find(f => f.weight <= chosen && f.weightMax >= chosen) || pool.find(f => f.weight === matchWeight(pool.map(p => p.weight), weight));
      return [{id: 'my:' + pick.hash, run: async () => {
        const bytes = (await store?.get('files', 'my:' + pick.hash))?.bytes; if (!bytes) throw Error(`The file for ${family.name} is gone. Add it again.`);
        return register(family.css, bytes, {weight: pick.weightMax > pick.weight ? `${pick.weight} ${pick.weightMax}` : String(pick.weight), style: pick.italic ? 'italic' : 'normal'});
      }}];
    }
    const record = family.record, slot = record.vf ? 'wght' : chosen, wanted = subsetsFor(record, text).subsets;
    return wanted.map(subset => {
      const styles = italic || family.italicOnly ? ['italic', 'normal'] : ['normal', 'italic'], key = styles.map(style => `${subset}-${slot}-${style}`).find(k => record.files[k]); if (!key) return null;
      const range = rangeOf(record.sub[subset]), descriptors = {weight: record.vf ? record.w.join(' ') : String(slot), style: key.endsWith('italic') ? 'italic' : 'normal', ...(range ? {unicodeRange: range.text} : {})};
      return {id: fileId(record, key), key, run: async () => {
        if (record.here?.includes(key)) return register(family.css, `url("${assetUrl(`${record.id}-${key}.woff2`)}") format("woff2")`, descriptors);
        const kept = store && saved.has(fileId(record, key)) ? await store.get('files', fileId(record, key)).catch(() => null) : null;
        if (kept?.bytes) try { return await register(family.css, kept.bytes, descriptors); } catch { /* a damaged copy is fetched again */ }
        return register(family.css, await download(record, key), descriptors);
      }};
    }).filter(Boolean);
  }
  /** Resolves when every face the text needs is ready to draw; rejects with a message for the user, or AbortError. */
  async function load(family, {weight, italic, text, signal} = {}) {
    await open(); if (signal?.aborted) throw abortError();
    await Promise.all(facesFor(family, {weight, italic, text}).map(item => face(item.id, item.run, signal)));
  }
  /** True when loading would not need the network. */
  function offlineReady(family, options = {}) {
    if (['upload', 'installed'].includes(family.source)) return true;
    return facesFor(family, options).every(item => family.record.here?.includes(item.key) || saved.has(item.id));
  }

  // ----- Documents -----
  /** Registers every face the document's text layers use. Returns the names that cannot be drawn. */
  async function prepare(doc) {
    await open(); const missing = new Set();
    await Promise.all((doc?.layers || []).filter(layer => layer.type === 'text').map(async layer => {
      const state = status(layer.font);
      if (state.missing) { missing.add(state.name); return; }
      if (state.family) await load(state.family, {weight: layer.weight, italic: layer.italic, text: layer.text}).catch(() => missing.add(state.name));
    }));
    return [...missing];
  }
  /** What a layer's font field refers to: {name, family, missing}. */
  function status(stack) {
    const all = stackNames(stack), name = all[0] || '', family = name && !GENERIC.has(lower(name)) ? resolve(name) : null;
    // "Inter, system-ui" and similar stacks name the system font as an equal choice, so they are never missing.
    const missing = Boolean(name) && !family && !GENERIC.has(lower(name)) && !all.some(n => lower(n) === 'system-ui') && !installedTest(name);
    return {name, family: family || (name && !missing ? installedFamily(installedList?.find(f => lower(f.name) === lower(name)) || {name}) : null), missing};
  }

  // ----- Favourites and recents -----
  async function setFavourite(key, on) { await open(); favourites = on ? [key, ...favourites.filter(k => k !== key)] : favourites.filter(k => k !== key); emit('favourites'); await write([['meta', 'favourites', favourites]]).catch(() => {}); }
  async function addRecent(key) { await open(); recents = [key, ...recents.filter(k => k !== key)].slice(0, MAX_RECENT); emit('recents'); await write([['meta', 'recents', recents]]).catch(() => {}); }

  // ----- Uploads -----
  /** Checks and stores one font file. as: use this family name when the file is the missing font it stands for. */
  async function addFile({name, bytes}, {as} = {}) {
    await open(); if (!store) throw Error('This browser does not allow Photoshoot to store fonts.');
    if (!bytes.length) throw Error('This file is empty.');
    if (bytes.length > MAX_FONT_BYTES) throw Error('This font is larger than 32 MB.');
    let info = await describeFont(bytes, name);
    if (info.guessed && info.format === 'woff2') info = await request('font-describe', {bytes, name}).catch(() => info);
    const hash = await sha256(bytes) || quickHash(bytes), same = uploadList.find(item => item.hash === hash);
    if (same && (!as || lower(same.css) === lower(as))) return {family: uploadByCss(same.css), duplicate: true};
    // The browser's font sanitiser has the final say: a file it refuses is never stored.
    try { await new Face('margin-font-check', bytes.slice().buffer).load(); } catch { throw Error('This font is damaged or uses features that are not supported.'); }
    const plain = value => lower(value).replace(/ \((?:yours|\d+)\)$/, ''), weightMax = Math.max(info.weight, info.weightMax || 0);
    const clash = css => byCss.has(lower(css)) || [...web.values()].some(f => lower(f.css) === lower(css)) || GENERIC.has(lower(css)) || uploadList.some(item => lower(item.css) === lower(css) && item.italic === info.italic && item.weight <= weightMax && item.weightMax >= info.weight);
    // A name already in use gets a suffix instead of replacing it, so designs that use the other font never change.
    let css = info.family;
    if (as && plain(as) === plain(info.family) && !clash(as)) css = as;
    else if (byCss.has(lower(css)) || [...web.values()].some(f => lower(f.css) === lower(css))) css = `${info.family} (yours)`;
    for (let n = 2; clash(css); n++) css = `${info.family} (${n})`;
    const item = {hash, css, label: css, file: String(name || '').slice(0, 200), format: info.format, weight: info.weight, weightMax, italic: info.italic, copyright: info.copyright || '', size: bytes.length, addedAt: now()};
    const list = [...uploadList, item];
    await write([['files', 'my:' + hash, {bytes}], ['meta', 'uploads', list]]);
    addUploads(list); emit('uploads'); return {family: uploadByCss(css), duplicate: false};
  }
  async function removeUpload(key) {
    await open(); const family = uploads.get(key); if (!family) return;
    const list = uploadList.filter(item => lower(item.css) !== lower(family.css)), kept = new Set(list.map(item => item.hash));
    const gone = family.files.filter(item => !kept.has(item.hash));
    favourites = favourites.filter(k => k !== key); recents = recents.filter(k => k !== key);
    await write([...gone.map(item => ['files', 'my:' + item.hash, undefined]), ['meta', 'uploads', list], ['meta', 'favourites', favourites], ['meta', 'recents', recents]]);
    for (const item of family.files) { const job = faces.get('my:' + item.hash); faces.delete('my:' + item.hash); job?.promise.then(f => fonts.delete(f), () => {}); }
    addUploads(list); emit('uploads');
  }

  // ----- Other sources -----
  /** The fonts on this computer: from the host, from the browser, or by testing common names. */
  async function loadInstalled() {
    if (installedList) return installedList;
    let list = await request('font-installed').catch(() => null);
    const policy = globalThis.document?.permissionsPolicy || globalThis.document?.featurePolicy; // asking where it is not allowed only logs an error
    if (!Array.isArray(list) && typeof globalThis.queryLocalFonts === 'function' && policy?.allowsFeature('local-fonts') !== false) list = await globalThis.queryLocalFonts().then(found => [...new Set(found.map(f => f.family))].map(name => ({name})), () => null);
    const complete = Array.isArray(list) && list.length > 0;
    installedList = (complete ? list : COMMON_INSTALLED.filter(installedTest).map(name => ({name}))).filter(f => f && typeof f.name === 'string' && cleanName(f.name) === f.name);
    installedList.complete = complete; emit('installed'); return installedList;
  }
  async function loadWebIndex() {
    if (webIndex) return webIndex; const list = await request('font-library'); if (!Array.isArray(list)) throw Error('The font list could not be read. Try again later.');
    const known = new Set(catalog.map(f => f.id)); webIndex = list.filter(f => f && typeof f.id === 'string' && typeof f.name === 'string' && !known.has(f.id)); emit('web'); return webIndex;
  }
  /** Turns a search result from the open-font index into a family, pinned and remembered. */
  async function addFromWeb(id) {
    await open(); const known = web.get('web:' + id); if (known) return known;
    const record = await request('font-family', {id});
    if (!record?.files || !record.sub || !/^@fontsource(-variable)?\/[a-z0-9-]+$/.test(record.pkg) || !Array.isArray(record.w)) throw Error('This font could not be read. Try another one.');
    const family = addWeb({...record, cat: [webIndex?.find(f => f.id === id)?.category].filter(Boolean)});
    if (web.has(family.key)) await write([['meta', 'web', [...web.values()].map(f => f.record)]]).catch(() => {});
    emit('web'); return family;
  }
  /** Library families that look closest to a missing font, judged by its name and fallback. */
  function similar(stack) {
    const all = stackNames(stack), name = lower(all[0] || ''), generic = lower(all.at(-1) || '');
    const guess = [[/script|brush|signature|callig|american years|yesteryear/, 'script'], [/black|heavy|impact|poster|logo|bold/, 'logo'], [/gothic|fraktur|blackletter|old english/, 'gothic'], [/pixel|game|arcade|bit/, 'gaming'], [/hand|marker|note|pen/, 'handwritten'], [/comic|toon|kid/, 'cartoon'],
      [/serif|roman|garamond|didot|bodoni/, 'serif']].find(([pattern]) => pattern.test(name))?.[1] || {cursive: 'script', serif: 'serif'}[generic] || 'modern';
    return catalog.filter(f => f.bundled && f.cat.includes(guess)).slice(0, 3);
  }
  function search(query, category) {
    const terms = lower(query || '').split(/\s+/).filter(Boolean), labels = Object.fromEntries(CATEGORIES.map(([id, label]) => [id, lower(label)]));
    const match = f => { const hay = lower(f.name) + ' ' + f.cat.map(c => c + ' ' + (labels[c] || '')).join(' '); return terms.every(term => hay.includes(term)); };
    const rank = f => (!terms.length ? 0 : lower(f.name).startsWith(terms[0]) ? 0 : lower(f.name).includes(terms[0]) ? 1 : 2);
    return [...(category ? [] : uploads.values()), ...catalog, ...(category ? [] : web.values())].filter(f => (!category || f.cat.includes(category)) && match(f)).map((f, i) => [rank(f), i, f]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(item => item[2]);
  }
  function searchWeb(query) { const term = lower(query || '').trim(); return !term || !webIndex ? [] : webIndex.filter(f => lower(f.name).includes(term) && !web.has('web:' + f.id)).slice(0, 60); }

  return {open, isOpen: () => opened, catalog, load, prepare, status, resolve, byKey, offlineReady, search, searchWeb, similar, setFavourite, addRecent, addFile, removeUpload, loadInstalled, loadWebIndex, addFromWeb, installedFamily,
    isFavourite: key => favourites.includes(key), favourites: () => favourites.map(byKey).filter(Boolean), recents: () => recents.map(byKey).filter(Boolean), uploads: () => [...uploads.values()], installed: () => installedList,
    webReady: () => Boolean(webIndex), covers: (family, text) => !family?.record || subsetsFor(family.record, text).uncovered === 0, offline: () => now() < offlineUntil, retryOnline: () => { offlineUntil = 0; },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); }};
}

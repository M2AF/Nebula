// Margin E-Books: a library and e-book reader built on foliate-js (vendored in ./foliate, MIT), with Read Aloud.
// Nebula's main process owns the files: this page asks for a book (by dialog or library id) and gets its bytes; it
// sends back only reading state. Read Aloud sends one sentence at a time to Nebula's Kokoro voice (or uses a Windows
// voice when Kokoro is not downloaded) and highlights the sentence being read.
import {makeBook} from './foliate/view.js';
import {configure, ZipReader, BlobReader, TextWriter} from './foliate/vendor/zip.js';
import {icon} from './icons.js';
import {makeTextBook, makeHtmlBook} from './text-book.js';

const $ = id => document.getElementById(id);
const textFormats = new Set(['txt']), htmlFormats = new Set(['html', 'htm', 'xhtml']);
let nextId = 1;
const pending = new Map();

function post(data) { window.parent.postMessage({marginEbooks: true, ...data}, '*'); }
/** Ask Nebula (the panel host, then main) to do something; resolves with its reply. */
function request(action, data = {}) {
  const id = String(nextId++);
  return new Promise((resolve, reject) => { pending.set(id, {resolve, reject}); post({...data, type: 'request', id, action}); });
}
const setJob = (text, error = false) => { $('job').textContent = text || ''; $('job').classList.toggle('error', error); };
const languageText = value => !value ? '' : typeof value === 'string' ? value : Object.values(value)[0] || '';
const contributor = value => Array.isArray(value) ? value.map(contributor).filter(Boolean).join(', ') : typeof value === 'string' ? value : languageText(value?.name);
const percent = value => Math.round((value || 0) * 100) + '%';

for (const button of document.querySelectorAll('[data-icon]')) button.insertAdjacentHTML('afterbegin', icon(button.dataset.icon));

// ---- Preferences (this frame's own storage) ----
const defaults = {fontSize: 100, font: 'book', spacing: '1.55', theme: 'app', flow: 'paginated', columns: '2', width: '720', voice: '', speed: '1'};
let prefs = {...defaults};
try { prefs = {...defaults, ...JSON.parse(localStorage.getItem('margin-ebooks-prefs') || '{}')}; } catch {}
const savePrefs = () => localStorage.setItem('margin-ebooks-prefs', JSON.stringify(prefs));
const pageThemes = {light: ['#ffffff', '#1d1d1f', '#0b57d0'], sepia: ['#f4ecd8', '#4b3a26', '#8a4b10'], dark: ['#121316', '#e3e3e3', '#8ab4f8']};
function pageColors() {
  if (prefs.theme !== 'app') return pageThemes[prefs.theme] || pageThemes.light;
  const css = getComputedStyle(document.documentElement);
  return [css.getPropertyValue('--bg').trim() || '#111318', css.getPropertyValue('--text').trim() || '#eef1f5', css.getPropertyValue('--me-text').trim() || '#ff9a52'];
}
function bookCss() {
  const [bg, fg, link] = pageColors();
  const dark = (() => { const m = /^#?([0-9a-f]{6})$/i.exec(bg); if (!m) return true; const n = parseInt(m[1], 16); return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) < 128; })();
  const family = {serif: 'Georgia, "Iowan Old Style", "Times New Roman", serif', sans: '"Segoe UI", Inter, system-ui, sans-serif'}[prefs.font];
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html { color-scheme: ${dark ? 'dark' : 'light'}; color: ${fg} !important; background: none !important; font-size: ${prefs.fontSize}% !important; }
    body { background: none !important; color: inherit !important; }
    p, li, blockquote, dd, div, span, h1, h2, h3, h4, h5, h6, td, th, figcaption { color: inherit !important; }
    a:any-link { color: ${link} !important; }
    ${family ? `html, body, p, li, blockquote, dd, div, span, td, th { font-family: ${family} !important; }` : ''}
    p, li, blockquote, dd { line-height: ${prefs.spacing} !important; hanging-punctuation: allow-end last; widows: 2; orphans: 2; }
    [align="left"] { text-align: left; } [align="right"] { text-align: right; } [align="center"] { text-align: center; }
    pre { white-space: pre-wrap !important; }
    img, svg, video { max-width: 100%; height: auto; }
    aside[epub|type~="endnote"], aside[epub|type~="footnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
    ::highlight(nebula-reading) { background-color: ${dark ? 'rgb(254 121 32 / .38)' : 'rgb(254 121 32 / .28)'}; }
  `;
}

// ---- Theme and host messages ----
window.addEventListener('message', event => {
  if (event.source !== window.parent || !event.data?.nebulaEbooks) return;
  const data = event.data;
  if (data.type === 'theme' && typeof data.css === 'string') { $('theme').textContent = data.css; applyDisplay(); }
  if (data.type === 'expanded') { $('me-minimize').hidden = $('me-expand').hidden = $('me-close').hidden = false; $('me-expand').innerHTML = icon(data.value ? 'restore' : 'expand'); $('me-expand').title = data.value ? 'Restore Margin E-Books' : 'Expand Margin E-Books'; }
  if (data.type === 'reply') { const item = pending.get(data.id); if (!item) return; pending.delete(data.id); data.error ? item.reject(Error(data.error)) : item.resolve(data.value); }
  if (data.type === 'open' && data.book) void openBook(data.book);
  if (data.type === 'standalone-drag' && data.enabled && !document.body.dataset.standaloneDrag) {
    document.body.dataset.standaloneDrag = '1';
    const hdr = document.querySelector('.me-header');
    if (hdr) {
      let dragId = null;
      const interactive = 'button,input,select,textarea,a,[role="button"],[tabindex]';
      hdr.addEventListener('pointerdown', e => { if (e.button !== 0 || e.target.closest(interactive)) return; dragId = e.pointerId; try { hdr.setPointerCapture(dragId); } catch {} post({ type: 'window-drag', phase: 'start' }); });
      hdr.addEventListener('pointermove', e => { if (dragId !== e.pointerId) return; post({ type: 'window-drag', phase: 'move' }); });
      const endDrag = e => { if (dragId !== e.pointerId) return; try { hdr.releasePointerCapture(dragId); } catch {} dragId = null; post({ type: 'window-drag', phase: 'end' }); };
      hdr.addEventListener('pointerup', endDrag); hdr.addEventListener('pointercancel', endDrag);
      hdr.addEventListener('dblclick', e => { if (e.target.closest(interactive)) return; post({ type: 'window-drag', phase: 'toggle-maximize' }); });
    }
  }
  if (data.type === 'persist') void savePosition(true);
});
$('me-minimize').onclick = () => post({type: 'host-action', action: 'minimize'});
$('me-expand').onclick = () => post({type: 'host-action', action: 'expand'});
$('me-close').onclick = () => post({type: 'host-action', action: 'close'});

// ---- Library ----
function showView(name) {
  document.body.dataset.view = name;
  $('library').hidden = name !== 'library';
  $('reader').hidden = name !== 'reader';
}
function coverElement(book) {
  const cover = document.createElement('div');
  cover.className = 'cover';
  if (book.cover) { const img = document.createElement('img'); img.src = book.cover; img.alt = ''; cover.append(img); }
  else {
    const generated = document.createElement('div'); generated.className = 'generated';
    const title = document.createElement('b'); title.textContent = book.title || book.name;
    const author = document.createElement('i'); author.textContent = book.author || '';
    generated.append(title, author); cover.append(generated);
  }
  const badge = document.createElement('span'); badge.className = 'badge'; badge.textContent = book.format || '';
  cover.append(badge);
  return cover;
}
async function renderLibrary() {
  let books = [];
  try { books = await request('library'); } catch (error) { setJob(error.message, true); }
  void renderFolder();
  const list = $('library-list');
  list.replaceChildren(...books.map(bookCard));
  $('library-empty').hidden = books.length > 0;
  // Books the library folder added have not been opened yet: read each once for its title, author and cover.
  detailQueue = books.filter(book => !book.title && !book.missing && book.id !== detailActive);
  void fillDetails();
}
function bookCard(book) {
  const item = document.createElement('div'); item.setAttribute('role', 'listitem'); item.dataset.id = book.id;
  const card = document.createElement('button');
  card.type = 'button'; card.className = 'card' + (book.missing ? ' missing' : '');
  card.title = book.missing ? `${book.name} was moved or deleted` : `${book.title || book.name}\n${book.name} · ${book.folder}`;
  const meta = document.createElement('div'); meta.className = 'meta';
  const title = document.createElement('span'); title.className = 'title'; title.textContent = book.title || book.name;
  const author = document.createElement('span'); author.className = 'author'; author.textContent = book.author || book.folder || '';
  const bar = document.createElement('div'); bar.className = 'bar'; const fill = document.createElement('span'); fill.style.width = percent(book.fraction); bar.append(fill);
  const state = document.createElement('span'); state.className = 'state';
  state.textContent = book.missing ? 'File moved or deleted' : book.fraction ? `${percent(book.fraction)} read${book.chapter ? ' · ' + book.chapter : ''}` : 'Not started';
  meta.append(title, author, bar, state);
  card.append(coverElement(book), meta);
  card.onclick = () => { if (!book.missing) void openFromLibrary(book.id); };
  const remove = document.createElement('button');
  remove.type = 'button'; remove.className = 'remove'; remove.innerHTML = icon('close', 14);
  remove.title = 'Remove from library (the file is kept)'; remove.setAttribute('aria-label', `Remove ${book.title || book.name} from library`);
  remove.onclick = async event => { event.stopPropagation(); await request('remove', {book: book.id}).catch(error => setJob(error.message, true)); void renderLibrary(); };
  item.append(card, remove);
  return item;
}
/** Swap one card for a fresh one, keeping keyboard focus on it. */
function refreshCard(book) {
  const old = [...$('library-list').children].find(item => item.dataset.id === book.id); if (!old) return;
  const focused = old.contains(document.activeElement), next = bookCard(book);
  old.replaceWith(next);
  if (focused) next.querySelector('.card').focus();
}

// ---- Library folder ----
async function renderFolder() {
  const folder = await request('folder').catch(() => null);
  $('folder-name').textContent = folder?.name || 'Library folder';
  $('folder-button').title = !folder ? 'Choose your library folder: every e-book in it shows here'
    : folder.missing ? `Library folder: ${folder.name} cannot be found (is its drive connected?). Choose another folder`
    : `Library folder: ${folder.name}. Choose another folder`;
  $('folder-button').setAttribute('aria-label', folder ? `Library folder ${folder.name}${folder.missing ? ', not found' : ''}` : 'Library folder');
  $('folder-button').classList.toggle('missing', Boolean(folder?.missing));
}
async function chooseFolder() {
  setJob('');
  try {
    const result = await request('choose-folder');
    if (!result) return;
    setJob(result.added ? `Added ${result.added} ${result.added === 1 ? 'book' : 'books'} from ${result.name}` : `No new e-books in ${result.name}`);
    await renderLibrary();
  } catch (error) { setJob(error.message, true); }
}

/** Title, author and cover for books never opened, one at a time while the library is showing. A book that cannot be
 *  read keeps its file name as its title, so it is not tried again. */
let detailQueue = [], filling = false, detailActive = null;
async function fillDetails() {
  if (filling) return;
  filling = true;
  try {
    while (detailQueue.length && document.body.dataset.view === 'library') {
      const book = detailQueue.shift();
      detailActive = book.id;
      const patch = await readDetails(book).catch(() => null) || {title: stemOf(book.name)};
      detailActive = null;
      if (document.body.dataset.view !== 'library') break;
      await request('update', {book: book.id, patch}).catch(() => {});
      refreshCard({...book, ...patch});
    }
  } finally { filling = false; detailActive = null; }
}
const stemOf = name => String(name || '').replace(/(\.fb2)?\.[^.]+$/i, '') || 'book';
async function readDetails(book) {
  const data = await request('peek', {book: book.id});
  if (!data) return null;
  const {name, format, bytes} = data;
  const parsed = textFormats.has(format) ? makeTextBook(bytes, name) : htmlFormats.has(format) ? makeHtmlBook(bytes, name)
    : await makeBook(new File([bytes], stemOf(name) + '.' + format));
  try {
    const rawTitle = languageText(parsed.metadata?.title) || stemOf(name);
    const patch = {title: rawTitle.toLowerCase().endsWith('.' + format) ? rawTitle.slice(0, -format.length - 1) : rawTitle, author: contributor(parsed.metadata?.author)};
    try { const blob = await parsed.getCover?.(); if (blob) patch.cover = await thumbnail(blob); } catch {}
    return patch;
  } finally { parsed.destroy?.(); }
}

// ---- Opening books ----
let current = null; // {id, entry, view, book, bookmarks}
async function openDialog() {
  setJob('');
  try {
    const result = await request('open-dialog');
    if (!result || result.handedOff) return;
    await openBook(result);
  } catch (error) { setJob(error.message, true); }
}
async function openFromLibrary(id) {
  setJob('Opening…');
  try { await openBook(await request('open-book', {book: id})); }
  catch (error) { setJob(error.message, true); void renderLibrary(); }
}

/** DRM-locked books cannot be read by any open reader; say so plainly instead of showing garbage. */
async function drmCheck(file, format) {
  const head = new Uint8Array(await file.slice(0, 96).arrayBuffer());
  if (head[0] === 0xea && String.fromCharCode(...head.slice(1, 7)) === 'DRMION') return 'This is a DRM-protected Kindle (KFX) book.';
  if (String.fromCharCode(...head.slice(60, 68)) === 'BOOKMOBI') {
    const view = new DataView(await file.slice(0, 1024 * 64).arrayBuffer());
    const record0 = view.getUint32(78);
    if (record0 + 14 <= view.byteLength && view.getUint16(record0 + 12) !== 0) return 'This Kindle book is DRM-protected.';
  }
  if (format === 'epub' && head[0] === 0x50 && head[1] === 0x4b) {
    configure({useWebWorkers: false});
    const reader = new ZipReader(new BlobReader(file));
    try {
      const entries = await reader.getEntries();
      const names = new Set(entries.map(entry => entry.filename));
      if (names.has('META-INF/rights.xml')) return 'This EPUB is protected with Adobe DRM.';
      if (names.has('META-INF/license.lcpl')) return 'This EPUB is protected with Readium LCP.';
      const encryption = entries.find(entry => entry.filename === 'META-INF/encryption.xml');
      if (encryption) {
        const xml = await encryption.getData(new TextWriter());
        const algorithms = [...xml.matchAll(/Algorithm\s*=\s*["']([^"']+)["']/g)].map(match => match[1]);
        const fontObfuscation = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];
        if (algorithms.some(algorithm => !fontObfuscation.includes(algorithm) && !/xmldsig|c14n/i.test(algorithm))) return 'This EPUB is DRM-protected.';
      }
    } finally { await reader.close().catch(() => {}); }
  }
  return null;
}

function closeBook() {
  stopSpeech();
  if (current?.view) { current.view.close(); current.view.remove(); }
  current?.book?.destroy?.();
  current = null;
  $('book').replaceChildren();
  $('reader-message').hidden = true;
  $('side-contents').replaceChildren(); $('side-bookmarks').replaceChildren(); $('search-results').replaceChildren();
}

async function openBook({id, name, format, bytes, entry}) {
  await savePosition(true);
  closeBook();
  showView('reader');
  $('book-name').textContent = entry?.title || name;
  $('chapter-name').textContent = '';
  setJob('Opening…');
  try {
    // foliate-js tells some formats apart by extension; give it the real name with a lower-case one.
    const stem = name.replace(/(\.fb2)?\.[^.]+$/i, '') || 'book';
    const file = new File([bytes], stem + '.' + format);
    const drm = await drmCheck(file, format);
    if (drm) throw Error(drm + ' Margin E-Books can open books without DRM, such as those from Project Gutenberg, Standard Ebooks, Humble Bundle or your own files. Kindle books bought from Amazon stay readable in the Kindle app.');
    const view = document.createElement('foliate-view');
    $('book').append(view);
    const book = textFormats.has(format) ? makeTextBook(bytes, name) : htmlFormats.has(format) ? makeHtmlBook(bytes, name) : null;
    try { await view.open(book || file); }
    catch (error) { throw Error(/not supported/i.test(error?.message) ? `${name} could not be read as ${format.toUpperCase()}. The file may be damaged or in another format.` : `${name} could not be opened: ${error.message}`); }
    current = {id, entry, view, book: view.book, bookmarks: Array.isArray(entry?.bookmarks) ? entry.bookmarks : []};
    view.addEventListener('relocate', onRelocate);
    view.addEventListener('load', ({detail: {doc}}) => doc.addEventListener('keydown', onKey));
    // Links out of a book open nowhere: the reader has no network.
    view.addEventListener('external-link', event => { event.preventDefault(); setJob('Links to the web are not opened from books.'); });
    view.book.transformTarget?.addEventListener('data', ({detail}) => { detail.data = Promise.resolve(detail.data).catch(() => ''); });
    applyDisplay();
    await view.init({lastLocation: entry?.location || null, showTextStart: !entry?.location});
    const rawTitle = languageText(view.book.metadata?.title) || name;
    const title = rawTitle.toLowerCase().endsWith('.' + format) ? rawTitle.slice(0, -format.length - 1) : rawTitle;
    const author = contributor(view.book.metadata?.author);
    $('book-name').textContent = title;
    renderContents();
    renderBookmarks();
    setJob('');
    $('read-button').disabled = view.isFixedLayout && !textFormats.has(format);
    void saveDetails(title, author);
  } catch (error) {
    if (current?.view) { current.view.close(); }
    current = null;
    $('book').replaceChildren();
    $('reader-message').textContent = error.message;
    $('reader-message').classList.add('error');
    $('reader-message').hidden = false;
    setJob('');
  }
}

/** Title, author and a small cover for the library card, the first time a book is opened. */
async function saveDetails(title, author) {
  const target = current; if (!target) return;
  const patch = {title, author};
  if (!target.entry?.cover) try {
    const blob = await target.book.getCover?.();
    if (blob) patch.cover = await thumbnail(blob);
  } catch {}
  await request('update', {book: target.id, patch}).catch(() => {});
}
async function thumbnail(blob) {
  const bitmap = await createImageBitmap(blob);
  const width = 240, height = Math.round(bitmap.height * width / bitmap.width);
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = Math.min(height, 480);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

// ---- Position ----
let saveTimer = null, lastLocation = null;
function onRelocate({detail}) {
  lastLocation = detail;
  const fraction = detail.fraction || 0;
  $('progress').value = String(fraction);
  const where = detail.pageItem ? `Page ${detail.pageItem.label}` : detail.location ? `Loc ${detail.location.current + 1} of ${detail.location.total}` : '';
  $('progress-text').textContent = percent(fraction) + (where ? ' · ' + where : '');
  $('progress-text').title = $('progress-text').textContent;
  $('chapter-name').textContent = detail.tocItem?.label?.trim() || '';
  markCurrentContents(detail.tocItem?.href);
  syncBookmarkButton();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void savePosition(), 800);
}
async function savePosition(now = false) {
  clearTimeout(saveTimer);
  if (!current || !lastLocation?.cfi) return;
  const patch = {location: lastLocation.cfi, fraction: lastLocation.fraction || 0, chapter: lastLocation.tocItem?.label?.trim() || ''};
  if (now || patch.location !== current.savedLocation) {
    current.savedLocation = patch.location;
    await request('update', {book: current.id, patch}).catch(() => {});
  }
}

// ---- Contents, bookmarks, search ----
function renderContents() {
  const panel = $('side-contents'); panel.replaceChildren();
  const toc = current?.book?.toc || [];
  if (!toc.length) { const empty = document.createElement('p'); empty.className = 'side-empty'; empty.textContent = 'This book has no table of contents.'; panel.append(empty); return; }
  const build = (items, parent) => {
    for (const item of items) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'toc-item'; button.textContent = item.label?.trim() || 'Untitled'; button.dataset.href = item.href || '';
      button.onclick = () => { if (item.href) void current?.view.goTo(item.href); if (matchMedia('(max-width: 820px)').matches) toggleSide(false); };
      parent.append(button);
      if (item.subitems?.length) { const group = document.createElement('div'); group.className = 'toc-group'; parent.append(group); build(item.subitems, group); }
    }
  };
  build(toc, panel);
}
function markCurrentContents(href) {
  for (const button of $('side-contents').querySelectorAll('.toc-item')) {
    const on = Boolean(href) && button.dataset.href === href;
    button.classList.toggle('current', on);
    if (on && !$('side').hidden) button.scrollIntoView({block: 'nearest'});
  }
}
/** The bookmark on the page now: its start lies inside the visible range. */
function atBookmark() {
  const range = lastLocation?.range;
  if (!current || !range) return null;
  return current.bookmarks.find(mark => {
    if (mark.location === lastLocation.cfi) return true;
    try {
      const resolved = current.view.resolveCFI(mark.location);
      if (resolved?.index !== lastLocation.index) return false;
      const anchor = resolved.anchor(range.startContainer.ownerDocument);
      const node = anchor?.startContainer ?? anchor, offset = anchor?.startContainer ? anchor.startOffset : 0;
      return Boolean(node) && range.comparePoint(node, offset) === 0;
    } catch { return false; }
  }) || null;
}
function syncBookmarkButton() {
  const on = Boolean(atBookmark());
  $('bookmark-button').setAttribute('aria-pressed', String(on));
  $('bookmark-button').innerHTML = icon(on ? 'bookmarked' : 'bookmark');
  $('bookmark-button').title = on ? 'Remove the bookmark on this page' : 'Bookmark this page';
}
async function toggleBookmark() {
  if (!current || !lastLocation?.cfi) return;
  const existing = atBookmark();
  if (existing) current.bookmarks = current.bookmarks.filter(mark => mark !== existing);
  else {
    const snippet = lastLocation.range?.toString().replace(/\s+/g, ' ').trim().slice(0, 90) || '';
    current.bookmarks = [...current.bookmarks, {location: lastLocation.cfi, label: snippet || lastLocation.tocItem?.label || 'Bookmark', fraction: lastLocation.fraction || 0, createdAt: Date.now()}]
      .sort((a, b) => a.fraction - b.fraction);
  }
  await request('update', {book: current.id, patch: {bookmarks: current.bookmarks}}).catch(error => setJob(error.message, true));
  renderBookmarks(); syncBookmarkButton();
}
function renderBookmarks() {
  const panel = $('side-bookmarks'); panel.replaceChildren();
  if (!current?.bookmarks.length) { const empty = document.createElement('p'); empty.className = 'side-empty'; empty.textContent = 'No bookmarks yet. Use the bookmark button in the header to mark a page.'; panel.append(empty); return; }
  for (const mark of current.bookmarks) {
    const row = document.createElement('div'); row.className = 'mark-item';
    const go = document.createElement('button'); go.type = 'button'; go.className = 'toc-item';
    go.textContent = mark.label; const small = document.createElement('small'); small.textContent = percent(mark.fraction); go.append(small);
    go.onclick = () => void current?.view.goTo(mark.location);
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'icon'; remove.innerHTML = icon('trash', 15); remove.setAttribute('aria-label', 'Delete bookmark'); remove.title = 'Delete bookmark';
    remove.onclick = async () => { current.bookmarks = current.bookmarks.filter(item => item !== mark); await request('update', {book: current.id, patch: {bookmarks: current.bookmarks}}).catch(() => {}); renderBookmarks(); syncBookmarkButton(); };
    row.append(go, remove); panel.append(row);
  }
}
let searchRun = 0;
async function search(query) {
  const run = ++searchRun, results = $('search-results');
  results.replaceChildren();
  current?.view.clearSearch();
  if (!current || !query.trim()) return;
  const status = document.createElement('p'); status.className = 'side-empty'; status.textContent = 'Searching…'; results.append(status);
  let count = 0;
  const add = (item, label) => {
    const row = document.createElement('div'); row.className = 'result'; row.setAttribute('role', 'listitem');
    const go = document.createElement('button'); go.type = 'button'; go.className = 'toc-item';
    const {pre = '', match = '', post = ''} = item.excerpt || {};
    go.append(pre, Object.assign(document.createElement('mark'), {textContent: match}), post);
    if (label) go.append(Object.assign(document.createElement('small'), {textContent: label}));
    go.onclick = () => void current?.view.goTo(item.cfi);
    row.append(go); results.insertBefore(row, status); count++;
  };
  try {
    for await (const result of current.view.search({query})) {
      if (run !== searchRun) return;
      if (result === 'done') break;
      if (result.subitems) for (const item of result.subitems) { add(item, result.label); if (count >= 300) break; }
      if (result.progress != null) status.textContent = `Searching… ${percent(result.progress)}`;
      if (count >= 300) break;
    }
  } catch (error) { status.textContent = error.message; return; }
  if (run === searchRun) status.textContent = count ? `${count >= 300 ? '300+' : count} result${count === 1 ? '' : 's'}` : 'No results.';
}
function toggleSide(force) {
  const open = force ?? $('side').hidden;
  $('side').hidden = !open;
  $('contents-button').setAttribute('aria-expanded', String(open));
}
for (const tab of document.querySelectorAll('[data-side]')) tab.onclick = () => {
  for (const other of document.querySelectorAll('[data-side]')) other.setAttribute('aria-selected', String(other === tab));
  for (const name of ['contents', 'bookmarks', 'search']) $('side-' + name).hidden = name !== tab.dataset.side;
  if (tab.dataset.side === 'search') $('search-input').focus();
};
// No <form>: the sandbox does not allow form submission.
$('search-input').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void search($('search-input').value); } });
$('search-button').onclick = () => void search($('search-input').value);

// ---- Display settings ----
function applyDisplay() {
  const [bg] = pageColors();
  document.documentElement.style.setProperty('--page-bg', bg);
  $('font-size').textContent = prefs.fontSize + '%';
  for (const group of document.querySelectorAll('[data-pref]'))
    for (const button of group.querySelectorAll('button')) button.setAttribute('aria-pressed', String(String(prefs[group.dataset.pref]) === button.dataset.value));
  const renderer = current?.view?.renderer;
  if (!renderer) return;
  renderer.setStyles?.(bookCss());
  if (!current.view.isFixedLayout) {
    renderer.setAttribute('flow', prefs.flow);
    renderer.setAttribute('max-column-count', prefs.columns);
    renderer.setAttribute('max-inline-size', prefs.width + 'px');
    renderer.setAttribute('gap', '6%');
    renderer.setAttribute('margin', '44px');
  }
}
for (const group of document.querySelectorAll('[data-pref]'))
  for (const button of group.querySelectorAll('button')) button.onclick = () => { prefs[group.dataset.pref] = button.dataset.value; savePrefs(); applyDisplay(); };
$('font-smaller').onclick = () => { prefs.fontSize = Math.max(60, prefs.fontSize - 10); savePrefs(); applyDisplay(); };
$('font-bigger').onclick = () => { prefs.fontSize = Math.min(240, prefs.fontSize + 10); savePrefs(); applyDisplay(); };
function toggleDisplay(force) {
  const open = force ?? $('display').hidden;
  $('display').hidden = !open;
  $('display-button').setAttribute('aria-expanded', String(open));
}

// ---- Navigation ----
function onKey(event) {
  if (event.target?.closest?.('input, select, textarea') || event.ctrlKey || event.altKey || event.metaKey) return;
  const view = current?.view; if (!view) return;
  if (['ArrowLeft', 'PageUp'].includes(event.key)) { event.preventDefault(); void view.goLeft(); }
  else if (['ArrowRight', 'PageDown'].includes(event.key) || (event.key === ' ' && prefs.flow === 'paginated')) { event.preventDefault(); void view.goRight(); }
  else if (event.key === 'Escape') { toggleDisplay(false); }
}
document.addEventListener('keydown', onKey);
$('prev').onclick = () => void current?.view.goLeft();
$('next').onclick = () => void current?.view.goRight();
$('progress').oninput = event => void current?.view.goToFraction(Number(event.target.value));
$('open').onclick = () => void openDialog();
$('open-empty').onclick = () => void openDialog();
$('folder-button').onclick = () => void chooseFolder();
$('folder-empty').onclick = () => void chooseFolder();
$('library-button').onclick = async () => { await savePosition(true); closeBook(); showView('library'); $('book-name').textContent = 'Library'; $('chapter-name').textContent = ''; setJob(''); void renderLibrary(); };
$('contents-button').onclick = () => toggleSide();
$('bookmark-button').onclick = () => void toggleBookmark();
$('display-button').onclick = () => toggleDisplay();
document.addEventListener('pointerdown', event => { if (!$('display').hidden && !event.target.closest('#display, #display-button')) toggleDisplay(false); });

// ---- Read Aloud ----
// foliate-js's TTS walks the section block by block (paragraphs, headings) and gives each block as SSML with a <mark>
// before every sentence. Each sentence is spoken on its own; when it starts, its mark is set, which highlights it and
// turns the page when needed. Kokoro audio for the next sentences is made while the current one plays. When the last
// sentence of a block starts (its highlight already set), the walker moves on to the next block early so that block's
// first sentences are ready too; `upcoming` holds it (null: the section ended there).
const speech = {active: false, paused: false, run: 0, engine: null, kokoro: false, ctx: null, source: null, resolve: null, queue: [], index: 0, upcoming: undefined};
const synthCache = new Map();
const readingLabel = () => speech.engine === 'kokoro' ? 'Reading · Kokoro' : 'Reading · Windows voice';
function setSpeechStatus(text, error = false) { $('speech-status').textContent = text || ''; $('speech-status').classList.toggle('error', error); }

async function loadVoices() {
  let info = null;
  try { info = await request('voice'); } catch {}
  speech.kokoro = Boolean(info?.status?.installed);
  const select = $('speech-voice'); select.replaceChildren();
  if (speech.kokoro) {
    const groups = new Map();
    for (const voice of info.status.voices || []) {
      const label = `${{US: 'American', GB: 'British'}[voice.accent] || voice.accent} ${String(voice.gender).toLowerCase()}`;
      if (!groups.has(label)) groups.set(label, Object.assign(document.createElement('optgroup'), {label: 'Kokoro · ' + label}));
      groups.get(label).append(new Option(voice.name + (voice.featured ? ' ★' : ''), 'k:' + voice.id));
    }
    select.append(...groups.values());
  }
  const system = typeof speechSynthesis !== 'undefined' ? speechSynthesis.getVoices() : [];
  if (system.length) {
    const group = Object.assign(document.createElement('optgroup'), {label: 'Windows voices'});
    for (const voice of system) group.append(new Option(voice.name.replace(/^Microsoft /, '').replace(/ - .*$/, ''), 's:' + voice.voiceURI));
    select.append(group);
  }
  const has = value => [...select.options].some(option => option.value === value);
  const systemDefault = system.find(v => v.name === info?.systemVoice) || system.find(v => v.default) || system[0];
  select.value = has(prefs.voice) ? prefs.voice : speech.kokoro && has('k:' + info?.voice) ? 'k:' + info.voice : speech.kokoro ? 'k:af_heart' : systemDefault ? 's:' + systemDefault.voiceURI : '';
  if (!select.value && select.options.length) select.selectedIndex = 0;
  const speeds = [...$('speech-speed').options].map(option => option.value);
  $('speech-speed').value = speeds.includes(prefs.speed) ? prefs.speed : speeds.includes(String(info?.speed)) ? String(info.speed) : '1';
  $('speech-kokoro').hidden = speech.kokoro;
  $('speech-kokoro').title = 'Kokoro natural voices run on this PC. Download them in Settings → Images & voice.';
  return select.options.length > 0;
}
if (typeof speechSynthesis !== 'undefined') speechSynthesis.addEventListener?.('voiceschanged', () => { if (!speech.active && !$('speech').hidden) void loadVoices(); });

function highlight(range) {
  try { const win = range.startContainer.ownerDocument.defaultView; win.CSS.highlights.set('nebula-reading', new win.Highlight(range)); } catch {}
  void current?.view.renderer.scrollToAnchor?.(range, true);
}
function clearHighlight() {
  for (const {doc} of current?.view?.renderer?.getContents?.() || []) try { doc.defaultView.CSS.highlights.delete('nebula-reading'); } catch {}
}
/** [{mark, text}] from one block's SSML (undefined → null: the walker is at the end of the section). */
function sentences(ssml) {
  if (ssml === undefined || ssml === null) return null;
  const doc = new DOMParser().parseFromString(ssml, 'application/xml');
  const list = []; let item = {mark: null, text: ''};
  const walk = node => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) item.text += child.nodeValue;
      else if (child.nodeType === 1 && child.localName === 'mark') { if (item.text.trim()) list.push(item); item = {mark: child.getAttribute('name'), text: ''}; }
      else if (child.nodeType === 1) walk(child);
    }
  };
  walk(doc.documentElement);
  if (item.text.trim()) list.push(item);
  return list.map(entry => ({...entry, text: entry.text.replace(/\s+/g, ' ').trim()})).filter(entry => /[\p{L}\p{N}]/u.test(entry.text));
}
const voiceChoice = () => $('speech-voice').value || '';
const speedChoice = () => Number($('speech-speed').value) || 1;
function synth(text) {
  const key = voiceChoice() + '|' + speedChoice() + '|' + text;
  if (!synthCache.has(key)) {
    const promise = request('speak', {text, voice: voiceChoice().slice(2), speed: speedChoice()});
    promise.catch(() => synthCache.delete(key));
    synthCache.set(key, promise);
    while (synthCache.size > 16) synthCache.delete(synthCache.keys().next().value);
  }
  return synthCache.get(key);
}
function base64Bytes(base64) { const binary = atob(base64), bytes = new Uint8Array(binary.length); for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i); return bytes; }

async function playKokoro(text, run) {
  const result = await synth(text);
  if (run !== speech.run) return false;
  speech.ctx ??= new AudioContext();
  const buffer = await speech.ctx.decodeAudioData(base64Bytes(result.wavBase64).buffer);
  if (run !== speech.run) return false;
  await new Promise(resolve => {
    const source = speech.ctx.createBufferSource();
    source.buffer = buffer; source.connect(speech.ctx.destination);
    source.onended = () => resolve(); speech.source = source; speech.resolve = resolve;
    source.start();
  });
  speech.source = null; speech.resolve = null;
  return run === speech.run;
}
function playSystem(text, run) {
  return new Promise(resolve => {
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = speechSynthesis.getVoices().find(v => 's:' + v.voiceURI === voiceChoice());
    if (voice) utterance.voice = voice;
    utterance.rate = speedChoice();
    utterance.onend = utterance.onerror = () => resolve(run === speech.run);
    speech.resolve = () => resolve(false);
    speechSynthesis.speak(utterance);
  });
}

/** The next block with something to say, turning to the next section at the end of one; null at the end of the book. */
async function advanceBlock() {
  const view = current?.view;
  for (let guard = 0; view && guard < 2000; guard++) {
    let block;
    if (speech.upcoming !== undefined) { block = speech.upcoming; speech.upcoming = undefined; }
    else block = sentences(view.tts.next());
    if (block === null) {
      const {index} = view.renderer.getContents()[0] || {};
      if (index == null || index >= view.book.sections.length - 1) return null;
      await view.renderer.nextSection();
      await view.initTTS('sentence', highlight);
      block = sentences(view.tts.start());
      if (block === null) continue; // a section with no text: on to the next
    }
    if (block.length) return block;
  }
  return null;
}
/** Undo an early move to the next block, so the walker (and the highlight ranges) are back on the current block. */
function settleWalker() {
  if (speech.upcoming === undefined) return;
  if (speech.upcoming !== null) current?.view.tts.prev();
  speech.upcoming = undefined;
}

async function speakLoop(run) {
  while (run === speech.run) {
    if (speech.index >= speech.queue.length) {
      const next = await advanceBlock().catch(() => null);
      if (run !== speech.run) return;
      if (!next) { stopSpeech('Finished reading.'); return; }
      speech.queue = next; speech.index = 0;
    }
    const item = speech.queue[speech.index];
    if (item.mark != null) current.view.tts.setMark(item.mark);
    const ahead = speech.queue.slice(speech.index + 1, speech.index + 3);
    if (speech.index === speech.queue.length - 1 && speech.upcoming === undefined) {
      speech.upcoming = sentences(current.view.tts.next());
      if (speech.upcoming) ahead.push(...speech.upcoming.slice(0, 2));
    }
    if (speech.engine === 'kokoro') for (const sentence of ahead) void synth(sentence.text).catch(() => {});
    try {
      if (!speech.paused) setSpeechStatus(readingLabel());
      const done = speech.engine === 'kokoro' ? await playKokoro(item.text, run) : await playSystem(item.text, run);
      if (!done) return;
    } catch (error) {
      if (run !== speech.run) return;
      // Kokoro failed (not downloaded, worker stopped): carry on with a Windows voice if there is one.
      const system = typeof speechSynthesis !== 'undefined' ? speechSynthesis.getVoices() : [];
      if (speech.engine === 'kokoro' && system.length) {
        speech.engine = 'system';
        if (!voiceChoice().startsWith('s:')) $('speech-voice').value = 's:' + (system.find(v => v.default) || system[0]).voiceURI;
        setSpeechStatus('Kokoro could not speak; using a Windows voice', true);
        continue;
      }
      stopSpeech('Read Aloud stopped: ' + error.message, true); return;
    }
    speech.index++;
  }
}

/** Stop whatever is sounding now and start a new run (the old loop sees the run change and ends). */
function interrupt() {
  const run = ++speech.run;
  try { speech.source?.stop(); } catch {}
  speech.source = null;
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
  speech.resolve?.(); speech.resolve = null;
  return run;
}
async function startSpeech(fromRange) {
  const view = current?.view; if (!view) return;
  stopSpeech();
  $('speech').hidden = false;
  setSpeechStatus('Getting ready…');
  if (!await loadVoices()) { setSpeechStatus('No voices are available. Download Kokoro in Settings → Images & voice.', true); return; }
  speech.engine = voiceChoice().startsWith('k:') ? 'kokoro' : 'system';
  speech.active = true; speech.paused = false; speech.upcoming = undefined;
  if (speech.ctx?.state === 'suspended') await speech.ctx.resume();
  const run = interrupt();
  syncSpeechButtons();
  try {
    await view.initTTS('sentence', highlight);
    // Start at the selection, or the top of what is on screen; not the start of the chapter.
    const range = fromRange || lastLocation?.range;
    speech.queue = sentences(range ? view.tts.from(range) : view.tts.start()) || [];
    speech.index = 0;
    await speakLoop(run);
  } catch (error) { if (run === speech.run) stopSpeech('Read Aloud stopped: ' + error.message, true); }
}
function stopSpeech(message = '', error = false) {
  interrupt();
  speech.active = false; speech.paused = false; speech.upcoming = undefined;
  if (speech.ctx?.state === 'suspended') void speech.ctx.resume();
  clearHighlight();
  syncSpeechButtons();
  setSpeechStatus(message, error);
  $('speech').hidden = !message;
}
function pauseSpeech() {
  if (!speech.active) return;
  speech.paused = !speech.paused;
  if (speech.engine === 'kokoro') void (speech.paused ? speech.ctx?.suspend() : speech.ctx?.resume());
  else if (speech.paused) speechSynthesis.pause(); else speechSynthesis.resume();
  setSpeechStatus(speech.paused ? 'Paused' : readingLabel());
  syncSpeechButtons();
}
/** Restart at a sentence `step` away (0: the same sentence again, e.g. after a voice or speed change). */
function skipSentence(step) {
  if (!speech.active || !current) return;
  const run = interrupt();
  if (speech.paused) { speech.paused = false; void speech.ctx?.resume(); }
  speech.engine = voiceChoice().startsWith('k:') ? 'kokoro' : 'system';
  syncSpeechButtons();
  let index = speech.index + step;
  if (index < speech.queue.length || speech.upcoming === undefined) settleWalker();
  if (index < 0) {
    const previous = sentences(current.view.tts.prev());
    if (previous?.length) { speech.queue = previous; index = previous.length - 1; } else index = 0;
  }
  speech.index = Math.max(0, index);
  void speakLoop(run).catch(() => {});
}
function syncSpeechButtons() {
  const playing = speech.active && !speech.paused;
  $('speech-play').innerHTML = icon(playing ? 'pause' : 'play');
  $('speech-play').title = playing ? 'Pause' : speech.active ? 'Resume' : 'Read aloud';
  $('speech-play').setAttribute('aria-label', $('speech-play').title);
  $('read-button').setAttribute('aria-pressed', String(speech.active));
  $('read-button').title = speech.active ? 'Stop reading aloud' : 'Read aloud from this page';
}
$('read-button').onclick = () => {
  if (speech.active) { stopSpeech(); return; }
  const selection = current?.view.renderer.getContents?.().map(({doc}) => doc.getSelection()).find(sel => sel && !sel.isCollapsed && sel.rangeCount);
  void startSpeech(selection ? selection.getRangeAt(0) : null);
};
$('speech-play').onclick = () => { if (speech.active) pauseSpeech(); else void startSpeech(); };
$('speech-stop').onclick = () => stopSpeech();
$('speech-back').onclick = () => skipSentence(-1);
$('speech-forward').onclick = () => skipSentence(1);
$('speech-kokoro').onclick = () => void request('voice-settings');
$('speech-voice').onchange = () => { prefs.voice = voiceChoice(); savePrefs(); skipSentence(0); };
$('speech-speed').onchange = () => { prefs.speed = $('speech-speed').value; savePrefs(); skipSentence(0); };

// ---- Start ----
showView('library');
applyDisplay();
await renderLibrary();
post({type: 'ready'});

// End-to-end check of Margin E-Books in a real Nebula window on an isolated profile (never the user's).
// Source by default; set NEBULA_PC_EXECUTABLE to a packaged Nebula.exe for the shipped build. When Kokoro is installed
// on this PC, its runtime is copied into the isolated profile so Read Aloud is checked with the real voice.
import {_electron as electron} from 'playwright';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {cp, mkdtemp, mkdir, writeFile, readFile, stat} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {zipSync, strToU8} from 'fflate';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const {PNG} = createRequire(import.meta.url)('pngjs');
const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('margin-ebooks'); await mkdir(out, {recursive: true});
const profile = await mkdtemp(join(tmpdir(), 'nebula-ebooks-')), books = join(profile, 'books');
await mkdir(books, {recursive: true});

// ---- Fixture books ----
const png = (width, height, [r, g, b]) => { const image = new PNG({width, height}); for (let i = 0; i < width * height; i++) { const y = Math.floor(i / width); image.data.set([r, g, y % 60 < 30 ? b : 255 - b, 255], i * 4); } return PNG.sync.write(image); };
const paragraphs = (topic, n) => Array.from({length: n}, (_, i) => `<p>The lantern keeper walked the ${topic} path for the ${i + 1}th time. She counted the stars and listened to the sea. Every night the light had to burn until dawn.</p>`).join('');
const xhtml = (title, body) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`;
function epub({drm = false, title = 'The Lantern Keeper', author = 'Ada Merrow', cover = [254, 121, 32]} = {}) {
  const files = {
    mimetype: [strToU8('application/epub+zip'), {level: 0}],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OEBPS/content.opf': strToU8(`<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:7d0b2f2c-1111-4c4c-9999-000000000001</dc:identifier><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${cover ? '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>' : ''}<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`),
    'OEBPS/nav.xhtml': strToU8(xhtml('Contents', '<nav epub:type="toc"><ol><li><a href="c1.xhtml">The Shore</a></li><li><a href="c2.xhtml">The Storm</a></li></ol></nav>')),
    ...(cover ? {'OEBPS/cover.png': png(300, 450, cover)} : {}),
    // A hostile chapter: scripts and event handlers must never run in the reader.
    'OEBPS/c1.xhtml': strToU8(xhtml('The Shore', '<h1>The Shore</h1><script>document.documentElement.dataset.pwned = "script";</script><img src="cover.png" alt="" onerror="document.documentElement.dataset.pwned=\'handler\'" onload="document.documentElement.dataset.pwned=\'handler\'"/>' + paragraphs('shore', 30))),
    'OEBPS/c2.xhtml': strToU8(xhtml('The Storm', '<h1>The Storm</h1>' + paragraphs('storm', 30))),
  };
  if (drm) files['META-INF/rights.xml'] = strToU8('<rights/>');
  return zipSync(files);
}
await writeFile(join(books, 'The Lantern Keeper.epub'), epub());
await writeFile(join(books, 'Locked.epub'), epub({drm: true}));
await writeFile(join(books, 'Night Notes.txt'), 'Night Notes\n\nChapter 1\n\nThe owl was awake. It watched the moon rise over the hill.\n\nChapter 2\n\nMorning came slowly. The owl went to sleep.\n');
await writeFile(join(books, 'River Songs.fb2'), '<?xml version="1.0" encoding="utf-8"?><FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0"><description><title-info><author><first-name>Mira</first-name><last-name>Vale</last-name></author><book-title>River Songs</book-title><lang>en</lang></title-info></description><body><section><title><p>The Ford</p></title><p>The river sang to the stones.</p></section></body></FictionBook>');
await writeFile(join(books, 'Panels.cbz'), zipSync({'01.png': png(400, 600, [30, 120, 220]), '02.png': png(400, 600, [220, 60, 90])}));
// A series in subfolders, for the library folder: never opened, so their cards are filled in from the books themselves.
await mkdir(join(books, 'Series', 'Extra'), {recursive: true});
await writeFile(join(books, 'Series', 'book-two.epub'), epub({title: 'The Second Tide', author: 'Rowan Pike', cover: [40, 150, 210]}));
await writeFile(join(books, 'Series', 'book-three.epub'), epub({title: 'The Third Bell', author: 'Rowan Pike', cover: null}));
await writeFile(join(books, 'Series', 'Extra', 'Comic.cbz'), zipSync({'01.png': png(400, 600, [90, 200, 120])}));
await writeFile(join(books, 'Series', 'notes.txt'), 'Not a book.');

// ---- Isolated Nebula ----
const server = createServer(async (req, res) => { for await (const _ of req) {} res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url === '/api/version' ? {version: '0.40.21'} : req.url === '/api/tags' ? {models: [{name: 'gemma4:12b'}]} : req.url === '/api/ps' ? {models: []} : {done: true})); });
await new Promise(r => server.listen(0, '127.0.0.1', r)); const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace(); state.settings = normalizeSettings({pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0});
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
const userKokoro = join(process.env.APPDATA || '', 'Gemma Harness', 'runtime', 'kokoro-tts');
const kokoro = process.env.EBOOKS_KOKORO !== '0' && Boolean(await stat(join(userKokoro, 'models')).catch(() => null));
if (kokoro) await cp(userKokoro, join(profile, 'runtime', 'kokoro-tts'), {recursive: true});
// Packaged: install a signed add-on file (NEBULA_EBOOKS_ADDON) into the test profile, or copy the user's installed one.
if (process.env.NEBULA_PC_EXECUTABLE && process.env.NEBULA_EBOOKS_ADDON) {
  const {installAppPackage} = await import('./nebula-apps.mjs');
  await installAppPackage({root: join(profile, 'addons'), text: await readFile(process.env.NEBULA_EBOOKS_ADDON, 'utf8')});
} else if (process.env.NEBULA_PC_EXECUTABLE) await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-ebooks'), join(profile, 'addons', 'margin-ebooks'), {recursive: true});
const launchEnv = {...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'generated'), OLLAMA_HOST: host};
const errors = [], results = {variant, kokoro};
let app;
const fc = (frame, fn, arg) => frame.locator('body').evaluate(fn, arg);
// The sidebar closes after a jump in a narrow pane; open (or close) it as a step needs.
const side = async (frame, open) => { if (await fc(frame, () => !document.getElementById('side').hidden) !== open) await frame.locator('#contents-button').click(); };
const waitFor = async (check, label, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) throw Error('Timed out: ' + label); await new Promise(r => setTimeout(r, 200)); } };
// The book's own documents (blob: frames inside foliate-view's shadow DOM), read from the reader frame.
const bookDocs = (frame, fn) => fc(frame, (_b, source) => {
  const view = document.querySelector('#book foliate-view');
  const docs = view?.renderer?.getContents?.().map(content => content.doc) || [];
  return new Function('docs', 'view', 'return (' + source + ')(docs, view)')(docs, view);
}, fn.toString());

try {
  app = await electron.launch({...(process.env.NEBULA_PC_EXECUTABLE ? {executablePath: process.env.NEBULA_PC_EXECUTABLE, args: []} : {args: [resolve('desktop.mjs')]}), env: launchEnv});
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  // The hostile fixture chapter's script and handlers are refused by the reader's policy: evidence, not errors.
  page.on('console', m => { if (m.type() !== 'error' || (m.location().url.endsWith('/desktop.html') && m.text().startsWith('Applying inline style'))) return; if (/^nebula-ebooks:|^blob:nebula-ebooks:/.test(m.location().url) && /Executing inline (script|event handler) violates the following Content Security Policy directive 'script-src 'self''/.test(m.text())) { results.cspBlocked = (results.cspBlocked || 0) + 1; return; } errors.push('console: ' + m.location().url + ' ' + m.text().slice(0, 160)); });
  await page.waitForFunction(() => !!window.workspace && document.getElementById('chat-list')?.children.length > 0, null, {timeout: 30000});
  await page.setViewportSize({width: 1440, height: 900});
  await app.evaluate(({dialog}) => { globalThis.ebooksDialogs = []; dialog.showOpenDialog = async (_w, options) => { globalThis.ebooksDialogs.push(options.filters?.[0]?.extensions || options.properties); return {filePaths: globalThis.ebooksOpen || [], canceled: !globalThis.ebooksOpen}; }; });
  const choose = path => app.evaluate((_e, value) => { globalThis.ebooksOpen = value; }, path ? [path] : null);

  assert.equal(await page.locator('#toggle-ebooks').evaluate(el => el.hidden), false, 'E-Books tile is offered');
  await page.locator('#toggle-apps').click();
  await page.locator('#toggle-ebooks img').waitFor(); await page.waitForTimeout(400);
  await page.screenshot({path: join(out, variant + '-drawer.png')});
  await page.locator('#toggle-ebooks').click();
  const frame = page.frameLocator('#ebooks-frame');
  await frame.locator('#library-empty').waitFor({timeout: 30000});
  assert.equal(await page.locator('.work>.section-title').isVisible(), false, 'no duplicate host heading');
  await page.screenshot({path: join(out, variant + '-1440-empty-library.png')});

  // Isolation: no Node, no Nebula bridge, no reach into the host page.
  assert.deepEqual(await fc(frame, () => ({node: typeof require, workspace: typeof window.workspace})), {node: 'undefined', workspace: 'undefined'});
  await assert.rejects(fc(frame, () => parent.document.title));

  // ---- EPUB ----
  await choose(join(books, 'The Lantern Keeper.epub'));
  await frame.locator('#open-empty').click();
  await waitFor(() => fc(frame, () => document.body.dataset.view === 'reader' && document.getElementById('book-name').textContent === 'The Lantern Keeper' && !document.getElementById('job').textContent), 'EPUB opens');
  await waitFor(() => bookDocs(frame, docs => docs.some(doc => /lantern keeper walked/.test(doc.body?.textContent || ''))), 'EPUB text renders');
  await page.waitForTimeout(600);
  await page.screenshot({path: join(out, variant + '-1440-epub.png')});
  assert.ok((await app.evaluate(() => globalThis.ebooksDialogs[0])).includes('azw3'), 'open dialog offers e-book formats');
  results.scriptsBlocked = await bookDocs(frame, docs => docs.every(doc => !doc.documentElement.dataset.pwned));
  assert.equal(results.scriptsBlocked, true, 'book scripts and handlers never run');
  assert.ok(results.cspBlocked >= 1, 'the policy refused the book script');

  // Contents, navigation, progress.
  await side(frame, true);
  assert.deepEqual(await fc(frame, () => [...document.querySelectorAll('#side-contents .toc-item')].map(b => b.textContent)), ['The Shore', 'The Storm']);
  await frame.locator('#side-contents .toc-item', {hasText: 'The Storm'}).click();
  await waitFor(() => fc(frame, () => document.getElementById('chapter-name').textContent === 'The Storm'), 'TOC jumps to chapter 2');
  await frame.locator('#next').click();
  await waitFor(() => fc(frame, () => /\d+%/.test(document.getElementById('progress-text').textContent)), 'progress shows');
  results.progress = await fc(frame, () => document.getElementById('progress-text').textContent);

  // Bookmark and search.
  await frame.locator('#bookmark-button').click();
  await waitFor(() => fc(frame, () => document.getElementById('bookmark-button').getAttribute('aria-pressed') === 'true'), 'bookmark set');
  await side(frame, true);
  await frame.locator('[data-side="bookmarks"]').click();
  assert.equal(await fc(frame, () => document.querySelectorAll('#side-bookmarks .mark-item').length), 1);
  await frame.locator('[data-side="search"]').click();
  await frame.locator('#search-input').fill('storm');
  await frame.locator('#search-input').press('Enter');
  await waitFor(() => fc(frame, () => /result/.test(document.querySelector('#search-results .side-empty')?.textContent || '')), 'search finishes');
  results.search = await fc(frame, () => document.querySelector('#search-results .side-empty').textContent);
  assert.match(results.search, /^\d+\+? results?$/);
  await page.screenshot({path: join(out, variant + '-1440-search.png')});
  await side(frame, false);

  // Display settings reach the book.
  await frame.locator('#display-button').click();
  await frame.locator('[data-pref="theme"] [data-value="sepia"]').click();
  await frame.locator('#font-bigger').click();
  assert.equal(await fc(frame, () => getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim()), '#f4ecd8');
  await waitFor(() => bookDocs(frame, docs => docs.some(doc => getComputedStyle(doc.documentElement).color === 'rgb(75, 58, 38)')), 'sepia text colour in the book');
  await page.screenshot({path: join(out, variant + '-1440-sepia-settings.png')});
  await frame.locator('[data-pref="flow"] [data-value="scrolled"]').click();
  await waitFor(() => fc(frame, () => document.querySelector('#book foliate-view').renderer.getAttribute('flow') === 'scrolled'), 'scrolled layout');
  await frame.locator('[data-pref="flow"] [data-value="paginated"]').click();
  await frame.locator('[data-pref="theme"] [data-value="app"]').click();
  await page.mouse.click(700, 500);

  // ---- Read Aloud ----
  await side(frame, true);
  await frame.locator('[data-side="contents"]').click();
  await frame.locator('#side-contents .toc-item', {hasText: 'The Shore'}).click();
  await side(frame, false);
  await waitFor(() => fc(frame, () => document.getElementById('chapter-name').textContent === 'The Shore'), 'back to chapter 1');
  const highlighted = () => bookDocs(frame, docs => { for (const doc of docs) { const h = doc.defaultView.CSS.highlights.get('nebula-reading'); if (h) return [...h][0]?.toString() || ''; } return ''; });
  await frame.locator('#read-button').click();
  const engine = kokoro ? 'Kokoro' : 'Windows voice';
  await waitFor(() => fc(frame, (_b, e) => document.getElementById('speech-status').textContent === 'Reading · ' + e, engine), `reading with ${engine}`, 120000);
  const first = await waitFor(highlighted, 'sentence highlighted');
  results.firstSentence = first;
  assert.match(first, /The Shore|lantern keeper/);
  await page.screenshot({path: join(out, variant + '-1440-read-aloud.png')});
  // Keeps going on its own, sentence after sentence.
  await waitFor(async () => { const now = await highlighted(); return now && now !== first ? now : null; }, 'moves to the next sentence', 60000);
  await frame.locator('#speech-forward').click();
  results.afterSkip = await waitFor(highlighted, 'highlight after skip');
  await frame.locator('#speech-play').click();
  await waitFor(() => fc(frame, () => document.getElementById('speech-status').textContent === 'Paused'), 'paused');
  await frame.locator('#speech-play').click();
  await waitFor(() => fc(frame, () => /^Reading/.test(document.getElementById('speech-status').textContent)), 'resumed');
  results.voices = await fc(frame, () => [...document.getElementById('speech-voice').options].map(o => o.value));
  assert.equal(results.voices.some(v => v.startsWith('k:')), kokoro, 'Kokoro voices offered when installed');
  // Switch to a Windows voice, if this PC has one.
  const system = results.voices.find(v => v.startsWith('s:'));
  if (system && kokoro) {
    await frame.locator('#speech-voice').selectOption(system);
    await waitFor(() => fc(frame, () => document.getElementById('speech-status').textContent === 'Reading · Windows voice'), 'Windows voice', 30000);
  }
  await frame.locator('#speech-stop').click();
  await waitFor(() => fc(frame, () => document.getElementById('speech').hidden), 'stopped');
  assert.equal(await highlighted(), '', 'highlight cleared on stop');

  // ---- Library keeps the place; other formats ----
  await frame.locator('#library-button').click();
  await waitFor(() => fc(frame, () => document.querySelectorAll('#library-list .card').length === 1), 'library card');
  results.card = await fc(frame, () => ({title: document.querySelector('.card .title').textContent, cover: !!document.querySelector('.card .cover img'), state: document.querySelector('.card .state').textContent}));
  assert.equal(results.card.title, 'The Lantern Keeper'); assert.equal(results.card.cover, true);
  for (const [file, title, text] of [['Night Notes.txt', 'Night Notes', 'Night Notes'], ['River Songs.fb2', 'River Songs', 'river sang'], ['Panels.cbz', 'Panels', null]]) {
    await choose(join(books, file));
    await frame.locator('#open').click();
    await waitFor(() => fc(frame, (_b, t) => document.body.dataset.view === 'reader' && document.getElementById('book-name').textContent === t && !document.getElementById('job').textContent, title), file + ' opens');
    if (text) await waitFor(() => bookDocs(frame, new Function('docs', `return docs.some(doc => (doc.body?.textContent || '').includes(${JSON.stringify(text)}))`)), file + ' text');
    else await waitFor(() => bookDocs(frame, docs => docs.some(doc => doc.querySelector('img'))), file + ' page');
    results[file] = await fc(frame, () => [...document.querySelectorAll('#side-contents .toc-item')].map(b => b.textContent).join(' | '));
  }
  await page.screenshot({path: join(out, variant + '-1440-cbz.png')});
  // DRM is refused with a plain explanation.
  await choose(join(books, 'Locked.epub'));
  await frame.locator('#open').click();
  await waitFor(() => fc(frame, () => /Adobe DRM/.test(document.getElementById('reader-message').textContent)), 'DRM message');
  // Reopen the EPUB from the library: back where we stopped.
  await frame.locator('#library-button').click();
  await waitFor(() => fc(frame, () => document.querySelectorAll('#library-list .card').length === 5), 'five library cards');
  await page.screenshot({path: join(out, variant + '-1440-library.png')});
  await frame.locator('.card[title$="The Lantern Keeper.epub · books"]').click();
  await waitFor(() => fc(frame, () => document.getElementById('book-name').textContent === 'The Lantern Keeper' && document.getElementById('chapter-name').textContent), 'reopened');
  results.resumedChapter = await fc(frame, () => document.getElementById('chapter-name').textContent);
  assert.equal(await fc(frame, () => getComputedStyle(document.getElementById('folder-button')).display), 'none', 'library folder button is only on the library');

  // ---- Library folder: every e-book in it (subfolders too) shows without opening each ----
  await frame.locator('#library-button').click();
  await waitFor(() => fc(frame, () => document.querySelectorAll('#library-list .card').length === 5), 'library again');
  assert.equal(await fc(frame, () => document.getElementById('folder-name').textContent), 'Library folder');
  results.openIcon = await fc(frame, () => document.querySelector('#open svg path')?.getAttribute('d'));
  assert.match(results.openIcon, /^M4 18\.5/, 'Open shows the book icon');
  await choose(books);
  await frame.locator('#folder-button').click();
  assert.deepEqual(await app.evaluate(() => globalThis.ebooksDialogs.at(-1)), ['openDirectory'], 'folder dialog picks a folder');
  await waitFor(() => fc(frame, () => document.getElementById('job').textContent === 'Added 3 books from books'), 'folder adds the three new books');
  assert.equal(await fc(frame, () => document.getElementById('folder-name').textContent), 'books');
  const cards = () => fc(frame, () => Object.fromEntries([...document.querySelectorAll('#library-list .card')].map(card => [card.querySelector('.title').textContent,
    {author: card.querySelector('.author').textContent, cover: !!card.querySelector('.cover img'), state: card.querySelector('.state').textContent}])));
  results.folderCards = await waitFor(async () => { const now = await cards(); return now['The Second Tide'] && now['The Third Bell'] && now.Comic ? now : null; }, 'folder books get titles from the books');
  assert.equal(await fc(frame, () => document.querySelectorAll('#library-list .card').length), 8, 'eight cards, notes.txt left out');
  // The DRM-locked book never opened, so its card is filled from its metadata too (the fixture shares the first book's).
  assert.equal(await fc(frame, () => document.querySelector('.card[title$="Locked.epub · books"] .title').textContent), 'The Lantern Keeper');
  assert.deepEqual(results.folderCards['The Second Tide'], {author: 'Rowan Pike', cover: true, state: 'Not started'});
  assert.deepEqual(results.folderCards['The Third Bell'], {author: 'Rowan Pike', cover: false, state: 'Not started'});
  assert.equal(results.folderCards.Comic.cover, true);
  assert.equal(await fc(frame, () => document.querySelector('#library-list .card .title').textContent), 'The Lantern Keeper', 'books read most recently stay first');
  await page.screenshot({path: join(out, variant + '-1440-library-folder.png')});
  // Expanded, the header has room for labels: the folder button shows the folder's name next to Open.
  await frame.locator('#me-expand').click();
  await waitFor(() => fc(frame, () => innerWidth > 820 && getComputedStyle(document.getElementById('folder-name')).display !== 'none'), 'folder name label shows when expanded');
  await page.waitForTimeout(400);
  await page.screenshot({path: join(out, variant + '-1440-expanded-library-folder.png')});
  await frame.locator('#me-expand').click();
  await waitFor(() => fc(frame, () => innerWidth <= 820), 'restored');
  // Removing one keeps it out when the library is shown again; a folder book opens like any other.
  await frame.locator('.card', {hasText: 'The Third Bell'}).hover();
  await frame.locator('[aria-label="Remove The Third Bell from library"]').click();
  await waitFor(() => fc(frame, () => document.querySelectorAll('#library-list .card').length === 7), 'removed from library');
  await frame.locator('.card', {hasText: 'The Second Tide'}).click();
  await waitFor(() => fc(frame, () => document.getElementById('book-name').textContent === 'The Second Tide' && !document.getElementById('job').textContent), 'folder book opens');
  await frame.locator('#library-button').click();
  await waitFor(() => fc(frame, () => document.querySelectorAll('#library-list .card').length === 7 && document.querySelector('#library-list .card .title').textContent === 'The Second Tide'), 'opened folder book moves to the front, removed one stays out');
  await frame.locator('.card[title$="The Lantern Keeper.epub · books"]').click();
  await waitFor(() => fc(frame, () => document.getElementById('book-name').textContent === 'The Lantern Keeper' && document.getElementById('chapter-name').textContent), 'reopened for the narrow check');

  // Narrow pane.
  await page.setViewportSize({width: 900, height: 760});
  await page.waitForTimeout(500);
  await page.screenshot({path: join(out, variant + '-900-reader.png')});

  // Close unloads the reader.
  await frame.locator('#me-close').click();
  await waitFor(() => page.locator('#ebooks-frame').evaluate(f => f.getAttribute('src') === 'about:blank'), 'closed');
  results.errors = errors;
  assert.deepEqual(errors, []);
  console.log('PASS', JSON.stringify(results, null, 1));
} catch (error) {
  results.errors = errors;
  try { const page = app && await app.firstWindow(); await page?.screenshot({path: join(out, variant + '-failure.png')}); } catch {}
  console.error('FAIL', error.message, JSON.stringify(results, null, 1));
  process.exitCode = 1;
} finally {
  await writeFile(join(out, variant + '-results.json'), JSON.stringify(results, null, 2));
  await app?.close().catch(() => {});
  server.close();
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, readdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {brotliDecompressSync, deflateSync} from 'node:zlib';
import {FAMILIES, PAIRINGS, RANGES} from './native/margin-photoshoot/js/fonts/catalog.js';
import {CATEGORIES, createLibrary, fontStack, isAbort, matchWeight, primaryName, stackNames, subsetsFor} from './native/margin-photoshoot/js/fonts/library.js';
import {cleanName, describeFont, describeInstalled, describeName, fontFormat} from './native/margin-photoshoot/js/fonts/parse.js';
import {memoryStore} from './native/margin-photoshoot/js/fonts/storage.js';
import {createFontHost, fontActions} from './native/margin-photoshoot/js/fonts/host.mjs';
import {catalogSource} from './native/margin-photoshoot/js/fonts/tools/build-catalog.mjs';
import {photoshootAssets, photoshootOrigin} from './photoshoot-protocol.mjs';

const root = new URL('./native/margin-photoshoot/', import.meta.url), fontFile = name => readFile(new URL('assets/fonts/files/' + name, root));
const manifest = JSON.parse(await readFile(new URL('assets/fonts/manifest.json', root), 'utf8'));
const brotli = (data, size) => new Uint8Array(brotliDecompressSync(data, {maxOutputLength: size})), sha = bytes => createHash('sha256').update(bytes).digest('base64');

/** A minimal font file: enough tables to be described, not to be drawn. */
function sfnt({family = 'Test Face', style = 'Regular', weight = 400, italic = false, axis, magic = 0x00010000} = {}) {
  const strings = [[1, family], [2, style], [0, '© Test']], text = strings.map(([, s]) => Buffer.from(s, 'utf16le').swap16()), name = Buffer.alloc(6 + strings.length * 12); let at = 0;
  name.writeUInt16BE(strings.length, 2); name.writeUInt16BE(name.length, 4);
  strings.forEach(([id], i) => { [3, 1, 0x409, id, text[i].length, at].forEach((v, j) => name.writeUInt16BE(v, 6 + i * 12 + j * 2)); at += text[i].length; });
  const os2 = Buffer.alloc(96); os2.writeUInt16BE(weight, 4); os2.writeUInt16BE(italic ? 1 : 0, 62);
  const tables = [['OS/2', os2], ['name', Buffer.concat([name, ...text])]];
  if (axis) { const fvar = Buffer.alloc(36); [[1, 0], [16, 4], [1, 8], [20, 10]].forEach(([v, o]) => fvar.writeUInt16BE(v, o)); fvar.write('wght', 16); fvar.writeInt32BE(axis[0] * 65536, 20); fvar.writeInt32BE(400 * 65536, 24); fvar.writeInt32BE(axis[1] * 65536, 28); tables.push(['fvar', fvar]); }
  const head = Buffer.alloc(12 + tables.length * 16); head.writeUInt32BE(magic, 0); head.writeUInt16BE(tables.length, 4); let offset = head.length;
  tables.forEach(([tag, data], i) => { head.write(tag, 12 + i * 16); head.writeUInt32BE(offset, 20 + i * 16); head.writeUInt32BE(data.length, 24 + i * 16); offset += data.length; });
  return {bytes: new Uint8Array(Buffer.concat([head, ...tables.map(t => t[1])])), tables};
}
function woff(tables) {
  const head = Buffer.alloc(44 + tables.length * 20); head.write('wOFF'); head.writeUInt16BE(tables.length, 12); let offset = head.length;
  const parts = tables.map(([tag, data], i) => { const packed = deflateSync(data), body = packed.length < data.length ? packed : data, o = 44 + i * 20; head.write(tag, o); head.writeUInt32BE(offset, o + 4); head.writeUInt32BE(body.length, o + 8); head.writeUInt32BE(data.length, o + 12); offset += body.length; return body; });
  return new Uint8Array(Buffer.concat([head, ...parts]));
}

// ----- Catalogue and licences -----
test('catalogue: size, offline set, licences and pinned versions', () => {
  assert.ok(manifest.families.length >= 150 && manifest.families.length <= 250, String(manifest.families.length));
  assert.ok(manifest.families.filter(f => f.bundled.length).length >= 30);
  assert.equal(new Set(manifest.families.map(f => f.id)).size, manifest.families.length); assert.equal(new Set(manifest.families.map(f => f.family.toLowerCase())).size, manifest.families.length);
  const known = new Set(CATEGORIES.map(c => c[0]));
  for (const f of manifest.families) {
    assert.ok(['OFL-1.1', 'Apache-2.0'].includes(f.license), f.id); assert.match(f.version, /^\d+\.\d+\.\d+$/); assert.ok(f.attribution.length > 5, f.id + ' attribution'); assert.match(f.source, /^https:/, f.id);
    assert.ok(f.weights.length && f.styles.length && f.subsets.includes('latin'), f.id); assert.ok(f.categories.length && f.categories.every(c => known.has(c)), f.id);
    for (const file of Object.values(f.files)) { assert.match(file.sha256, /^[A-Za-z0-9+/]{43}=$/); assert.ok(file.size > 500 && file.size < 8e6); }
  }
  for (const id of known) assert.ok(manifest.families.filter(f => f.categories.includes(id)).length >= 12, id + ' has enough fonts');
  const ids = new Set(manifest.families.map(f => f.id)); for (const [a, b, name] of PAIRINGS) assert.ok(ids.has(a) && ids.has(b) && name);
});
test('catalogue: the editor’s copy matches the manifest', async () => {
  assert.equal(await readFile(new URL('js/fonts/catalog.js', root), 'utf8'), catalogSource(manifest));
  assert.equal(FAMILIES.length, manifest.families.length); assert.ok(RANGES.length);
});
test('bundled files match their hashes, carry their licence, and nothing else ships', async () => {
  const expected = new Set(); let total = 0;
  for (const f of manifest.families) for (const key of f.bundled) { const name = `${f.id}-${key}.woff2`, bytes = await fontFile(name); expected.add(name); total += bytes.length; assert.equal(sha(bytes), f.files[key].sha256, name); assert.equal(bytes.length, f.files[key].size); }
  assert.deepEqual(new Set(await readdir(new URL('assets/fonts/files/', root))), expected); assert.ok(total < 3 * 1024 * 1024, 'package size ' + total);
  const shipped = manifest.families.filter(f => f.bundled.length); assert.equal((await readdir(new URL('assets/fonts/licenses/', root))).length, shipped.length);
  for (const f of shipped) { const text = await readFile(new URL(`assets/fonts/licenses/${f.id}.txt`, root), 'utf8'); assert.ok(text.includes(f.attribution), f.id); assert.match(text, f.license === 'OFL-1.1' ? /SIL OPEN FONT LICENSE/i : /Apache License/); }
});
test('the editor protocol serves the bundled fonts and modules, never the host-side code', async () => {
  const assets = await photoshootAssets(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1').replace(/%20/g, ' '));
  assert.equal(assets.get(photoshootOrigin + '/assets/fonts/files/anton-latin-400-normal.woff2')?.[1], 'font/woff2'); assert.ok(assets.has(photoshootOrigin + '/js/fonts/index.js')); assert.ok(assets.has(photoshootOrigin + '/js/fonts/styles.css'));
  assert.ok(![...assets.keys()].some(url => url.endsWith('.mjs')));
});

// ----- Reading font files -----
test('font files: every bundled WOFF2 is read with its real name and weights', async () => {
  for (const f of manifest.families.filter(x => x.bundled.length)) {
    const info = await describeFont(new Uint8Array(await fontFile(`${f.id}-${f.bundled[0]}.woff2`)), 'x.woff2', {brotli}); assert.equal(info.guessed, false, f.id);
    assert.ok(info.family.toLowerCase().replace(/\s/g, '').startsWith(f.family.toLowerCase().replace(/\s/g, '').slice(0, 6)), `${f.id}: ${info.family}`);
    if (f.variable) assert.deepEqual([info.weight, info.weightMax], f.weights, f.id);
  }
});
test('font files: TTF, OTF, WOFF, variable and italic faces; other files are refused', async () => {
  const {bytes, tables} = sfnt({family: 'Aurora Script', style: 'Bold Italic', weight: 700, italic: true});
  const info = await describeFont(bytes); assert.equal(info.format, 'ttf'); assert.equal(info.family, 'Aurora Script'); assert.equal(info.weight, 700); assert.equal(info.italic, true); assert.equal(info.copyright, '© Test');
  assert.equal((await describeFont(sfnt({magic: 0x4f54544f}).bytes)).format, 'otf');
  assert.deepEqual({...await describeFont(woff(tables)), format: 0}, {...info, format: 0});
  const wide = await describeFont(sfnt({axis: [100, 900]}).bytes); assert.deepEqual([wide.weight, wide.weightMax], [100, 900]);
  const padded = new Uint8Array(bytes.length + 7); padded.set(bytes, 7); assert.equal((await describeFont(padded.subarray(7))).family, 'Aurora Script', 'a view into a larger buffer');
  await assert.rejects(describeFont(new TextEncoder().encode('<html>not a font</html>')), /not a TTF/); await assert.rejects(describeFont(bytes.slice(0, 60)), /incomplete|damaged/);
  await assert.rejects(describeFont(new Uint8Array(Buffer.concat([Buffer.from('ttcf'), Buffer.alloc(40)]))), /collections/); assert.equal(fontFormat(new Uint8Array(3)), null);
  const cut = woff(tables); await assert.rejects(describeFont(cut.slice(0, cut.length - 20)), /incomplete|damaged/); const broken = cut.slice(); broken.fill(255, 84, 120); await assert.rejects(describeFont(broken), /damaged|incomplete/);
  assert.equal(describeInstalled(bytes)[0].family, 'Aurora Script');
});
test('font files: names from file names when the tables cannot be read', () => {
  assert.deepEqual(describeName('Yellow-Tail-BoldItalic.woff2'), {family: 'Yellow Tail', weight: 700, italic: true}); assert.deepEqual(describeName('MyBrand_SemiBold.woff2'), {family: 'My Brand', weight: 600, italic: false});
  assert.deepEqual(describeName('mr-dafoe-latin-400-normal.woff2'), {family: 'Mr Dafoe', weight: 400, italic: false}); assert.equal(describeName('Blackletter.woff2').family, 'Blackletter'); assert.equal(cleanName('A", serif; }\n'), 'A serif');
});

// ----- Matching -----
test('weights and stacks follow the CSS rules', () => {
  assert.equal(matchWeight([400, 700], 600), 700); assert.equal(matchWeight([400, 700], 500), 400); assert.equal(matchWeight([400], 900), 400); assert.equal(matchWeight([300, 900], 200), 300); assert.equal(matchWeight([200, 700], 850, true), 700); assert.equal(matchWeight([100, 900], 555, true), 555);
  assert.deepEqual(stackNames('"A, B", \'C\' , serif'), ['A, B', 'C', 'serif']); assert.equal(primaryName(fontStack('Mr Dafoe', 'cursive')), 'Mr Dafoe');
});
test('only the subsets a text needs are chosen', () => {
  const lobster = FAMILIES.find(f => f.id === 'lobster');
  assert.deepEqual(subsetsFor(lobster, 'Hello'), {subsets: ['latin'], uncovered: 0}); assert.deepEqual(new Set(subsetsFor(lobster, 'Łódź Привет').subsets), new Set(['latin', 'latin-ext', 'cyrillic'])); assert.equal(subsetsFor(lobster, '漢字').uncovered, 2); assert.deepEqual(subsetsFor(lobster, '').subsets, ['latin']);
});

// ----- Library -----
class FakeFace { constructor(family, source, descriptors = {}) { Object.assign(this, {family, source, descriptors}); } async load() { if (typeof this.source !== 'string') { const b = new Uint8Array(this.source.buffer ? this.source : this.source); if (!fontFormat(b) || b.at(-1) === 0xEE) throw Error('sanitizer'); } return this; } }
const layer = (font, extra = {}) => ({type: 'text', font, text: 'Hello', weight: 400, italic: false, ...extra}), docOf = (...layers) => ({layers});
const sample = FAMILIES.find(f => f.id === 'courier-prime'), fakeBytes = size => { const b = new Uint8Array(size); b.set(Buffer.from('wOF2')); return b; };
function setup({data, online = true, host, installed = []} = {}) {
  const fonts = new Set(), calls = [], store = data === null ? null : memoryStore(data), state = {online};
  const request = async (action, args) => { calls.push([action, args]); if (host) return host(action, args); if (!state.online) throw Error('Fonts could not be downloaded. Check your internet connection.'); throw Error('Unknown font action.'); };
  return {fonts, calls, store, state, library: createLibrary({store, request, fonts, Face: FakeFace, assetUrl: name => 'app/' + name, installedTest: name => installed.includes(name)})};
}
// Downloads are checked against the published hash, so tests serve a bundled file under a family changed to look unsaved.
const bundledRecord = FAMILIES.find(f => f.id === 'yellowtail');
async function asDownload(run) { const here = bundledRecord.here; delete bundledRecord.here; try { return await run(async (action, args) => { assert.equal(action, 'font-download'); return new Uint8Array(await fontFile(`yellowtail-${args.file}.woff2`)); }); } finally { bundledRecord.here = here; } }

test('prepareFonts registers just the faces a design uses and reports missing names', async () => {
  const {library, fonts, calls} = setup({online: false, installed: ['Georgia']});
  const missing = await library.prepare(docOf(layer('"Lobster", cursive'), layer('"Montserrat", sans-serif', {weight: 650}), layer('Georgia, serif'), layer('Inter, system-ui, sans-serif'), layer('"American Years", cursive'), layer('"American Years", cursive'), layer(`"${sample.name}", monospace`), {type: 'shape'}));
  assert.deepEqual(missing.sort(), ['American Years', sample.name].sort()); assert.deepEqual([...fonts].map(f => f.family).sort(), ['Lobster', 'Montserrat']);
  assert.equal([...fonts].find(f => f.family === 'Montserrat').descriptors.weight, '100 900'); assert.match([...fonts][0].source, /^url\("app\//); assert.deepEqual(calls.map(c => c[0]), ['font-download']);
  await library.prepare(docOf(layer('"Lobster", cursive'))); assert.equal(fonts.size, 2, 'loaded once'); assert.deepEqual(await library.prepare(null), []);
});
test('a downloaded font is checked, stored and reused offline after a restart', () => asDownload(async host => {
  const data = {files: new Map(), meta: new Map()}, first = setup({data, host}); const doc = docOf(layer('"Yellowtail", cursive'));
  assert.deepEqual(await first.library.prepare(doc), []); assert.equal(first.calls.length, 1); assert.equal(data.files.size, 1); assert.equal(first.library.offlineReady(first.library.resolve('Yellowtail'), {text: 'Hello'}), true);
  const second = setup({data, online: false}); assert.deepEqual(await second.library.prepare(doc), []); assert.equal(second.calls.length, 0); assert.equal(second.fonts.size, 1);
}));
test('a changed or damaged download is refused, and can be tried again', () => asDownload(async host => {
  let damage = true; const {library, store} = setup({host: async (...a) => { const bytes = await host(...a); if (damage) bytes[bytes.length - 5] ^= 1; return bytes; }}), doc = docOf(layer('"Yellowtail", cursive'));
  assert.deepEqual(await library.prepare(doc), ['Yellowtail']); assert.equal(store.data.files.size, 0); damage = false; assert.deepEqual(await library.prepare(doc), []);
}));
test('cancelled previews drop waiting downloads; at most four run at once', async () => {
  let running = 0, peak = 0; const releases = [], {library, calls} = setup({host: () => { peak = Math.max(peak, ++running); return new Promise((_, reject) => releases.push(() => { running--; reject(Error('stopped')); })); }});
  const families = library.catalog.filter(f => !f.bundled).slice(0, 10), aborts = families.map(() => new AbortController()), loads = families.map((f, i) => library.load(f, {text: 'a', signal: aborts[i].signal}).catch(e => e));
  await new Promise(r => setTimeout(r, 5)); assert.equal(calls.length, 4); aborts.forEach(a => a.abort()); assert.ok((await Promise.all(loads)).every(isAbort));
  releases.splice(0).forEach(f => f()); await new Promise(r => setTimeout(r, 5)); assert.equal(calls.length, 4, 'the other six were never requested'); assert.equal(peak, 4);
  const done = new AbortController(); done.abort(); assert.ok(isAbort(await library.load(library.resolve('Lobster'), {signal: done.signal}).catch(e => e)));
});
test('offline: one failure pauses further attempts until retried', async () => {
  const {library, calls} = setup({online: false}), [a, b] = library.catalog.filter(f => !f.bundled);
  await assert.rejects(library.load(a, {text: 'a'}), /internet/); await assert.rejects(library.load(b, {text: 'a'}), /internet/); assert.equal(calls.length, 1); assert.equal(library.offline(), true); library.retryOnline(); await assert.rejects(library.load(b, {text: 'a'})); assert.equal(calls.length, 2);
});
test('uploads: stored, grouped by family, kept after a restart, removable', async () => {
  const data = {files: new Map(), meta: new Map()}, {library, fonts} = setup({data}), regular = sfnt({family: 'Brand Sans'}).bytes, bold = sfnt({family: 'Brand Sans', style: 'Bold', weight: 700}).bytes;
  const one = await library.addFile({name: 'a.ttf', bytes: regular}); assert.equal(one.family.css, 'Brand Sans'); assert.equal((await library.addFile({name: 'copy.ttf', bytes: regular})).duplicate, true); await library.addFile({name: 'b.ttf', bytes: bold});
  assert.equal(library.uploads().length, 1); assert.deepEqual(library.uploads()[0].weights, [400, 700]); assert.deepEqual(await library.prepare(docOf(layer('"Brand Sans", serif', {weight: 700}))), []); assert.equal([...fonts][0].descriptors.weight, '700');
  await library.setFavourite('my:brand sans', true); await library.addRecent('my:brand sans');
  const again = setup({data, online: false}).library; assert.deepEqual(await again.prepare(docOf(layer('"Brand Sans", serif'))), []); assert.deepEqual(again.favourites().map(f => f.name), ['Brand Sans']); assert.deepEqual(again.recents().map(f => f.name), ['Brand Sans']);
  await again.removeUpload('my:brand sans'); assert.equal(data.files.size, 0); assert.deepEqual(again.favourites(), []); assert.deepEqual(await again.prepare(docOf(layer('"Brand Sans", serif'))), ['Brand Sans']);
});
test('uploads: a name already in use never replaces the other font', async () => {
  const {library} = setup(); assert.equal((await library.addFile({name: 'l.ttf', bytes: sfnt({family: 'Lobster'}).bytes})).family.css, 'Lobster (yours)'); assert.equal(library.resolve('Lobster').source, 'library');
  await library.addFile({name: 'x1.ttf', bytes: sfnt({family: 'X'}).bytes}); assert.equal((await library.addFile({name: 'x2.ttf', bytes: sfnt({family: 'X', style: 'Different'}).bytes})).family.css, 'X (2)');
});
test('uploads: a file for a missing font takes the name the design uses', async () => {
  const {library} = setup(); assert.deepEqual(await library.prepare(docOf(layer('"Brand (2)", serif'))), ['Brand (2)']);
  await library.addFile({name: 'b.ttf', bytes: sfnt({family: 'Brand'}).bytes}, {as: 'Brand (2)'}); assert.deepEqual(await library.prepare(docOf(layer('"Brand (2)", serif'))), []);
  assert.equal((await library.addFile({name: 'o.ttf', bytes: sfnt({family: 'Other'}).bytes}, {as: 'American Years'})).family.css, 'Other', 'a different font keeps its own name');
});
test('uploads: damaged, empty and refused files store nothing', async () => {
  const {library, store} = setup(); await assert.rejects(library.addFile({name: 'e.ttf', bytes: new Uint8Array()}), /empty/); await assert.rejects(library.addFile({name: 'x.ttf', bytes: new TextEncoder().encode('plain text, not a font')}), /not a TTF/);
  const refused = new Uint8Array([...sfnt().bytes, 0xEE]); await assert.rejects(library.addFile({name: 'r.ttf', bytes: refused}), /damaged/); assert.equal(store.data.files.size, 0);
  await assert.rejects(setup({data: null}).library.addFile({name: 'a.ttf', bytes: sfnt().bytes}), /does not allow/); assert.deepEqual(await setup({data: null}).library.prepare(docOf(layer('"Lobster", cursive'))), []);
});
test('search, categories and suggestions', async () => {
  const {library} = setup(); assert.equal(library.search('lobst')[0].name, 'Lobster'); assert.ok(library.search('streetwear').length >= 12); assert.ok(library.search('', 'gothic').every(f => f.cat.includes('gothic'))); assert.equal(library.search('zzzz').length, 0);
  assert.ok(library.similar('"American Years Script", cursive').every(f => f.cat.includes('script') && f.bundled)); assert.equal(library.similar('"Foo", serif').length, 3);
});
test('fonts found online are pinned and remembered', async () => {
  const record = {...bundledRecord, id: 'web-face', name: 'Web Face', here: undefined, files: bundledRecord.files}, data = {files: new Map(), meta: new Map()};
  const {library} = setup({data, host: async action => (action === 'font-library' ? [{id: 'web-face', name: 'Web Face', category: 'handwriting', from: 'Fontsource'}, {id: 'lobster', name: 'Lobster'}] : record)});
  await library.loadWebIndex(); assert.deepEqual(library.searchWeb('web').map(f => f.id), ['web-face']); assert.equal((await library.addFromWeb('web-face')).stack, '"Web Face", cursive'); assert.equal(library.searchWeb('web').length, 0);
  const again = setup({data}).library; await again.open(); assert.equal(again.resolve('Web Face').record.v, record.v);
});

// ----- Host helper -----
test('host: only checked, pinned downloads from the font CDN', async () => {
  const bytes = await fontFile('anton-latin-400-normal.woff2'), urls = []; let body = bytes;
  const host = createFontHost({folders: [], fetch: async (url, options) => { urls.push(url); assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'omit'); return new Response(body); }}), good = {pkg: '@fontsource/anton', v: '5.2.5', file: 'latin-400-normal', size: bytes.length, sha256: sha(bytes)};
  assert.deepEqual(Buffer.from(await host.handle('font-download', good)), bytes); assert.deepEqual(urls, ['https://cdn.jsdelivr.net/npm/@fontsource/anton@5.2.5/files/anton-latin-400-normal.woff2']);
  for (const bad of [{pkg: '@evil/anton'}, {pkg: '@fontsource/../x'}, {v: 'latest'}, {file: '../../x'}, {size: 1e9}, {size: '5'}, {sha256: 'x'}, {url: 'https://evil.example', pkg: null}]) await assert.rejects(host.handle('font-download', {...good, ...bad}), /Unknown font/);
  assert.equal(urls.length, 1); body = Buffer.concat([bytes, Buffer.from('x')]); await assert.rejects(host.handle('font-download', good), /too large/); body = Buffer.from(bytes); body[500] ^= 1; await assert.rejects(host.handle('font-download', good), /checksum/);
  await assert.rejects(host.handle('toString'), /Unknown font action/); assert.equal(fontActions.length, 5);
  await assert.rejects(createFontHost({fetch: async () => { throw TypeError('x'); }}).handle('font-download', good), /internet/);
});
test('host: lists installed fonts by name only, skipping unreadable files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-fonts-'));
  try {
    await Promise.all([writeFile(join(dir, 'a.ttf'), sfnt({family: 'Shop Sign'}).bytes), writeFile(join(dir, 'b.otf'), sfnt({family: 'Shop Sign', weight: 700, italic: true}).bytes), writeFile(join(dir, 'c.ttf'), 'broken'), writeFile(join(dir, 'notes.txt'), 'x')]);
    assert.deepEqual(await createFontHost({folders: [dir, join(dir, 'none')]}).handle('font-installed'), [{name: 'Shop Sign', vf: false, weights: [400, 700], italic: true}]);
    const info = await createFontHost({folders: []}).handle('font-describe', {bytes: new Uint8Array(await fontFile('mr-dafoe-latin-400-normal.woff2')), name: 'x.woff2'}); assert.equal(info.family, 'Mr Dafoe');
  } finally { await rm(dir, {recursive: true, force: true}); }
});

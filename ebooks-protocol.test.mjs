import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ebooksAssets, ebooksCsp, installEbooksProtocol} from './ebooks-protocol.mjs';
import {foliatePin} from './ebooks-fetch.mjs';
import {decodeText, splitChapters} from './native/margin-ebooks/text-book.js';

async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'ebooks-protocol-')), base = join(dir, 'native', 'margin-ebooks');
  await mkdir(join(base, 'foliate', 'vendor'), {recursive: true});
  for (const name of ['index.html', 'margin-ebooks.js', 'foliate/view.js', 'foliate/vendor/zip.js', 'foliate/LICENSE', 'secret.exe']) await writeFile(join(base, name), name);
  return dir;
}

test('serves only the reader files, with the right types and policy', async () => {
  const dir = await root();
  let handle; await installEbooksProtocol({handle: (scheme, fn) => { assert.equal(scheme, 'nebula-ebooks'); handle = fn; }}, {root: dir});
  const get = (url, init) => handle(new Request(url, init));
  const page = await get('nebula-ebooks://app/');
  assert.equal(page.status, 200); assert.equal(await page.text(), 'index.html');
  assert.equal(page.headers.get('Content-Security-Policy'), ebooksCsp);
  assert.equal((await get('nebula-ebooks://app/foliate/vendor/zip.js?v=1')).headers.get('Content-Type'), 'text/javascript;charset=utf-8');
  assert.equal((await get('nebula-ebooks://app/foliate/LICENSE')).status, 200);
  assert.equal((await get('nebula-ebooks://app/secret.exe')).status, 404);
  assert.equal((await get('nebula-ebooks://app/../package.json')).status, 404);
  assert.equal((await get('nebula-ebooks://app/index.html', {method: 'POST', body: 'x'})).status, 404);
});

test('book content can never run scripts or reach the network', () => {
  const directive = name => ebooksCsp.split(';').map(part => part.trim()).find(part => part.startsWith(name + ' ')) || '';
  assert.equal(directive('script-src'), "script-src 'self'");
  assert.doesNotMatch(ebooksCsp, /'unsafe-eval'|'wasm-unsafe-eval'|https?:|\*/);
  assert.match(directive('frame-src'), /blob:/);
  assert.match(directive('media-src'), /blob:/);
});

test('refuses to start without the e-book engine', async () => {
  const dir = await root();
  await rm(join(dir, 'native', 'margin-ebooks', 'foliate', 'view.js'));
  await assert.rejects(ebooksAssets(dir), /Margin E-Books is incomplete/);
});

test('vendored foliate-js matches its pinned commit and hashes', async () => {
  const manifest = JSON.parse(await readFile(new URL('./native/margin-ebooks/foliate.json', import.meta.url), 'utf8'));
  assert.equal(manifest.commit, foliatePin.commit);
  assert.deepEqual(Object.keys(manifest.files).sort(), [...foliatePin.files].sort());
  for (const [file, hash] of Object.entries(manifest.files)) {
    const bytes = await readFile(new URL('./native/margin-ebooks/foliate/' + file, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, file);
  }
});

test('text books split at chapter headings, not at ordinary lines', () => {
  const chapters = splitChapters('A Tale\n\nCHAPTER I\n\nIt was dark.\nStill dark.\n\nPart time work is good.\n\nChapter 2: Morning\n\nSun.\n\nEpilogue\n\nEnd.');
  assert.deepEqual(chapters.map(chapter => chapter.title), ['Opening', 'CHAPTER I', 'Chapter 2: Morning', 'Epilogue']);
  assert.deepEqual(chapters[1].paragraphs, ['It was dark. Still dark.', 'Part time work is good.']);
  // Without blank lines every line is a paragraph; a long book without headings is cut into even parts.
  assert.deepEqual(splitChapters('one\ntwo')[0].paragraphs, ['one', 'two']);
  const long = splitChapters(Array.from({length: 400}, (_, i) => 'Paragraph ' + i + ' ' + 'word '.repeat(60)).join('\n\n'));
  assert.ok(long.length > 1 && long.every(part => /^Part \d+$/.test(part.title)));
});

test('text decoding handles UTF-8, BOMs and Windows-1252', () => {
  assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69])), 'hi');
  assert.equal(decodeText(Buffer.from('café', 'utf8')), 'café');
  assert.equal(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9])), 'café');
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00])), 'hi');
});

test('packaged boot registers every privileged scheme that desktop.mjs registers', async () => {
  const {readFile} = await import('node:fs/promises');
  const schemes = text => [...text.matchAll(/scheme:\s*'([a-z-]+)'/g)].map(m => m[1]).sort();
  const desktop = (await readFile(new URL('./desktop.mjs', import.meta.url), 'utf8')).split('\n').find(l => l.includes('registerSchemesAsPrivileged'));
  const boot = await readFile(new URL('./desktop-boot.cjs', import.meta.url), 'utf8');
  assert.ok(schemes(desktop).includes('nebula-ebooks'));
  assert.deepEqual(schemes(boot), schemes(desktop));
});

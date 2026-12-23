import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PhotoshootHost, photoExportName} from './photoshoot-host.mjs';
import {photoshootAssets, photoshootOrigin} from './photoshoot-protocol.mjs';

const folder = await mkdtemp(join(tmpdir(), 'photoshoot-host-'));
const host = (dialogs = {}, background) => new PhotoshootHost({folder: () => folder, dialogs, background});

test('export names follow the chosen format', () => {
  assert.equal(photoExportName('Holiday.png', 'image/jpeg'), 'Holiday.jpg');
  assert.equal(photoExportName('a:b*c', 'image/webp'), 'a-b-c.webp');
  assert.equal(photoExportName('', 'image/png'), 'photo.png');
});

test('pick returns bytes for supported images and refuses others', async () => {
  const good = join(folder, 'one.png'); await writeFile(good, Buffer.from([1, 2, 3]));
  const result = await host({open: async () => ({filePaths: [good]})}).pick();
  assert.equal(result.files[0].name, 'one.png'); assert.equal(result.files[0].type, 'image/png'); assert.deepEqual([...result.files[0].bytes], [1, 2, 3]);
  const bad = join(folder, 'notes.txt'); await writeFile(bad, 'x');
  await assert.rejects(host({open: async () => ({filePaths: [bad]})}).pick(), /not a supported image/);
  assert.equal(await host({open: async () => ({canceled: true, filePaths: []})}).pick(), null);
});

test('native and agent imports accept files larger than 64 MiB', async () => {
  const path = join(folder, 'large.png'), bytes = Buffer.alloc(65 * 1024 * 1024, 42);
  await writeFile(path, bytes);
  const h = host({open: async () => ({filePaths: [path]})});
  assert.deepEqual(Buffer.from((await h.pick()).files[0].bytes), bytes);
  assert.deepEqual(Buffer.from((await h.readImage(path)).bytes), bytes);
});

test('export writes through a temporary file, adds the extension and validates input', async () => {
  let suggested;
  const target = join(folder, 'out');
  const h = host({save: async options => { suggested = options; return {filePath: target}; }});
  const result = await h.export({name: 'Edit', format: 'image/png', bytes: new Uint8Array([9, 8, 7])});
  assert.equal(result.path, target + '.png'); assert.deepEqual([...await readFile(result.path)], [9, 8, 7]);
  assert.equal(suggested.defaultPath, join(folder, 'Edit.png'));
  assert.ok(!(await readdir(folder)).some(name => name.endsWith('.tmp')));
  for (const bad of [{name: 'x', format: 'image/gif', bytes: new Uint8Array([1])}, {name: 'x', format: 'image/png', bytes: 'nope'}, {name: 'x', format: 'image/png', bytes: new Uint8Array([1]), path: 'C:/x'}])
    await assert.rejects(h.export(bad), /Invalid export/);
  assert.equal(await host({save: async () => ({canceled: true})}).export({name: 'x', format: 'image/png', bytes: new Uint8Array([1])}), null);
});

test('converted formats go through the converter from a PNG master and never write a failed result', async () => {
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1]);
  const calls = [], target = join(folder, 'print');
  const h = new PhotoshootHost({folder: () => folder, dialogs: {save: async () => ({filePath: target})}, convert: async (inputs, format) => { calls.push([inputs[0].name, format]); return [{name: 'print.tiff', base64: Buffer.from('II*\0data').toString('base64')}]; }});
  const result = await h.export({name: 'Print', format: 'image/tiff', bytes: pngBytes});
  assert.equal(result.path, target + '.tiff'); assert.equal((await readFile(result.path)).subarray(0, 4).toString('latin1'), 'II*\0');
  assert.deepEqual(calls, [['Print.png', 'tiff']]);
  await assert.rejects(h.export({name: 'x', format: 'image/tiff', bytes: new Uint8Array([1, 2, 3])}), /Invalid export/, 'needs a PNG master');
  const wrong = new PhotoshootHost({folder: () => folder, dialogs: {save: async () => ({filePath: join(folder, 'nothing')})}, convert: async () => [{name: 'x.png', base64: 'AA=='}]});
  await assert.rejects(wrong.export({name: 'x', format: 'application/pdf', bytes: pngBytes}), /could not make a PDF/);
  assert.equal(await readFile(join(folder, 'nothing.pdf')).catch(() => null), null);
  await assert.rejects(host({save: async () => ({filePath: target})}).export({name: 'x', format: 'image/bmp', bytes: pngBytes}), /Invalid export/, 'no converter available');
  await assert.rejects(h.export({name: 'x', format: 'image/gif', bytes: pngBytes}), /Invalid export/, 'GIF is not offered yet');
});

test('background removal returns the cutout, refuses empty results and can be stopped', async () => {
  const ok = host({}, {process: async () => ({data: {has_transparency: true, has_visible_content: true}, image: Buffer.from([4, 5])})});
  assert.deepEqual([...(await ok.removeBackground({bytes: new Uint8Array([1])})).bytes], [4, 5]);
  const empty = host({}, {process: async () => ({data: {has_transparency: false}, image: Buffer.from([1])})});
  await assert.rejects(empty.removeBackground({bytes: new Uint8Array([1])}), /no clear subject/);
  const slow = host({}, {process: (_bytes, {signal}) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))});
  const job = slow.removeBackground({bytes: new Uint8Array([1])});
  await assert.rejects(slow.removeBackground({bytes: new Uint8Array([1])}), /already running/);
  slow.cancel(); await assert.rejects(job, /stopped/);
  await assert.rejects(ok.removeBackground({bytes: 'x'}), /up to 128 MB/);
});

test('the protocol serves only the editor folder and known file types', async () => {
  const assets = await photoshootAssets('.');
  for (const path of ['index.html', 'photoshoot.css', 'js/app.js', 'js/model.js', 'mark.png', 'logo.png']) assert.ok(assets.has(photoshootOrigin + '/' + path), path);
  assert.ok(![...assets.keys()].some(key => key.endsWith('package.json')));
  assert.match(assets.get(photoshootOrigin + '/js/app.js')[1], /text\/javascript/);
});

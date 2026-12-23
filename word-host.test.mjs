import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, readdir, utimes} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {WordHost, wordFileName} from './word-host.mjs';

async function setup({save, open} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'word-host-')), files = join(dir, 'Files'), data = join(dir, 'data');
  const dialogs = {open: open || (async () => ({canceled: true})), save: save || (async () => ({canceled: true}))};
  return {dir, files, data, host: new WordHost({dialogs, folder: () => files, data})};
}
const bytes = text => new Uint8Array(Buffer.from(text));

test('file names are safe and carry the right extension', () => {
  assert.equal(wordFileName('Q3: report?.docx', 'pdf'), 'Q3- report-.pdf');
  assert.equal(wordFileName('', 'docx'), 'Untitled.docx');
});

test('only documents open, up to the size limit', async () => {
  const {dir, host} = await setup();
  await writeFile(join(dir, 'notes.md'), '# Hi');
  const opened = await host.readDocument(join(dir, 'notes.md'));
  assert.equal(opened.name, 'notes.md'); assert.equal(Buffer.from(opened.bytes).toString(), '# Hi'); assert.match(opened.token, /^[0-9a-f-]{36}$/);
  await writeFile(join(dir, 'tool.exe'), 'x');
  await assert.rejects(host.readDocument(join(dir, 'tool.exe')), /not a document Margin Word opens/);
});

test('a document save goes back to its file only while it is unchanged; otherwise the user picks', async () => {
  let dialogs = 0, target;
  const {dir, host} = await setup({save: async options => { dialogs++; assert.deepEqual(options.filters[0].extensions, [target.endsWith('.pdf') ? 'pdf' : 'docx']); return {filePath: target}; }});
  const path = join(dir, 'Report.docx'); await writeFile(path, 'v1');
  const {token} = await host.readDocument(path);
  assert.deepEqual(await host.save({name: 'Report.docx', token, document: true, bytes: bytes('v2')}), {name: 'Report.docx', token});
  assert.equal(await readFile(path, 'utf8'), 'v2'); assert.equal(dialogs, 0);
  // Changed outside Nebula: the save goes to a dialog, and the other version is kept.
  await writeFile(path, 'edited elsewhere'); await utimes(path, new Date(), new Date(Date.now() + 5000));
  target = join(dir, 'Report copy');
  const saved = await host.save({name: 'Report.docx', token, document: true, bytes: bytes('v3')});
  assert.equal(dialogs, 1); assert.equal(saved.name, 'Report copy.docx'); assert.ok(saved.token && saved.token !== token);
  assert.equal(await readFile(path, 'utf8'), 'edited elsewhere'); assert.equal(await readFile(join(dir, 'Report copy.docx'), 'utf8'), 'v3');
  // A token never redirects a save under another name (an export copy is always asked for).
  target = join(dir, 'Report.pdf');
  const pdf = await host.save({name: 'Report.pdf', token: saved.token, document: false, bytes: bytes('%PDF')});
  assert.equal(dialogs, 2); assert.equal(pdf.token, undefined);
  assert.equal((await readdir(dir)).filter(n => n.endsWith('.tmp')).length, 0);
});

test('cancelled and malformed saves write nothing', async () => {
  const {dir, host} = await setup();
  assert.equal(await host.save({name: 'A.docx', document: true, bytes: bytes('x')}), null);
  await assert.rejects(host.save({name: 'A.docx', bytes: bytes('x'), path: 'C:/Windows/x'}), /Invalid save request/);
  await assert.rejects(host.save({name: 'A.exe', document: true, bytes: bytes('x')}), /Invalid save request/);
  await assert.rejects(host.save({name: 'A.docx', bytes: new Uint8Array()}), /Invalid save request/);
  assert.deepEqual(await readdir(dir), []);
});

test('agent copies are new files in a supported format', async () => {
  const {files, host} = await setup();
  const first = await host.saveCopy({name: 'Plan', format: 'pdf', bytes: bytes('%PDF'), folder: files});
  const second = await host.saveCopy({name: 'Plan', format: 'pdf', bytes: bytes('%PDF2'), folder: files});
  assert.deepEqual((await readdir(files)).sort(), ['Plan (2).pdf', 'Plan.pdf']);
  assert.notEqual(first.path, second.path);
  await assert.rejects(host.saveCopy({name: 'Plan', format: 'exe', bytes: bytes('x'), folder: files}), /Invalid copy/);
});

test('recovery keeps the last unsaved document and finds a Word original again', async () => {
  const {dir, host, data} = await setup();
  const path = join(dir, 'Letter.docx'); await writeFile(path, 'orig');
  const {token} = await host.readDocument(path);
  await host.saveRecovery({name: 'Letter.docx', token, bytes: bytes('unsaved')});
  const after = await new WordHost({dialogs: {}, folder: () => dir, data}).recovery();
  assert.equal(after.name, 'Letter.docx'); assert.ok(after.token); assert.equal(Buffer.from(after.bytes).toString(), 'unsaved');
  // A non-Word original comes back as a new .docx (the copy is Word bytes).
  const md = join(dir, 'notes.md'); await writeFile(md, '#');
  const opened = await host.readDocument(md);
  await host.saveRecovery({name: 'notes.md', token: opened.token, bytes: bytes('docx bytes')});
  assert.deepEqual({...(await host.recovery()), bytes: undefined}, {name: 'notes.docx', token: null, bytes: undefined});
  await host.clearRecovery();
  assert.equal(await host.recovery(), null);
});

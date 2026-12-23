import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {wordAgentTools} from './word-agent-tools.mjs';
import {WordHost} from './word-host.mjs';

async function setup({approve = async () => true, planOnly = false} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'word-agent-')), chat = join(dir, 'chat'), files = join(dir, 'Files');
  await mkdir(chat, {recursive: true}); await mkdir(files, {recursive: true});
  await writeFile(join(chat, 'brief.docx'), 'docx'); await writeFile(join(chat, 'chart.png'), 'png'); await writeFile(join(files, 'notes.md'), '#'); await writeFile(join(chat, 'tool.exe'), 'x');
  const calls = [], approvals = [];
  const editor = async (op, args) => {
    calls.push([op, args]);
    if (op === 'copy') return {name: 'Brief.' + args.format, bytes: new Uint8Array(Buffer.from('copy-' + args.format))};
    if (op === 'view') return {width: 10, height: 5, bytes: new Uint8Array([1, 2, 3])};
    return {ok: op};
  };
  const host = new WordHost({dialogs: {}, folder: () => files, data: join(dir, 'data')});
  const tools = wordAgentTools({editor, host, folder: chat, filesRoot: files, planOnly, approve: async request => { approvals.push(request.title); return approve(request); }});
  const run = (name, args) => tools.find(t => t.definition.function.name === name).run(args);
  return {dir, chat, files, calls, approvals, tools, run};
}

test('plan mode offers only the looking tools', async () => {
  const {tools} = await setup({planOnly: true});
  assert.deepEqual(tools.map(t => t.definition.function.name), ['word_state', 'word_read', 'word_commands', 'word_view', 'word_files']);
});

test('files list documents and pictures; open and insert only allowed files', async () => {
  const {run, calls} = await setup();
  const {data} = await run('word_files', {});
  assert.deepEqual(data.files.map(f => f.file + ':' + f.kind).sort(), ['brief.docx:document', 'chart.png:picture', 'notes.md:document']);
  await run('word_open', {path: 'notes.md'});
  assert.equal(calls.at(-1)[0], 'open'); assert.equal(calls.at(-1)[1].name, 'notes.md'); assert.ok(calls.at(-1)[1].token);
  await assert.rejects(run('word_open', {path: 'tool.exe'}), /Choose a document/);
  await assert.rejects(run('word_open', {path: '../../outside.docx'}), /not found|outside/);
  await run('word_insert_picture', {path: 'chart.png', width: 200, alt: 'Sales chart'});
  assert.deepEqual(calls.at(-1), ['run', {command: 'insert.picture', params: {path: 'chart.png', data: Buffer.from('png').toString('base64'), width: 200, alt: 'Sales chart'}}]);
  await assert.rejects(run('word_insert_picture', {path: 'brief.docx'}), /Choose a picture/);
});

test('commands: UI and file commands are redirected; discarding and settings ask first', async () => {
  let allow = true;
  const {run, calls, approvals} = await setup({approve: async () => allow});
  await run('word_command', {command: 'text.insert', params: {text: 'Hi'}});
  assert.deepEqual(calls.at(-1), ['run', {command: 'text.insert', params: {text: 'Hi'}}]);
  await assert.rejects(run('word_command', {command: 'ui.print'}), /word_view/);
  await assert.rejects(run('word_command', {command: 'file.saveAs', params: {path: 'x.docx'}}), /Use word_save/);
  await assert.rejects(run('word_command', {command: 'insert.picture', params: {path: 'C:/x.png'}}), /Use word_insert_picture/);
  await run('word_command', {command: 'file.closeDocument', params: {}});
  assert.equal(approvals.length, 0, 'closing without force cannot discard work');
  await run('word_command', {command: 'file.closeDocument', params: {force: true}});
  await run('word_command', {command: 'file.encrypt', params: {password: 'x'}});
  assert.equal(approvals.length, 2);
  allow = false;
  const before = calls.length;
  await assert.rejects(run('word_command', {command: 'defaults.reset'}), /declined/);
  assert.equal(calls.length, before, 'nothing ran after a decline');
});

test('saves are new files in the chosen format and folder', async () => {
  const {run, chat, files} = await setup();
  const a = await run('word_save', {format: 'pdf'});
  const b = await run('word_save', {format: 'pdf', folder: 'chat', name: 'Final'});
  await run('word_save', {format: 'pdf'});
  assert.equal(a.data.saved, 'Brief.pdf'); assert.equal(b.data.saved, 'Final.pdf');
  assert.deepEqual((await readdir(files)).filter(n => n.endsWith('.pdf')).sort(), ['Brief (2).pdf', 'Brief.pdf']);
  assert.ok((await readdir(chat)).includes('Final.pdf'));
  await assert.rejects(run('word_save', {format: 'exe'}), /Invalid copy/);
});

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MarginDocuments } from './margin-documents.mjs';
import { markdownAgentTools, lineChanges } from './markdown-agent-tools.mjs';

// A stand-in for the Margin frame: the same operations margin-embedded.js answers, kept in memory.
function fakeEditor() {
  const tabs = []; let n = 0;
  const find = key => { const t = key ? tabs.find(t => t.key === key) : tabs.at(-1); if (!t) throw Error('No open Margin tab ' + key); return t; };
  const info = t => ({ tab: t.key, name: t.name, file: t.path || null, unsaved: t.text !== t.savedText, canSaveOver: !!t.docId });
  const ops = {
    list: () => ({ tabs: tabs.map(info) }),
    read: ({ tab }) => ({ ...info(find(tab)), text: find(tab).text }),
    text: ({ tab }) => { const t = find(tab); return { tab: t.key, name: t.name, file: t.path || null, docId: t.docId, unsaved: t.text !== t.savedText, text: t.text }; },
    open: ({ document: d }) => { const t = { key: 't' + ++n, name: d.name, text: d.text, savedText: d.text, path: d.path, docId: d.id }; tabs.push(t); return info(t); },
    new: ({ name, text }) => { const t = { key: 't' + ++n, name, text, savedText: '', path: '', docId: null }; tabs.push(t); return info(t); },
    replace: ({ tab, find: f, replace }) => { const t = find(tab); if (!t.text.includes(f)) throw Error('That text is not in ' + t.name); t.text = t.text.replace(f, replace); return info(t); },
    saved: ({ tab, doc, text }) => { const t = find(tab); Object.assign(t, { savedText: text, name: doc.name, path: doc.path, docId: doc.id }); return info(t); },
    close: ({ tab }) => { const t = find(tab); tabs.splice(tabs.indexOf(t), 1); return { closed: t.name, tabs: tabs.map(info) }; }
  };
  return { tabs, call: async (op, args = {}) => ops[op](args) };
}

const roots = [];
after(async()=>{ for (const root of roots) await rm(root,{recursive:true,force:true,maxRetries:3}); });
async function setup({ planOnly = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'md-agent-tools-')), folder = join(root, 'project'), files = join(root, 'files');
  roots.push(root);
  await mkdir(join(folder, 'docs'), { recursive: true }); await mkdir(files);
  const notes = join(folder, 'docs', 'notes.md');
  await writeFile(notes, '# Notes\n\nTeh plan.\n');
  await writeFile(join(root, 'outside.md'), '# Outside\n');
  const documents = new MarginDocuments({ folder: () => files, dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) } });
  const approvals = []; let answer = true;
  const editor = fakeEditor();
  const tools = markdownAgentTools({ documents, editor: editor.call, folder, filesRoot: files, planOnly, approve: async request => { approvals.push(request); return answer; } });
  const byName = Object.fromEntries(tools.map(t => [t.definition.function.name, t]));
  return { root, notes, files, tools, editor, approvals, call: (name, args = {}) => byName[name].run(args), setAnswer: v => { answer = v; } };
}

test('lists and opens Markdown inside the chat folder only, edits without asking, saves over the file only after approval', async () => {
  const t = await setup();
  const listed = (await t.call('md_list')).data;
  assert.deepEqual(listed.files.map(f => f.file.replaceAll('\\', '/')), ['docs/notes.md']);
  await assert.rejects(t.call('md_open', { path: join(t.root, 'outside.md') }), /outside this chat/);
  await assert.rejects(t.call('md_open', { path: 'docs/missing.md' }), /not found/);
  const opened = (await t.call('md_open', { path: 'docs/notes.md' })).data.opened;
  assert.equal(opened.file.replaceAll('\\', '/'), 'docs/notes.md');
  await t.call('md_replace', { tab: opened.tab, find: 'Teh plan.', replace: 'The plan.' });
  assert.equal(t.approvals.length, 0, 'unsaved edits do not ask');
  assert.equal(await readFile(t.notes, 'utf8'), '# Notes\n\nTeh plan.\n', 'nothing is written before a save');

  t.setAnswer(false);
  await assert.rejects(t.call('md_save', { tab: opened.tab }), /declined/);
  assert.equal(await readFile(t.notes, 'utf8'), '# Notes\n\nTeh plan.\n');
  assert.equal(t.approvals[0].alwaysAsk, true, 'saving over a file never offers Always allow');
  assert.match(t.approvals[0].title, /Save over notes\.md/);
  assert.match(t.approvals[0].detail, /1 line added, 1 removed/);
  t.setAnswer(true);
  assert.equal((await t.call('md_save', { tab: opened.tab })).data.saved, true);
  assert.equal(await readFile(t.notes, 'utf8'), '# Notes\n\nThe plan.\n');
  assert.equal(t.editor.tabs[0].savedText, '# Notes\n\nThe plan.\n', 'the tab is marked saved');
});

test('a save is refused when the file changed outside Nebula, and a copy never overwrites', async () => {
  const t = await setup();
  const { tab } = (await t.call('md_open', { path: 'docs/notes.md' })).data.opened;
  await t.call('md_replace', { tab, find: 'Teh', replace: 'The' });
  await writeFile(t.notes, '# Notes\n\nEdited elsewhere.\n');
  await assert.rejects(t.call('md_save', { tab }), /changed outside Nebula/);
  assert.equal(await readFile(t.notes, 'utf8'), '# Notes\n\nEdited elsewhere.\n');
  const first = (await t.call('md_save_copy', { tab })).data, second = (await t.call('md_save_copy', { tab })).data;
  assert.deepEqual([first.saved, second.saved], ['notes.md', 'notes-2.md']);
  assert.deepEqual((await readdir(t.files)).sort(), ['notes-2.md', 'notes.md']);
  assert.equal(t.approvals.length, 0, 'a new copy does not ask');
});

test('new tabs save as copies, closing unsaved work asks, plan mode only reads', async () => {
  const t = await setup();
  const { tab } = (await t.call('md_new', { name: 'preview.md', text: '# Preview\n' })).data.opened;
  await assert.rejects(t.call('md_save', { tab }), /md_save_copy/);
  await assert.rejects(t.call('md_close', { tab }), /unsaved changes/);
  t.setAnswer(false);
  await assert.rejects(t.call('md_close', { tab, discard: true }), /declined/);
  assert.equal(t.editor.tabs.length, 1);
  t.setAnswer(true);
  assert.equal((await t.call('md_close', { tab, discard: true })).data.closed, 'preview.md');
  assert.equal(t.editor.tabs.length, 0);

  const plan = await setup({ planOnly: true });
  assert.deepEqual(plan.tools.map(tool => tool.definition.function.name).sort(), ['md_list', 'md_open', 'md_read']);
  assert.ok(plan.tools.every(tool => tool.risk === 'read'));
});

test('lineChanges counts added and removed lines', () => {
  assert.deepEqual(lineChanges('a\nb\nc', 'a\nB\nc\nd'), { added: 2, removed: 1 });
  assert.deepEqual(lineChanges('same', 'same'), { added: 0, removed: 0 });
});

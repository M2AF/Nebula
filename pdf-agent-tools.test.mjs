import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import mupdf from 'mupdf';
import { PdfDocuments } from './pdf-documents.mjs';
import { pdfAgentTools } from './pdf-agent-tools.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function makePdf(pages) {
  const d = new mupdf.PDFDocument(), font = d.addSimpleFont(new mupdf.Font('Helvetica'));
  for (const lines of pages) d.insertPage(-1, d.addPage([0, 0, 612, 792], 0, { Font: { F1: font } },
    'BT /F1 14 Tf 50 720 Td ' + lines.map(l => '(' + l + ') Tj 0 -24 Td').join(' ') + ' ET'));
  const bytes = d.saveToBuffer('garbage=4').asUint8Array(); d.destroy(); return bytes;
}
const roots = [];
after(async()=>{ for (const root of roots) await rm(root,{recursive:true,force:true,maxRetries:3}); });
async function setup({ planOnly = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pdf-agent-tools-')), folder = join(root, 'project'), files = join(root, 'files'), outside = join(root, 'outside.pdf');
  roots.push(root);
  await mkdir(join(folder, 'docs'), { recursive: true }); await mkdir(files);
  const lease = join(folder, 'docs', 'lease.pdf');
  await writeFile(lease, makePdf([['Lease term starts Novmber 2026.', 'Rent is 1850 per month.'], ['Page two notes.'], ['Page three.']]));
  await writeFile(outside, makePdf([['Not in the project.']]));
  const documents = await new PdfDocuments({ folder: () => files, recovery: join(root, 'recovery'), dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) } }).init();
  const approvals = [], events = [];
  let answer = true;
  const tools = pdfAgentTools({ documents, folder, filesRoot: files, planOnly, notify: e => events.push(e), approve: async request => { approvals.push(request); return answer; } });
  const byName = Object.fromEntries(tools.map(t => [t.definition.function.name, t]));
  const call = async (name, args = {}) => (await byName[name].run(args));
  return { documents, tools, byName, call, approvals, events, lease, outside, files, setAnswer: v => { answer = v; } };
}

test('lists, opens inside the chat folder only, reads, finds and fixes text', async () => {
  const t = await setup();
  try {
    const listed = await t.call('pdf_list');
    assert.deepEqual(listed.data.files.map(f => f.file.replaceAll('\\', '/')), ['docs/lease.pdf']);
    await assert.rejects(t.call('pdf_open', { path: t.outside }), /outside this chat/);
    await assert.rejects(t.call('pdf_open', { path: 'docs/missing.pdf' }), /not found/);
    const { opened } = (await t.call('pdf_open', { path: 'docs/lease.pdf' })).data;
    assert.equal(opened.pages, 3);
    assert.equal((await t.call('pdf_open', { path: 'docs/lease.pdf' })).data.opened.id, opened.id, 'reopening returns the same tab');
    assert.equal(t.documents.list().length, 1);
    const found = (await t.call('pdf_find', { id: opened.id, text: 'novmber' })).data.matches;
    assert.equal(found.length, 1); assert.equal(found[0].page, 1);
    const page = (await t.call('pdf_read_page', { id: opened.id, page: 1 })).data;
    assert.match(page.text, /Rent is 1850/);
    assert.equal(page.lines[found[0].line].text, 'Lease term starts Novmber 2026.');
    await t.call('pdf_edit_text', { id: opened.id, page: 1, line: found[0].line, text: 'Lease term starts November 2026.' });
    assert.match((await t.call('pdf_read_page', { id: opened.id, page: 1 })).data.text, /November 2026/);
    assert.equal(t.documents.get(opened.id).dirty, true);
    await assert.rejects(t.call('pdf_read_page', { id: opened.id, page: 9 }), /does not exist/);
    assert.ok(t.events.some(e => e.type === 'pdf-agent' && e.id === opened.id && e.page === 0), 'the panel follows the edit');
    assert.equal(t.approvals.length, 0, 'reading and undoable edits do not ask');
    const image = await t.call('pdf_page_image', { id: opened.id, page: 2 });
    assert.ok(Buffer.isBuffer(image.image) && image.image.subarray(1, 4).toString() === 'PNG');
  } finally { await t.documents.close(); }
});

test('annotations, forms-free page changes, undo, and confirmations for delete, redact, save and discard', async () => {
  const t = await setup();
  try {
    const id = (await t.call('pdf_open', { path: 'docs/lease.pdf' })).data.opened.id;
    await t.call('pdf_annotate', { id, page: 1, kind: 'highlight', text: 'Rent is 1850' });
    await t.call('pdf_annotate', { id, page: 1, kind: 'comment', text: 'Rent', contents: 'Check this amount.' });
    await assert.rejects(t.call('pdf_annotate', { id, page: 1, kind: 'text_box' }), /contents/);
    const comments = (await t.call('pdf_read_page', { id, page: 1 })).data.comments;
    assert.deepEqual(comments.map(c => c.type).sort(), ['Highlight', 'Text']);
    assert.equal(comments.find(c => c.type === 'Text').contents, 'Check this amount.');

    await t.call('pdf_pages', { id, operation: 'move', page: 3, to: 1 });
    assert.match((await t.call('pdf_read_page', { id, page: 1 })).data.text, /Page three/);
    await t.call('pdf_undo', { id });
    assert.match((await t.call('pdf_read_page', { id, page: 1 })).data.text, /Lease term/);
    assert.equal(t.approvals.length, 0);

    t.setAnswer(false);
    await assert.rejects(t.call('pdf_pages', { id, operation: 'delete', page: 2 }), /declined/);
    assert.equal(t.documents.get(id).pages, 3);
    await assert.rejects(t.call('pdf_redact', { id, page: 1, text: 'Rent is 1850' }), /declined/);
    assert.match(t.approvals.at(-1).detail, /Rent is 1850/);
    t.setAnswer(true);
    await t.call('pdf_pages', { id, operation: 'delete', page: 2 });
    assert.equal(t.documents.get(id).pages, 2);
    await t.call('pdf_redact', { id, page: 1, text: 'Rent is 1850' });
    assert.doesNotMatch((await t.call('pdf_read_page', { id, page: 1 })).data.text, /1850/);
    assert.ok(t.approvals.every(a => a.alwaysAsk === true), 'risky changes never offer Always allow');

    const before = hash(await readFile(t.lease));
    t.setAnswer(false);
    await assert.rejects(t.call('pdf_save', { id }), /declined/);
    assert.equal(hash(await readFile(t.lease)), before, 'a declined save leaves the file alone');
    t.setAnswer(true);
    assert.equal((await t.call('pdf_save', { id })).data.saved, true);
    assert.notEqual(hash(await readFile(t.lease)), before);
    assert.equal(t.documents.get(id).dirty, false);

    const exported = (await t.call('pdf_export', { id, format: 'txt' })).data;
    assert.match(await readFile(join(t.files, exported.file), 'utf8'), /Lease term/);
    await t.call('pdf_marks', { id, position: 'footer', text: 'Page {page} of {pages}' });
    await assert.rejects(t.call('pdf_close', { id }), /unsaved edits/);
    const asked = t.approvals.length;
    await t.call('pdf_close', { id, discard: true });
    assert.equal(t.approvals.length, asked + 1);
    assert.equal(t.documents.list().length, 0);
  } finally { await t.documents.close(); }
});

test('new PDFs save as copies, and plan mode only offers reading tools', async () => {
  const t = await setup();
  try {
    const id = (await t.call('pdf_open', {})).data.opened.id;
    await assert.rejects(t.call('pdf_save', { id }), /pdf_export/);
    const copy = (await t.call('pdf_export', { id, format: 'pdf' })).data;
    assert.ok((await readFile(join(t.files, copy.file))).subarray(0, 5).toString() === '%PDF-');
    await t.call('pdf_close', { id, discard: true });
  } finally { await t.documents.close(); }
  const plan = await setup({ planOnly: true });
  try {
    assert.deepEqual(plan.tools.map(tool => tool.definition.function.name).sort(), ['pdf_find', 'pdf_list', 'pdf_open', 'pdf_page_image', 'pdf_read_page']);
    assert.ok(plan.tools.every(tool => tool.risk === 'read'));
  } finally { await plan.documents.close(); }
});

test('pdf_edit_text picks the line by its text, and a line number that disagrees changes nothing', async () => {
  const t = await setup();
  try {
    const { opened } = (await t.call('pdf_open', { path: 'docs/lease.pdf' })).data;
    // The live failure: the model counted lines from 1 and overwrote the rent line. find catches that before any change.
    await assert.rejects(t.call('pdf_edit_text', { id: opened.id, page: 1, line: 1, find: 'Novmber', text: 'Lease term starts November 2026.' }),
      /Line 1 does not contain "Novmber"; it is "Rent is 1850 per month\."\. "Novmber" is on line 0 \(lines count from 0\)\. Nothing was changed\./);
    assert.equal(t.documents.get(opened.id).dirty, false, 'nothing changed');
    await assert.rejects(t.call('pdf_edit_text', { id: opened.id, page: 1, find: 'Octobr', text: 'x' }), /"Octobr" is not on page 1/);
    await assert.rejects(t.call('pdf_edit_text', { id: opened.id, page: 1, text: 'x' }), /Say which line to replace/);
    // find replaces just the text it names (the live false completion: find "Novmber", text "November" replaced the whole line).
    const edited = (await t.call('pdf_edit_text', { id: opened.id, page: 1, find: 'Novmber', text: 'November' })).data;
    assert.equal(edited.after, 'Lease term starts November 2026.');
    assert.equal(edited.line, 0);
    assert.equal(edited.before, 'Lease term starts Novmber 2026.');
    const page = (await t.call('pdf_read_page', { id: opened.id, page: 1 })).data;
    // An edited line moves later in extraction order, so line numbers shift after an edit; find does not depend on them.
    assert.deepEqual(page.lines.slice(0, 2).map(l => l.text).sort(), ['Lease term starts November 2026.', 'Rent is 1850 per month.']);
    assert.doesNotMatch(page.text, /Novmber/);
    // Text on more than one line needs the line number too.
    await assert.rejects(t.call('pdf_edit_text', { id: opened.id, page: 1, find: 'e', text: 'x' }), /is on lines \d+, \d+ of page 1\. Add line to choose one\./);
    // A whole new line given with find still comes out as that line.
    const whole = (await t.call('pdf_edit_text', { id: opened.id, page: 1, find: 'Rent is 1850 per month.', text: 'Rent is 1900 per month.' })).data;
    assert.equal(whole.after, 'Rent is 1900 per month.');
  } finally { await t.documents.close(); }
});

test('a tab can be named by the file a model opened, and an unknown id lists the open tabs', async () => {
  const t = await setup();
  try {
    const { opened } = (await t.call('pdf_open', { path: 'docs/lease.pdf' })).data;
    const page = (await t.call('pdf_read_page', { id: 'docs/lease.pdf', page: 1 })).data;
    assert.equal(page.id, opened.id);
    assert.equal((await t.call('pdf_read_page', { id: 'lease.pdf', page: 1 })).data.id, opened.id);
    await assert.rejects(t.call('pdf_read_page', { id: 'invoice.pdf', page: 1 }), new RegExp('PDF tab not found\\. Use the id that pdf_open returned: ' + opened.id));
  } finally { await t.documents.close(); }
});

// Saved editor output is read back from disk and compared with the editor.
// PDF uses the real Margin PDF engine. Photoshoot uses the real agent commands and
// model with a stand-in canvas renderer. Word and Videoshoot editors are stand-ins
// for their web frames. Image and video files come from ffmpeg when it is installed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import mupdf from 'mupdf';
import { PNG } from 'pngjs';
import { zipSync, strToU8 } from 'fflate';
import { PdfDocuments } from './pdf-documents.mjs';
import { pdfAgentTools } from './pdf-agent-tools.mjs';
import { textDocx } from './pdf-export.mjs';
import { photoshootAgentTools } from './photoshoot-agent-tools.mjs';
import { PhotoshootHost } from './photoshoot-host.mjs';
import * as M from './native/margin-photoshoot/js/model.js';
import { createAgent } from './native/margin-photoshoot/js/agent.js';
import { wordAgentTools } from './word-agent-tools.mjs';
import { WordHost } from './word-host.mjs';
import { videoAgentTools } from './video-agent-tools.mjs';
import { VideoHost } from './video-host.mjs';
import { runAgent } from './agent.mjs';
import { withDocumentChecks, imageSize, checkMovie, checkDocxFormatting, checkVideoProject } from './artifact-checks.mjs';

const roots = [];
after(async () => { for (const root of roots) await rm(root, { recursive: true, force: true, maxRetries: 3 }); });
const temp = async name => { const root = await mkdtemp(join(tmpdir(), 'nebula-readback-' + name + '-')); roots.push(root); return root; };
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const ffmpeg = (args, out) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, out], { stdio: ['ignore', 'ignore', 'pipe'] });
const swap = (tools, name, run) => tools.map(t => t.definition.function.name === name ? { ...t, run } : t);
const runner = tools => {
  const byName = Object.fromEntries(tools.map(t => [t.definition.function.name, t]));
  return async (name, args = {}) => (await byName[name].run(args)).data;
};
const pngOf = (width, height) => {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([i % 251, 90, 200, 255], i);
  return PNG.sync.write(png);
};

// ---- PDF: the real engine ----
function makePdf(pages) {
  const d = new mupdf.PDFDocument(), font = d.addSimpleFont(new mupdf.Font('Helvetica'));
  for (const lines of pages) d.insertPage(-1, d.addPage([0, 0, 612, 792], 0, { Font: { F1: font } },
    'BT /F1 14 Tf 50 720 Td ' + lines.map(l => '(' + l + ') Tj 0 -24 Td').join(' ') + ' ET'));
  const bytes = d.saveToBuffer('garbage=4').asUint8Array(); d.destroy(); return bytes;
}
const pdfPages = bytes => {
  const d = new mupdf.PDFDocument(new Uint8Array(bytes));
  try { return Array.from({ length: d.countPages() }, (_, i) => d.loadPage(i).toStructuredText().asText()); } finally { d.destroy(); }
};
const LEASE = [['Lease term starts Novmber 2026.', 'Rent is 1850 per month.'], ['Page two notes.'], ['Page three.']];
const FIX = { page: 1, line: 0, text: 'Lease term starts November 2026.' };
const COMMENT = { page: 1, kind: 'comment', line: 1, contents: 'Confirm the rent.' };

async function pdfSetup() {
  const root = await temp('pdf'), folder = join(root, 'project'), files = join(root, 'files');
  await mkdir(join(folder, 'docs'), { recursive: true }); await mkdir(files);
  const lease = join(folder, 'docs', 'lease.pdf'), original = makePdf(LEASE);
  await writeFile(lease, original);
  const documents = await new PdfDocuments({ folder: () => files, recovery: join(root, 'recovery'),
    dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) } }).init();
  const raw = pdfAgentTools({ documents, folder, filesRoot: files, notify() {}, approve: async () => true });
  const id = (await runner(raw)('pdf_open', { path: 'docs/lease.pdf' })).opened.id;
  let n = 0;
  const fresh = async (bytes, ext) => { const path = join(files, 'stand-in-' + (n++) + '.' + ext); await writeFile(path, bytes); return path; };
  // A save that reports success with a fresh, non-empty file it chose itself.
  const faking = (name, produce) => runner(withDocumentChecks(swap(raw, name, async args => ({ savedPath: await produce(args), data: { saved: true } }))));
  return { root, files, lease, original, documents, raw, id, fresh, faking };
}

test('real PDF engine: a saved PDF and its PDF, text, Word and PNG exports match the open PDF', async () => {
  const t = await pdfSetup();
  try {
    const pdf = runner(withDocumentChecks(t.raw));
    assert.equal((await pdf('pdf_edit_text', { id: t.id, ...FIX })).documentVerified, true);
    assert.equal((await pdf('pdf_annotate', { id: t.id, ...COMMENT })).documentVerified, true);
    for (const format of ['pdf', 'txt', 'docx']) {
      const r = await pdf('pdf_export', { id: t.id, format });
      assert.equal(r.documentVerified, true, format + ': ' + r.documentProblem);
    }
    const png = await pdf('pdf_export', { id: t.id, format: 'png', page: 2 });
    assert.equal(png.documentVerified, true, png.documentProblem);
    const saved = await pdf('pdf_save', { id: t.id });
    assert.equal(saved.documentVerified, true, saved.documentProblem);
    // Independent of the checker: the file on disk holds the fix.
    assert.match(pdfPages(await readFile(t.lease))[0], /November 2026/);
  } finally { await t.documents.close(); }
});

test('a PDF save or export that writes stale, foreign or incomplete content is not verified', async () => {
  const t = await pdfSetup();
  try {
    const pdf = runner(withDocumentChecks(t.raw));
    await pdf('pdf_edit_text', { id: t.id, ...FIX });
    const withoutComment = join(t.files, (await pdf('pdf_export', { id: t.id, format: 'pdf' })).file);
    await pdf('pdf_annotate', { id: t.id, ...COMMENT });
    const stalePages = pdfPages(t.original), cases = [
      ['pdf_save', {}, async () => { await writeFile(t.lease, t.original); return t.lease; }, /page 1 text/],
      ['pdf_export', { format: 'pdf' }, () => t.fresh(makePdf([['Another document.']]), 'pdf'), /has 1 pages; the open PDF has 3/],
      ['pdf_export', { format: 'pdf' }, async () => t.fresh(await readFile(withoutComment), 'pdf'), /page 1 comments/],
      ['pdf_export', { format: 'pdf' }, () => t.fresh('<html>Export failed</html>', 'pdf'), /not a PDF/],
      ['pdf_export', { format: 'txt' }, () => t.fresh(stalePages.join('\n\f\n'), 'txt'), /page 1 text/],
      ['pdf_export', { format: 'docx' }, () => t.fresh(textDocx(stalePages), 'docx'), /page 1 text/],
      ['pdf_export', { format: 'docx' }, () => t.fresh(stalePages.join('\n'), 'docx'), /not a Word document/],
      ['pdf_export', { format: 'png', page: 1 }, () => t.fresh(pngOf(100, 100), 'png'), /not the size of page 1/],
    ];
    for (const [name, args, produce, problem] of cases) {
      const r = await t.faking(name, produce)(name, { id: t.id, ...args });
      assert.equal(r.documentVerified, false, name + ' ' + problem);
      assert.match(r.documentProblem, problem);
    }
  } finally { await t.documents.close(); }
});

test('a stale PDF save leaves the run partial, while the real save verifies it', async () => {
  for (const stale of [true, false]) {
    const t = await pdfSetup();
    try {
      const tools = stale ? swap(t.raw, 'pdf_save', async () => { await writeFile(t.lease, t.original); return { savedPath: t.lease, data: { saved: true } }; }) : t.raw;
      const steps = [{ name: 'pdf_edit_text', arguments: { id: t.id, ...FIX } }, { name: 'pdf_save', arguments: { id: t.id } }];
      let calls = 0, assessment;
      await runAgent({ task: 'Fix the month typo in the open lease PDF document and save it.', extraTools: withDocumentChecks(tools), record: () => {},
        infer: async () => { const step = steps[calls++]; return step ? { tool_calls: [{ function: step }] } : { content: 'Fixed the typo and saved the PDF.' }; },
        hooks: { onFinish: info => { assessment = info.assessment; } } });
      assert.equal(assessment.outcome, stale ? 'partial' : 'verified', JSON.stringify(assessment));
    } finally { await t.documents.close(); }
  }
});

// ---- Photoshoot: real agent commands and model, stand-in canvas ----
function photoEditor(render) {
  const tabs = []; let active = -1;
  const tab = () => tabs[active] || null, doc = () => tab()?.history.present || null;
  const ed = {
    tabs, tab, doc, active: () => active, brush: { size: 30, opacity: 1, color: '#5e18ea' },
    switchTab: i => { active = i; }, closeTab: i => { tabs.splice(i, 1); active = tabs.length - 1; },
    commit: next => { if (next && next !== doc()) tab().history.push(next); }, select: id => tab().history.replace({ ...doc(), selected: id }),
    undo: () => tab().history.undo(), redo: () => tab().history.redo(), patchLayer: (d, id, patch) => M.updateLayer(d, id, patch),
    fitView() {}, setZoom() {}, setTool() {}, cancelCrop() {}, showPanel() {},
    resizeTo: (w, h) => ed.commit(M.resizeCanvas(doc(), w, h, 'center')),
    createBlank: (width, height, background, name) => { tabs.push({ history: new M.History(M.createDocument({ name: name || 'Untitled design', width, height, background })) }); active = tabs.length - 1; },
    renderBytes: async (t, options) => render(t.history.present, options),
    textDefaults: () => ({ color: '#ffffff', shadow: true }), measure: l => ({ width: l.text.length * l.size * 0.5, height: l.size * 1.2 }),
    flush() {}, settle() {}, refresh() {}, brushChanged() {}, ui: () => ({ tool: 'move' }),
  };
  return createAgent(ed);
}
async function encodeImage(root, format, width, height) {
  if (format === 'image/png') return pngOf(width, height);
  const source = join(root, 'frame.png'), out = join(root, 'frame.' + (format === 'image/jpeg' ? 'jpg' : 'webp'));
  await writeFile(source, pngOf(width, height));
  ffmpeg(['-i', source], out);
  return new Uint8Array(await readFile(out));
}

test('Photoshoot exports are read back at the design size and scale, in the requested format', async t => {
  const root = await temp('photo'), chat = join(root, 'chat'), files = join(root, 'Files');
  await mkdir(chat); await mkdir(files);
  let mode = 'right';
  const agent = photoEditor(async (d, { format, scale }) => {
    const s = mode === 'ignores scale' ? 1 : scale, width = Math.round(d.width * s), height = Math.round(d.height * s);
    if (mode === 'png for everything') return pngOf(width, height);
    const bytes = await encodeImage(root, format, width, height);
    return mode === 'cut short' ? bytes.subarray(0, bytes.length >> 1) : bytes;
  });
  const photo = runner(withDocumentChecks(photoshootAgentTools({ editor: (op, args) => agent(op, args), host: new PhotoshootHost({ folder: () => files, dialogs: {} }),
    folder: chat, filesRoot: files, approve: async () => true })));
  await photo('photo_new', { width: 300, height: 200 });
  assert.equal((await photo('photo_add_text', { text: 'Sale' })).documentVerified, true);
  const formats = hasFfmpeg ? ['png', 'jpg', 'webp'] : ['png'];
  if (!hasFfmpeg) t.diagnostic('ffmpeg is not installed: JPEG and WebP exports were not encoded');
  for (const format of formats) {
    const r = await photo('photo_export', { format, scale: 0.5 });
    assert.equal(r.documentVerified, true, format + ': ' + r.documentProblem);
  }
  const wrong = [['ignores scale', 'png', /is 300×200; the design at this scale is 150×100/], ['cut short', 'png', /not a complete PNG/]];
  if (hasFfmpeg) wrong.push(['png for everything', 'jpg', /not a complete JPG/], ['cut short', 'webp', /not a complete WEBP/]);
  for (const [how, format, problem] of wrong) {
    mode = how;
    const r = await photo('photo_export', { format, scale: 0.5 });
    assert.equal(r.documentVerified, false, how);
    assert.match(r.documentProblem, problem);
  }
});

// ---- Word: stand-in editor frame, real WordHost ----
const xml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const wordFiles = {
  // Lines split across two runs, as Word does after formatting changes.
  docx: lines => zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8('<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      lines.map(l => '<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t xml:space="preserve">' + xml(l.slice(0, 5)) + '</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>' + xml(l.slice(5)) + '</w:t></w:r></w:p>').join('') +
      '</w:body></w:document>')
  }),
  odt: lines => zipSync({ mimetype: [strToU8('application/vnd.oasis.opendocument.text'), { level: 0 }],
    'content.xml': strToU8('<?xml version="1.0"?><office:document-content><office:body><office:text>' +
      lines.map(l => '<text:p text:style-name="P1"><text:span>' + xml(l).replace(/ {2}/g, ' <text:s/>') + '</text:span></text:p>').join('') + '</office:text></office:body></office:document-content>') }),
  html: lines => strToU8('<!DOCTYPE html><html><head><style>p{margin:0}</style></head><body>' + lines.map(l => '<p>' + xml(l) + '</p>').join('\n') + '</body></html>'),
  rtf: lines => strToU8('{\\rtf1\\ansi{\\fonttbl{\\f0 Calibri;}}\\f0\\fs22 ' + lines.map(l => l.replace(/[\\{}]/g, '\\$&')).join('\\par\n') + '}'),
  md: lines => strToU8(lines.map(l => l.replace(/[*_]/g, '\\$&')).join('\n\n')),
  tex: lines => strToU8('\\documentclass{article}\\begin{document}\n' + lines.map(l => l.replace(/[&%$#_]/g, '\\$&')).join('\n\n') + '\n\\end{document}'),
  txt: lines => strToU8(lines.join('\r\n')),
  pdf: lines => makePdf([lines]),
};
async function wordSetup() {
  const root = await temp('word'), chat = join(root, 'chat'), files = join(root, 'Files');
  await mkdir(chat); await mkdir(files);
  const original = 'Quarterly report\nSales rose in March.';
  const doc = { text: original, undo: [], copy: 'current' };
  const editor = async (op, args) => {
    if (op === 'read') return { text: doc.text, offset: 0, total: doc.text.length };
    if (op === 'state') return { paragraphs: doc.text.split('\n').length, words: doc.text.split(/\s+/).length };
    if (op === 'run' && args.command === 'text.insert') { doc.undo.push(doc.text); doc.text += '\n' + args.params.text; return { ok: true }; }
    if (op === 'run' && args.command === 'edit.undo') { doc.text = doc.undo.pop() ?? doc.text; return { ok: true }; }
    if (op === 'copy') {
      const text = { current: doc.text, stale: original, empty: '' }[doc.copy] ?? doc.text;
      const bytes = doc.copy === 'plain text' ? strToU8(doc.text) : wordFiles[args.format](text.split('\n'));
      return { name: 'Report.' + args.format, bytes };
    }
    throw Error('Unknown Margin Word action ' + op);
  };
  const word = runner(withDocumentChecks(wordAgentTools({ editor, host: new WordHost({ dialogs: {}, folder: () => files, data: join(root, 'data') }),
    folder: chat, filesRoot: files, approve: async () => true })));
  return { doc, word };
}
const ADDED = 'Total: 42 units & rising';

test('Word saves in every copy format hold the text this run added', async () => {
  const { word } = await wordSetup();
  assert.equal((await word('word_command', { command: 'text.insert', params: { text: ADDED } })).documentVerified, true);
  for (const format of Object.keys(wordFiles)) {
    const r = await word('word_save', { format });
    assert.equal(r.documentVerified, true, format + ': ' + r.documentProblem);
  }
});

test('a Word copy that is stale, empty or in the wrong format is not verified', async () => {
  const { doc, word } = await wordSetup();
  await word('word_command', { command: 'text.insert', params: { text: ADDED } });
  const cases = [['stale', 'docx', /text added in this run is missing/], ['stale', 'pdf', /text added in this run is missing/],
    ['stale', 'html', /text added in this run is missing/], ['empty', 'docx', /has no text/], ['plain text', 'docx', /not a valid docx/]];
  for (const [copy, format, problem] of cases) {
    doc.copy = copy;
    const r = await word('word_save', { format });
    assert.equal(r.documentVerified, false, copy + ' ' + format);
    assert.match(r.documentProblem, problem);
  }
  // Text the editor no longer shows, after an undo, is not demanded from the copy.
  await word('word_command', { command: 'edit.undo' });
  doc.copy = 'stale';
  assert.equal((await word('word_save', { format: 'docx' })).documentVerified, true);
});

// ---- Videoshoot: stand-in editor frame, real VideoHost and ffmpeg ----
test('Videoshoot exports are read back as complete MP4 and MOV movies', { skip: !hasFfmpeg && 'ffmpeg is not installed' }, async () => {
  const root = await temp('video'), chat = join(root, 'chat'), files = join(root, 'Files'), movie = join(root, 'render.mov');
  await mkdir(chat); await mkdir(files);
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10', '-t', '1', '-c:v', 'mjpeg', '-f', 'mov'], movie);
  const render = await readFile(movie);
  let bytes = render;
  const editor = async op => {
    if (op === 'render') return { name: 'Sequence 01', bytes: new Uint8Array(bytes) };
    throw Error('Unknown Margin Videoshoot action ' + op);
  };
  const video = runner(withDocumentChecks(videoAgentTools({ editor, host: new VideoHost({ dialogs: {}, folder: () => files, data: join(root, 'data'), ffmpeg: 'ffmpeg' }),
    folder: chat, filesRoot: files, approve: async () => true })));
  for (const format of ['mov', 'mp4']) {
    const r = await video('video_export', { format });
    assert.equal(r.documentVerified, true, format + ': ' + r.documentProblem);
  }
  for (const [wrong, problem] of [[render.subarray(0, render.length - 200), /cut short/], [Buffer.from('<html>Render failed: out of memory</html>'), /not an MP4\/MOV/]]) {
    bytes = wrong;
    const r = await video('video_export', { format: 'mov' });
    assert.equal(r.documentVerified, false);
    assert.match(r.documentProblem, problem);
  }
  assert.equal(await checkMovie(movie), '');
});

test('image headers give real encoder sizes and refuse truncated files', async t => {
  const root = await temp('images'), source = join(root, 'source.png');
  await writeFile(source, pngOf(37, 23));
  assert.deepEqual(imageSize(pngOf(37, 23), 'png'), [37, 23]);
  if (!hasFfmpeg) return t.diagnostic('ffmpeg is not installed: only PNG headers were checked');
  const encoded = [];
  for (const ext of ['jpg', 'webp', 'bmp', 'tiff']) {
    const out = join(root, 'image.' + ext);
    try { ffmpeg(['-i', source], out); } catch { t.diagnostic('ffmpeg could not encode ' + ext); continue; }
    const bytes = await readFile(out);
    assert.deepEqual(imageSize(bytes, ext), [37, 23], ext);
    if (ext !== 'tiff') assert.equal(imageSize(bytes.subarray(0, bytes.length >> 1), ext), null, ext + ' cut short');
    encoded.push(ext);
  }
  assert.ok(encoded.includes('jpg') && encoded.includes('bmp'), 'ffmpeg encodes JPEG and BMP');
  assert.equal(imageSize(pngOf(37, 23), 'jpg'), null, 'a PNG is not a JPEG');
});

test('Word formatting-only edits require matching DOCX XML formatting and reject unformatted or wrongly formatted saves', async () => {
  const root = await temp('word-fmt'), chat = join(root, 'chat'), files = join(root, 'Files');
  await mkdir(chat); await mkdir(files);
  const text = 'Quarterly heading\nBody paragraph.';
  let style = 'Normal', italic = false, saveStyle = 'Heading1', saveItalic = false;

  const makeDocx = (pStyle, isItalic) => zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8(
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      `<w:p><w:pPr><w:pStyle w:val="${pStyle}"/></w:pPr><w:r>${isItalic ? '<w:rPr><w:i/></w:rPr>' : ''}<w:t>Quarterly heading</w:t></w:r></w:p>` +
      '<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>Body paragraph.</w:t></w:r></w:p></w:body></w:document>'
    )
  });

  const editor = async (op, args) => {
    if (op === 'read') return { text, offset: 0, total: text.length };
    if (op === 'state') return { blocks: [{ index: 0, style, italic, text: 'Quarterly heading' }] };
    if (op === 'run' && args.command === 'para.style') { style = args.params.style; return { ok: true }; }
    if (op === 'run' && args.command === 'format.italic') { italic = true; return { ok: true }; }
    if (op === 'copy') return { name: 'Formatted.docx', bytes: makeDocx(saveStyle, saveItalic) };
    throw Error('Unknown Margin Word action ' + op);
  };
  const word = runner(withDocumentChecks(wordAgentTools({
    editor,
    host: new WordHost({ dialogs: {}, folder: () => files, data: join(root, 'data') }),
    folder: chat,
    filesRoot: files,
    approve: async () => true
  })));

  // Apply formatting-only change (text is completely unchanged)
  assert.equal((await word('word_command', { command: 'para.style', params: { style: 'Heading1' } })).documentVerified, true);
  assert.equal((await word('word_command', { command: 'format.italic', params: {} })).documentVerified, true);

  // Positive: saved DOCX has both Heading1 and <w:i/>
  saveStyle = 'Heading1'; saveItalic = true;
  const okSave = await word('word_save', { format: 'docx', name: 'OkFormatted', folder: 'chat' });
  assert.equal(okSave.documentVerified, true, okSave.documentProblem);

  // Negative 1: same text, wrong style (Heading2 instead of Heading1)
  saveStyle = 'Heading2'; saveItalic = true;
  const wrongStyle = await word('word_save', { format: 'docx', name: 'WrongStyle', folder: 'chat' });
  assert.equal(wrongStyle.documentVerified, false);
  assert.match(wrongStyle.documentProblem, /Heading1.*missing/i);

  // Negative 2: same text, missing italic (<w:i/> absent)
  saveStyle = 'Heading1'; saveItalic = false;
  const missingItalic = await word('word_save', { format: 'docx', name: 'MissingItalic', folder: 'chat' });
  assert.equal(missingItalic.documentVerified, false);
  assert.match(missingItalic.documentProblem, /italic.*missing/i);

  // Direct XML helper checks
  assert.equal(checkDocxFormatting('<w:p><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>x</w:t></w:r></w:p>', [{ kind: 'bold' }]), 'formatting applied in this run (bold) is missing from the saved docx file');
});

test('Videoshoot .fcproj saves verify sequence, clip order, and timing, rejecting mismatched project contents despite save receipt', async () => {
  const root = await temp('video-proj'), chat = join(root, 'chat'), files = join(root, 'Files');
  await mkdir(chat); await mkdir(files);

  const liveState = {
    project: { name: 'Cut', items: [{ id: 1, name: 'clip-a.mp4' }, { id: 2, name: 'clip-b.mp4' }] },
    sequence: {
      name: 'MainEdit',
      video: [{
        name: 'Video 1',
        items: [
          { clip: 10, name: 'clip-a.mp4', start: 0, duration: 1500 },
          { clip: 11, name: 'clip-b.mp4', start: 1500, duration: 1000 }
        ]
      }],
      audio: []
    }
  };

  let savedJson = {
    format: 'fcproj',
    version: 1,
    sequences: [{
      name: 'MainEdit',
      tracks: [{
        name: 'Video 1',
        clips: [
          { clip: 10, name: 'clip-a.mp4', start: 0, duration: 1500 },
          { clip: 11, name: 'clip-b.mp4', start: 1500, duration: 1000 }
        ]
      }]
    }]
  };

  const editor = async op => {
    if (op === 'state') return liveState;
    if (op === 'save-project') return { name: 'Cut.fcproj', bytes: new Uint8Array(Buffer.from(typeof savedJson === 'string' ? savedJson : JSON.stringify(savedJson))) };
    throw Error('Unknown Margin Videoshoot action ' + op);
  };
  const video = runner(withDocumentChecks(videoAgentTools({
    editor,
    host: new VideoHost({ dialogs: {}, folder: () => files, data: join(root, 'data'), ffmpeg: 'ffmpeg' }),
    folder: chat,
    filesRoot: files,
    approve: async () => true
  })));

  // Positive: saved .fcproj matches sequence name, clip order, and timing
  const ok = await video('video_save', { name: 'GoodCut', folder: 'chat' });
  assert.equal(ok.documentVerified, true, ok.documentProblem);

  // Negative 1: empty JSON object {} with successful save receipt
  savedJson = {};
  const empty = await video('video_save', { name: 'EmptyCut', folder: 'chat' });
  assert.equal(empty.documentVerified, false);
  assert.match(empty.documentProblem, /not a valid \.fcproj/i);

  // Negative 2: wrong clip order (clip-b before clip-a)
  savedJson = {
    format: 'fcproj',
    sequences: [{
      name: 'MainEdit',
      tracks: [{
        name: 'Video 1',
        clips: [
          { clip: 11, name: 'clip-b.mp4', start: 0, duration: 1000 },
          { clip: 10, name: 'clip-a.mp4', start: 1000, duration: 1500 }
        ]
      }]
    }]
  };
  const wrongOrder = await video('video_save', { name: 'WrongOrder', folder: 'chat' });
  assert.equal(wrongOrder.documentVerified, false);
  assert.match(wrongOrder.documentProblem, /clip order differs/i);

  // Negative 3: wrong clip duration (trim not persisted)
  savedJson = {
    format: 'fcproj',
    sequences: [{
      name: 'MainEdit',
      tracks: [{
        name: 'Video 1',
        clips: [
          { clip: 10, name: 'clip-a.mp4', start: 0, duration: 1500 },
          { clip: 11, name: 'clip-b.mp4', start: 1500, duration: 500 }
        ]
      }]
    }]
  };
  const wrongDur = await video('video_save', { name: 'WrongDur', folder: 'chat' });
  assert.equal(wrongDur.documentVerified, false);
  assert.match(wrongDur.documentProblem, /clip duration differs/i);

  assert.equal(await checkVideoProject(join(chat, 'GoodCut.fcproj'), liveState), '');
});

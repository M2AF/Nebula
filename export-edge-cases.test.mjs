import test from 'node:test';
import assert from 'node:assert/strict';
import mupdf from 'mupdf';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';
import { PdfDocuments } from './pdf-documents.mjs';
import { PdfEngine } from './pdf-engine.mjs';
import { pdfAgentTools } from './pdf-agent-tools.mjs';
import { photoshootAgentTools } from './photoshoot-agent-tools.mjs';
import { PhotoshootHost } from './photoshoot-host.mjs';
import { wordAgentTools } from './word-agent-tools.mjs';
import { WordHost } from './word-host.mjs';
import { withDocumentChecks, checkImage, imageSize } from './artifact-checks.mjs';

const temps = [];
async function temp(prefix) {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-export-edge-' + prefix + '-'));
  temps.push(dir);
  return dir;
}
test.after(async () => {
  for (const dir of temps) await rm(dir, { recursive: true, force: true }).catch(() => {});
});

function runner(tools) {
  const map = new Map(tools.map(t => [t.definition.function.name, t.run]));
  return async (name, args = {}) => (await map.get(name)(args)).data;
}

function makePdfPages(pageLines) {
  const doc = new mupdf.PDFDocument();
  try {
    const font = doc.addSimpleFont(new mupdf.Font('Helvetica'));
    for (const lines of pageLines) {
      const content = lines.map((line, i) => `BT /F0 12 Tf 40 ${740 - i * 18} Td (${String(line).replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n');
      doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, { Font: { F0: font } }, content));
    }
    return Buffer.from(doc.saveToBuffer('compress').asUint8Array());
  } finally {
    doc.destroy();
  }
}

function makePng(width, height) {
  // Fast solid-color RGBA PNG with valid CRC32 & zlib compression (suitable for 12 MP tests).
  const rowLen = width * 4 + 1;
  const row = Buffer.alloc(rowLen);
  row[0] = 0;
  for (let x = 0; x < width; x++) {
    row[1 + x * 4] = 40;
    row[1 + x * 4 + 1] = 120;
    row[1 + x * 4 + 2] = 200;
    row[1 + x * 4 + 3] = 255;
  }
  const raw = Buffer.allocUnsafe(rowLen * height);
  for (let y = 0; y < height; y++) row.copy(raw, y * rowLen);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 1 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

test('password-protected PDF export opens with correct password, fails with wrong password, and is flagged by readback', async () => {
  const root = await temp('pdf-pw');
  const files = join(root, 'Files');
  const dataDir = join(root, 'data');
  await mkdir(files, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const sourcePdf = join(files, 'secret-source.pdf');
  await writeFile(sourcePdf, makePdfPages([['Confidential page one', 'Secret code: NEBULA-PW-901'], ['Confidential page two']]));

  const docs = new PdfDocuments({ recovery: dataDir, dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) }, folder: () => files });
  try {
    await docs.init();
    const opened = await docs.open(sourcePdf);
    const tempPassword = 'TempPass#2026';

    // 1. Export password-protected copy
    const protectedOut = await docs.export(opened.id, { password: tempPassword });
    const protectedPath = docs.output(protectedOut.ref.id);
    const protectedBytes = await readFile(protectedPath);

    // 2. Independent MuPDF verification: requires password, rejects wrong password, unlocks with correct password
    const rawDoc = new mupdf.PDFDocument(new Uint8Array(protectedBytes));
    try {
      assert.equal(rawDoc.needsPassword(), true, 'exported PDF must require a password');
      assert.equal(rawDoc.authenticatePassword('WrongPassword!'), 0, 'wrong password must fail');
      assert.notEqual(rawDoc.authenticatePassword(tempPassword), 0, 'correct password must unlock');
      assert.equal(rawDoc.countPages(), 2);
      const p0 = rawDoc.loadPage(0);
      try {
        const st = p0.toStructuredText('preserve-images');
        try { assert.match(st.asText(), /NEBULA-PW-901/); } finally { st.destroy(); }
      } finally { p0.destroy(); }
    } finally {
      rawDoc.destroy();
    }

    // 3. PdfEngine rejects wrong password and opens with correct password
    assert.throws(() => new PdfEngine(protectedBytes, 'WrongPassword!'), /PDF_PASSWORD_REQUIRED/);
    const engine = new PdfEngine(protectedBytes, tempPassword);
    try {
      assert.equal(engine.doc.countPages(), 2);
      assert.match(engine.info(0).text, /NEBULA-PW-901/);
    } finally {
      engine.close();
    }

    // 4. Unencrypted copy opens without password
    const decryptedOut = await docs.export(opened.id, { decrypt: true });
    const decryptedBytes = await readFile(docs.output(decryptedOut.ref.id));
    const decDoc = new mupdf.PDFDocument(new Uint8Array(decryptedBytes));
    try { assert.equal(decDoc.needsPassword(), false); assert.equal(decDoc.countPages(), 2); } finally { decDoc.destroy(); }

    // 5. pdf_open agent tool refuses password-protected PDFs with a clear prompt to unlock in UI
    const agent = runner(withDocumentChecks(pdfAgentTools({ documents: docs, folder: files, filesRoot: files, approve: async () => true })));
    await assert.rejects(() => agent('pdf_open', { path: protectedPath }), /password-protected/i);

    // 6. withDocumentChecks honestly reports password-protected saved PDFs as unreadable (never falsely verified)
    const freshProtectedPath = join(files, 'fresh-protected.pdf');
    const wrapped = withDocumentChecks([
      { definition: { type: 'function', function: { name: 'pdf_read_page' } }, run: async () => ({ data: { pages: 2, text: 'Confidential page one', comments: [], fields: [] } }) },
      { definition: { type: 'function', function: { name: 'pdf_save' } }, run: async () => { await writeFile(freshProtectedPath, protectedBytes); return { savedPath: freshProtectedPath, data: { saved: true } }; } }
    ]);
    const saveRes = await wrapped.find(t => t.definition.function.name === 'pdf_save').run({ id: opened.id });
    assert.equal(saveRes.data.documentVerified, false);
    assert.match(saveRes.data.documentProblem, /password protected/i);
  } finally {
    await docs.close();
  }
});

test('large 75-page PDF export verifies sampled pages and detects tampering on last/touched page', async () => {
  const root = await temp('pdf-large');
  const files = join(root, 'Files');
  const dataDir = join(root, 'data');
  await mkdir(files, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const pages = Array.from({ length: 75 }, (_, i) => [`Large report page ${i + 1}`, `Marker P-${i + 1} original text`]);
  const pdfPath = join(files, 'large-75.pdf');
  await writeFile(pdfPath, makePdfPages(pages));

  const docs = new PdfDocuments({ recovery: dataDir, dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) }, folder: () => files });
  try {
    await docs.init();
    const opened = await docs.open(pdfPath);
    const agent = runner(withDocumentChecks(pdfAgentTools({ documents: docs, folder: files, filesRoot: files, approve: async () => true })));

    // Edit page 40 (middle page outside first 10 / last 5) so touched-page sampling must verify it
    const edit = await agent('pdf_edit_text', { id: opened.id, page: 40, line: 1, text: 'Marker P-40 updated' });
    assert.equal(edit.documentVerified, true, edit.documentProblem);

    const saved = await agent('pdf_save', { id: opened.id });
    assert.equal(saved.documentVerified, true, saved.documentProblem);

    // Tamper page 75 on disk and confirm readback catches it
    const tampered = makePdfPages(pages.map((p, idx) => idx === 74 ? ['TAMPERED PAGE 75'] : idx === 39 ? ['Large report page 40', 'Marker P-40 updated'] : p));
    const tamperedPath = join(files, 'tampered-75.pdf');
    const wrapped = withDocumentChecks([
      { definition: { type: 'function', function: { name: 'pdf_read_page' } }, run: async args => ({ data: { pages: 75, text: (args.page === 40 ? 'Large report page 40\nMarker P-40 updated' : pages[args.page - 1].join('\n')), comments: [], fields: [] } }) },
      { definition: { type: 'function', function: { name: 'pdf_save' } }, run: async () => { await writeFile(tamperedPath, tampered); return { savedPath: tamperedPath, data: { saved: true } }; } }
    ]);
    const bad = await wrapped.find(t => t.definition.function.name === 'pdf_save').run({ id: opened.id });
    assert.equal(bad.data.documentVerified, false);
    assert.match(bad.data.documentProblem, /page 75 text/i);
  } finally {
    await docs.close();
  }
});

test('large 12MP Photoshoot PNG export (4000x3000 at scale 4) verifies cleanly and >100MP checkImage is declined', async () => {
  const root = await temp('photo-large');
  const chat = join(root, 'chat');
  const files = join(root, 'Files');
  await mkdir(chat, { recursive: true });
  await mkdir(files, { recursive: true });

  const largePng = makePng(4000, 3000);
  assert.deepEqual(imageSize(largePng, 'png'), [4000, 3000]);

  const editor = async op => {
    if (op === 'state') return { current: { tab: 't1', width: 1000, height: 750, layers: [{ id: 'l1' }] } };
    if (op === 'render') return { tab: 't1', name: 'Poster', width: 4000, height: 3000, bytes: largePng };
    if (op === 'exported') return { ok: true };
    throw Error('Unexpected op: ' + op);
  };
  const photo = runner(withDocumentChecks(photoshootAgentTools({
    editor,
    host: new PhotoshootHost({ dialogs: {}, folder: () => files, data: join(root, 'data') }),
    folder: chat,
    filesRoot: files,
    approve: async () => true
  })));

  const exported = await photo('photo_export', { format: 'png', name: 'Poster-4x', scale: 4, folder: 'chat' });
  assert.equal(exported.documentVerified, true, exported.documentProblem);
  assert.equal(exported.width, 4000);
  assert.equal(exported.height, 3000);

  // checkImage declines >100MP PNG header safely without exhausting memory
  const oversizedHeader = Buffer.alloc(32);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(oversizedHeader, 0);
  oversizedHeader.writeUInt32BE(13, 8);
  oversizedHeader.write('IHDR', 12, 'ascii');
  oversizedHeader.writeUInt32BE(12000, 16);
  oversizedHeader.writeUInt32BE(10000, 20); // 120 MP > 100 MP cap
  const oversizedPath = join(chat, 'too-big.png');
  await writeFile(oversizedPath, oversizedHeader);
  const res = await checkImage(oversizedPath, 'Create a 12000x10000 PNG');
  assert.equal(res.ok, false);
  assert.match(res.problem, /could not be decoded/i);
});

test('large 120-paragraph Word DOCX export verifies added text and Heading1 formatting', async () => {
  const root = await temp('word-large');
  const chat = join(root, 'chat');
  const files = join(root, 'Files');
  await mkdir(chat, { recursive: true });
  await mkdir(files, { recursive: true });

  const paragraphs = Array.from({ length: 120 }, (_, i) => `Section ${i + 1}: Large document verification paragraph.`);
  let text = paragraphs.join('\n');
  const addedLine = 'Final verified summary line 121.';
  let style = 'Normal';

  const makeLargeDocx = () => zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8(
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      text.split('\n').map((line, i) => `<w:p><w:pPr><w:pStyle w:val="${i === 0 ? style : 'Normal'}"/></w:pPr><w:r><w:t>${line}</w:t></w:r></w:p>`).join('') +
      '</w:body></w:document>'
    )
  });

  const editor = async (op, args) => {
    if (op === 'read') return { text, offset: 0, total: text.length };
    if (op === 'state') return { blocks: [{ index: 0, style, text: paragraphs[0] }], paragraphs: text.split('\n').length };
    if (op === 'run' && args.command === 'text.insert') { text += '\n' + args.params.text; return { ok: true }; }
    if (op === 'run' && args.command === 'para.style') { style = args.params.style; return { ok: true }; }
    if (op === 'copy') return { name: 'LargeReport.docx', bytes: makeLargeDocx() };
    throw Error('Unexpected op: ' + op);
  };
  const word = runner(withDocumentChecks(wordAgentTools({
    editor,
    host: new WordHost({ dialogs: {}, folder: () => files, data: join(root, 'data') }),
    folder: chat,
    filesRoot: files,
    approve: async () => true
  })));

  assert.equal((await word('word_command', { command: 'text.insert', params: { text: addedLine } })).documentVerified, true);
  assert.equal((await word('word_command', { command: 'para.style', params: { style: 'Heading1' } })).documentVerified, true);
  const saved = await word('word_save', { format: 'docx', name: 'LargeReport', folder: 'chat' });
  assert.equal(saved.documentVerified, true, saved.documentProblem);
});

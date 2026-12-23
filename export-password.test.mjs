import test from 'node:test';
import assert from 'node:assert/strict';
import mupdf from 'mupdf';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PdfDocuments } from './pdf-documents.mjs';
import { pdfAgentTools } from './pdf-agent-tools.mjs';
import { wordAgentTools } from './word-agent-tools.mjs';
import { WordHost } from './word-host.mjs';
import { withDocumentChecks } from './artifact-checks.mjs';
import { runAgent, redactSensitiveArgs } from './agent.mjs';
import { normalizeSettings } from './ollama.mjs';
import { RunJournal } from './run-journal.mjs';
import { createRunMetrics } from './run-metrics.mjs';

const temps = [];
async function temp(prefix) {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-pw-export-' + prefix + '-'));
  temps.push(dir);
  return dir;
}
test.after(async () => {
  for (const dir of temps) await rm(dir, { recursive: true, force: true }).catch(() => {});
});

function makePdf(lines) {
  const doc = new mupdf.PDFDocument();
  try {
    const font = doc.addSimpleFont(new mupdf.Font('Helvetica'));
    const content = lines.map((line, i) => `BT /F0 12 Tf 40 ${740 - i * 18} Td (${String(line).replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n');
    doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, { Font: { F0: font } }, content));
    return Buffer.from(doc.saveToBuffer('compress').asUint8Array());
  } finally {
    doc.destroy();
  }
}

test('pdf_export and pdf_save encrypt PDFs with password, verify readback, and refuse unsupported formats', async () => {
  const root = await temp('pdf');
  const files = join(root, 'Files');
  const recovery = join(root, 'recovery');
  await mkdir(files, { recursive: true });
  await mkdir(recovery, { recursive: true });

  const sourcePdf = join(files, 'contract.pdf');
  await writeFile(sourcePdf, makePdf(['Contract clause 1', 'Amount: 5000']));

  const approvalCards = [];
  const docs = await new PdfDocuments({
    recovery,
    folder: () => files,
    dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) }
  }).init();

  try {
    const opened = await docs.open(sourcePdf);
    const tools = withDocumentChecks(pdfAgentTools({
      documents: docs,
      folder: files,
      filesRoot: files,
      approve: async card => { approvalCards.push(card); return true; }
    }));
    const run = (name, args) => tools.find(t => t.definition.function.name === name).run(args);

    const secret = 'SuperSecret#9876';

    // 1. pdf_export format=pdf with password encrypts & passes readback
    const exported = await run('pdf_export', { id: opened.id, format: 'pdf', password: secret });
    assert.equal(exported.data.documentVerified, true, exported.data.documentProblem);
    assert.equal(exported.data.passwordProtected, true);
    assert.equal(JSON.stringify(exported).includes(secret), false, 'password must not appear in tool result');

    const exportedPath = join(files, exported.data.file);
    const rawDoc = new mupdf.PDFDocument(new Uint8Array(await readFile(exportedPath)));
    try {
      assert.equal(rawDoc.needsPassword(), true);
      assert.equal(rawDoc.authenticatePassword('wrong'), 0);
      assert.notEqual(rawDoc.authenticatePassword(secret), 0);
    } finally { rawDoc.destroy(); }

    // 2. pdf_export unsupported format (txt/docx/png) refuses clearly instead of writing unprotected file
    for (const fmt of ['txt', 'docx', 'png']) {
      await assert.rejects(() => run('pdf_export', { id: opened.id, format: fmt, password: secret }), /only supported for PDF/i);
    }

    // 3. pdf_save with password encrypts in place and approval card omits password
    const saved = await run('pdf_save', { id: opened.id, password: secret });
    assert.equal(saved.data.documentVerified, true, saved.data.documentProblem);
    assert.equal(saved.data.passwordProtected, true);
    assert.equal(approvalCards.length, 1);
    assert.equal(JSON.stringify(approvalCards).includes(secret), false, 'password must not appear in approval card');
    assert.equal(JSON.stringify(saved).includes(secret), false, 'password must not appear in save result');
  } finally {
    await docs.close();
  }
});

test('word_save supports password for PDF export, verifies readback, and refuses password for non-PDF formats', async () => {
  const root = await temp('word');
  const chat = join(root, 'chat');
  const files = join(root, 'Files');
  await mkdir(chat, { recursive: true });
  await mkdir(files, { recursive: true });

  const text = 'Confidential memo\nApproved by finance.';
  const pdfBytes = makePdf(text.split('\n'));
  const editor = async op => {
    if (op === 'read') return { text, offset: 0, total: text.length };
    if (op === 'copy') return { name: 'Memo.pdf', bytes: new Uint8Array(pdfBytes) };
    throw Error('Unexpected op: ' + op);
  };
  const tools = withDocumentChecks(wordAgentTools({
    editor,
    host: new WordHost({ dialogs: {}, folder: () => files, data: join(root, 'data') }),
    folder: chat,
    filesRoot: files,
    approve: async () => true
  }));
  const run = (name, args) => tools.find(t => t.definition.function.name === name).run(args);

  const secret = 'WordSecret#4321';

  // Non-PDF formats refuse clearly
  for (const fmt of ['docx', 'odt', 'rtf', 'html', 'txt']) {
    await assert.rejects(() => run('word_save', { format: fmt, name: 'Memo', folder: 'chat', password: secret }), /not supported for/i);
  }

  // PDF format encrypts and verifies readback
  const saved = await run('word_save', { format: 'pdf', name: 'MemoLocked', folder: 'chat', password: secret });
  assert.equal(saved.data.documentVerified, true, saved.data.documentProblem);
  assert.equal(saved.data.passwordProtected, true);
  assert.equal(JSON.stringify(saved).includes(secret), false);

  const doc = new mupdf.PDFDocument(new Uint8Array(await readFile(join(chat, 'MemoLocked.pdf'))));
  try {
    assert.equal(doc.needsPassword(), true);
    assert.equal(doc.authenticatePassword('bad'), 0);
    assert.notEqual(doc.authenticatePassword(secret), 0);
  } finally { doc.destroy(); }
});

test('export password never leaks into transcripts, telemetry, run journals, checkpoints, logs, or approval cards', async () => {
  const root = await temp('redact');
  const files = join(root, 'Files');
  const recovery = join(root, 'recovery');
  const journalDir = join(root, 'journal');
  await mkdir(files, { recursive: true });
  await mkdir(recovery, { recursive: true });

  const sourcePdf = join(files, 'leak-check.pdf');
  await writeFile(sourcePdf, makePdf(['Sensitive document']));
  const secret = 'NEVER-LEAK-THIS-PASS-7741';

  const docs = await new PdfDocuments({
    recovery,
    folder: () => files,
    dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) }
  }).init();

  try {
    const opened = await docs.open(sourcePdf);
    const recordedEvents = [];
    const approvalCards = [];
    const checkpoints = [];
    let finishedPayload = null;
    const journal = new RunJournal(journalDir);
    const metrics = createRunMetrics({ runId: 'pw-run-1', backend: 'ollama', profile: 'smart', model: 'mock', category: 'editor' });

    const tools = withDocumentChecks(pdfAgentTools({
      documents: docs,
      folder: files,
      filesRoot: files,
      approve: async card => {
        approvalCards.push(card);
        await journal.save({ runId: 'pw-run-1', chatId: 'c1', task: 'save pdf', status: 'running', pendingApproval: card });
        return true;
      }
    }));

    let turn = 0;
    const answer = await runAgent({
      task: 'Save the open PDF with password protection.',
      settings: normalizeSettings({ numCtx: 32768, think: false, temperature: 0 }),
      extraTools: tools,
      approve: async card => { approvalCards.push(card); return true; },
      record: event => { recordedEvents.push(event); metrics.recordTool(event); },
      hooks: {
        onCheckpoint: async cp => {
          checkpoints.push(cp);
          await journal.save({ runId: 'pw-run-1', chatId: 'c1', task: 'save pdf', status: 'running', checkpoint: cp });
        },
        onFinish: payload => { finishedPayload = payload; }
      },
      infer: async () => {
        turn++;
        if (turn === 1) {
          return {
            content: '', thinking: '',
            tool_calls: [{ function: { name: 'pdf_save', arguments: { id: opened.id, password: secret } } }]
          };
        }
        return { content: 'Saved leak-check.pdf with password protection.', thinking: '', tool_calls: [] };
      }
    });

    const telemetryRow = metrics.finish({ status: 'completed', outcome: 'verified' });
    const journalRaw = await readFile(join(journalDir, 'pw-run-1.json'), 'utf8');

    assert.match(answer, /password protection/i);
    assert.equal(JSON.stringify(finishedPayload?.messages || []).includes(secret), false, 'transcript messages must not contain password');
    assert.equal(JSON.stringify(recordedEvents).includes(secret), false, 'recorded tool events/logs must not contain password');
    assert.equal(JSON.stringify(approvalCards).includes(secret), false, 'approval cards must not contain password');
    assert.equal(JSON.stringify(checkpoints).includes(secret), false, 'checkpoints must not contain password');
    assert.equal(JSON.stringify(telemetryRow).includes(secret), false, 'telemetry row must not contain password');
    assert.equal(journalRaw.includes(secret), false, 'run journal on disk must not contain password');

    assert.deepEqual(redactSensitiveArgs({ id: '1', password: secret, nested: { token: 'abc' } }), { id: '1', password: '[redacted]', nested: { token: '[redacted]' } });
  } finally {
    await docs.close();
  }
});

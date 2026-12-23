// Durable recovery for a real document export: a verified save leaves a receipt in the run's checkpoint. After an
// interruption between the save and the run's completion, the resumed run recognises the file it already wrote
// and does not save a second copy; a file that changed since is saved again through the normal path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgent } from './agent.mjs';
import { withDocumentChecks } from './artifact-checks.mjs';

// Markdown tools shaped like markdown-agent-tools.mjs: md_save_copy never overwrites, so a repeat adds "name (2).md".
function markdownTools(folder, saves) {
  const tools = [
    { risk: 'read', definition: { type: 'function', function: { name: 'md_save_copy', parameters: { type: 'object',
      properties: { name: { type: 'string' } }, required: [], additionalProperties: false } } },
      run: async args => {
        const base = (args.name || 'copy.md').replace(/\.md$/i, '');
        let file = join(folder, base + '.md');
        for (let n = 2; existsSync(file); n++) file = join(folder, base + ' (' + n + ').md');
        writeFileSync(file, '# Report\n\nTotal: 42\n');
        saves.push(file);
        return { savedPath: file, savedText: '# Report\n\nTotal: 42\n', data: { saved: file.split(/[\\/]/).at(-1), folder: 'Files' } };
      } }
  ];
  return withDocumentChecks(tools);
}
const task = 'Save a copy of the open Margin note as report.md.';

async function interruptedRun(folder, saves) {
  let checkpoint = null, call = 0;
  await assert.rejects(runAgent({ task, settings: { model: 'gemma4:12b', numCtx: 8192 }, extraTools: markdownTools(folder, saves), record: async () => {},
    hooks: { onCheckpoint: info => { checkpoint = structuredClone(info); } },
    infer: async () => {
      if (call++ === 0) return { tool_calls: [{ function: { name: 'md_save_copy', arguments: { name: 'report.md' } } }] };
      throw new Error('Nebula was closed before the run finished');   // after the save, before completion
    } }), /closed before the run finished/);
  return checkpoint;
}

async function resumedRun(folder, saves, checkpoint) {
  const events = [];
  let assessment = null, call = 0;
  const answer = await runAgent({ task, settings: { model: 'gemma4:12b', numCtx: 8192 }, extraTools: markdownTools(folder, saves), resumeCheckpoint: checkpoint,
    record: async event => events.push(event), hooks: { onFinish: info => { assessment = info.assessment; } },
    infer: async () => call++ === 0
      ? { tool_calls: [{ function: { name: 'md_save_copy', arguments: { name: 'report.md' } } }] }   // a model that saves again
      : { content: 'Saved a copy as report.md in Files.' } });
  return { answer, events, assessment };
}

test('a resumed run recognises its own verified export and does not save a second copy', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nebula-export-recovery-'));
  try {
    const saves = [];
    const checkpoint = await interruptedRun(folder, saves);
    assert.equal(saves.length, 1);
    const [receipt] = checkpoint.evidence.artifactReceipts;
    assert.deepEqual([receipt.name, receipt.args, receipt.path], ['md_save_copy', { name: 'report.md' }, join(folder, 'report.md')]);
    assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
    const { events, assessment } = await resumedRun(folder, saves, checkpoint);
    assert.equal(saves.length, 1, 'no second save');
    assert.deepEqual(readdirSync(folder), ['report.md']);
    assert.equal(events[0].result.reconciled, true);
    assert.equal(events[0].result.documentVerified, true);
    assert.equal(assessment.outcome, 'verified');
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a changed or missing export is not reconciled: the save runs again', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nebula-export-recovery-'));
  try {
    const saves = [];
    const checkpoint = await interruptedRun(folder, saves);
    writeFileSync(join(folder, 'report.md'), '# Report\n\nTotal: 41\n');          // edited outside Nebula
    const changed = await resumedRun(folder, saves, checkpoint);
    assert.equal(changed.events[0].result.reconciled, undefined);
    assert.equal(saves.length, 2);
    assert.deepEqual(readdirSync(folder).sort(), ['report (2).md', 'report.md']);
    assert.equal(readFileSync(join(folder, 'report.md'), 'utf8'), '# Report\n\nTotal: 41\n', 'the user\'s edit is kept');
    rmSync(join(folder, 'report.md')); rmSync(join(folder, 'report (2).md'));
    const missing = await resumedRun(folder, [], checkpoint);
    assert.equal(missing.events[0].result.reconciled, undefined, 'a missing file is saved again');
    assert.deepEqual(readdirSync(folder), ['report.md']);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('reconciliation needs the same arguments: a different copy name is a new save', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nebula-export-recovery-'));
  try {
    const saves = [];
    const checkpoint = await interruptedRun(folder, saves);
    let call = 0;
    const events = [];
    await runAgent({ task, settings: { model: 'gemma4:12b', numCtx: 8192 }, extraTools: markdownTools(folder, saves), resumeCheckpoint: checkpoint,
      record: async event => events.push(event),
      infer: async () => call++ === 0 ? { tool_calls: [{ function: { name: 'md_save_copy', arguments: { name: 'summary.md' } } }] } : { content: 'Saved summary.md.' } });
    assert.equal(events[0].result.reconciled, undefined);
    assert.deepEqual(readdirSync(folder).sort(), ['report.md', 'summary.md']);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a requested file saved by a verified export counts as made, before and after a restart, with a chat folder', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nebula-export-recovery-')), workspace = mkdtempSync(join(tmpdir(), 'nebula-export-workspace-'));
  try {
    const saves = [];
    let assessment = null, call = 0, checkpoint = null;
    await runAgent({ task, folder: workspace, settings: { model: 'gemma4:12b', numCtx: 8192 }, extraTools: markdownTools(folder, saves), record: async () => {},
      hooks: { onFinish: info => { assessment = info.assessment; }, onCheckpoint: info => { checkpoint = structuredClone(info); } },
      infer: async () => call++ === 0 ? { tool_calls: [{ function: { name: 'md_save_copy', arguments: { name: 'report.md' } } }] } : { content: 'Saved a copy as report.md in Files.' } });
    assert.deepEqual([assessment.outcome, assessment.reason ?? null], ['verified', null]);
    let resumed = null; call = 0;
    await runAgent({ task, folder: workspace, settings: { model: 'gemma4:12b', numCtx: 8192 }, extraTools: markdownTools(folder, saves), record: async () => {},
      resumeCheckpoint: checkpoint, hooks: { onFinish: info => { resumed = info.assessment; } },
      infer: async () => ({ content: 'Saved a copy as report.md in Files.' }) });
    assert.equal(resumed.outcome, 'verified', 'the restored receipt proves the file without saving again');
    writeFileSync(join(folder, 'report.md'), 'changed');
    let stale = null;
    await runAgent({ task, folder: workspace, settings: { model: 'gemma4:12b', numCtx: 8192 }, extraTools: markdownTools(folder, saves), record: async () => {},
      resumeCheckpoint: checkpoint, hooks: { onFinish: info => { stale = info.assessment; } }, infer: async () => ({ content: 'Saved a copy as report.md in Files.' }) });
    assert.notEqual(stale.outcome, 'verified', 'a changed file is not proof');
    assert.equal(saves.length, 1);
  } finally { rmSync(folder, { recursive: true, force: true }); rmSync(workspace, { recursive: true, force: true }); }
});

test('an edit made before a restart counts only when a verified save in the resumed run contains its text', async () => {
  const { RunEvidence } = await import('./run-evidence.mjs');
  const { createHash } = await import('node:crypto');
  const folder = mkdtempSync(join(tmpdir(), 'nebula-edit-recovery-'));
  const editTask = 'In Margin Markdown, replace "- Status: draft" with "- Status: verified" and save notes.md.';
  const saveTo = (file, text) => { writeFileSync(file, text); return { ok: true, documentVerified: true, receipt: { path: file, sha256: createHash('sha256').update(text).digest('hex') } }; };
  try {
    for (const [text, expected] of [['# Notes\n\n- Status: verified\n', 'verified'], ['# Notes\n\n- Status: draft\n', 'partial']]) {
      const evidence = new RunEvidence(editTask);
      await evidence.restore({ documentEdits: [['md', '- Status: verified']] });
      evidence.observe('md_save', {}, saveTo(join(folder, 'notes.md'), text));
      assert.equal((await evidence.assess('Saved notes.md with the status set to verified.', false)).outcome, expected, text);
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

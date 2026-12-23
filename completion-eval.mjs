// Isolated evaluator for RunEvidence heuristics against the synthetic labeled completion corpus.
// Computes per-split requirement accuracy, per-label precision/recall, end-to-end outcome accuracy,
// and exact disagreements without touching production guidance or personal transcripts.
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requirements as defaultRequirements, RunEvidence } from './run-evidence.mjs';
import { COMPLETION_CORPUS } from './completion-corpus.mjs';

const EVIDENCE_KINDS = ['file', 'code', 'test', 'build', 'web', 'image', 'document', 'office'];

function setEqual(a, b) {
  const sa = new Set(a), sb = new Set(b);
  return sa.size === sb.size && [...sa].every(item => sb.has(item));
}

async function simulateOutcome(entry) {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-corpus-eval-'));
  try {
    const sc = entry.scenario || {};
    for (const delPath of sc.deletes || []) {
      await writeFile(join(folder, delPath), 'to-delete\n', 'utf8');
    }
    for (const [fromPath] of sc.renames || []) {
      await writeFile(join(folder, fromPath), 'to-rename\n', 'utf8');
    }

    const evidence = new RunEvidence(entry.task, { folder, ...(entry.options || {}) });
    await evidence.prepare();

    for (const file of sc.writes || []) {
      const text = sc.writeContent ?? 'done\n';
      await writeFile(join(folder, file), text, 'utf8');
      evidence.written(file, text);
      evidence.observe('workspace_write', { path: file, content: text }, { ok: true, path: file });
    }
    for (const file of sc.deletes || []) {
      await unlink(join(folder, file)).catch(() => {});
      evidence.observe('workspace_delete', { path: file }, { ok: true, path: file });
    }
    for (const [fromPath, toPath] of sc.renames || []) {
      await unlink(join(folder, fromPath)).catch(() => {});
      await writeFile(join(folder, toPath), 'to-rename\n', 'utf8');
      evidence.observe('workspace_rename', { from: fromPath, to: toPath }, { ok: true, from: fromPath, to: toPath });
    }
    if (sc.deniedWrite) {
      evidence.observe('workspace_write', { path: sc.deniedWrite }, { ok: false, denied: true, error: 'The user declined this action.' });
    }
    if (sc.verifiedAfterMutation) {
      evidence.observe('shell_run', { command: 'npm test' }, { ok: true, exitCode: 0, stdout: 'pass' });
    }
    if (sc.buildOk) {
      evidence.observe('shell_run', { command: 'npm run build' }, { ok: true, exitCode: 0, stdout: 'Build complete' });
    }
    if (sc.documentVerified) {
      const lower = entry.task.toLowerCase();
      const fam = sc.editorFamily || (
        lower.includes('videoshoot') ? 'video' :
        lower.includes('margin word') ? 'word' :
        lower.includes('margin markdown') ? 'md' :
        lower.includes('margin pdf') ? 'pdf' :
        'word'
      );
      const [editTool, saveTool] =
        fam === 'video' ? ['video_command', 'video_export'] :
        fam === 'pdf' ? ['pdf_edit_text', 'pdf_save'] :
        fam === 'md' ? ['md_replace', 'md_save'] :
        fam === 'photo' ? ['photo_add_text', 'photo_export'] :
        ['word_command', 'word_save'];
      evidence.observe(editTool, {}, { ok: true, documentVerified: true });
      evidence.observe(saveTool, {}, { ok: true, documentVerified: true });
    }
    for (const url of sc.webUrls || []) {
      evidence.observe('browser_observe', { url }, { ok: true, url, title: 'Source' });
    }
    if (sc.officeDone) {
      evidence.observe('mcp_office_delegate_task', { task: entry.task }, { ok: true, result: JSON.stringify({ id: 'office-1', status: 'running' }) });
      evidence.observe('mcp_office_wait_for_task', { id: 'office-1' }, { ok: true, result: JSON.stringify({ id: 'office-1', status: 'done' }) });
    } else if (sc.officePending) {
      evidence.observe('mcp_office_delegate_task', { task: entry.task }, { ok: true, result: JSON.stringify({ id: 'office-1', status: 'running' }) });
    }
    if (sc.imageFailed) {
      evidence.observe('image_generate', { prompt: entry.task }, { ok: false, error: 'Image service offline.' });
    }

    const assessed = await evidence.assess(sc.answer || '', Boolean(sc.verifiedAfterMutation), []);
    return assessed;
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

export async function evaluateCompletionCorpus({
  corpus = COMPLETION_CORPUS,
  split = 'all',
  requirementsFn = defaultRequirements,
  runOutcomes = true
} = {}) {
  const items = split === 'all' ? corpus : corpus.filter(entry => entry.split === split);
  const reqDisagreements = [];
  const outcomeDisagreements = [];
  const perKind = Object.fromEntries(EVIDENCE_KINDS.map(kind => [kind, { tp: 0, fp: 0, fn: 0 }]));

  let reqExactMatches = 0;
  let outcomeMatches = 0;
  let outcomeTotal = 0;

  for (const entry of items) {
    const actualReqs = requirementsFn(entry.task, entry.options || {});
    const expectedReqs = entry.expectedRequirements || [];
    if (setEqual(actualReqs, expectedReqs)) {
      reqExactMatches++;
    } else {
      reqDisagreements.push({
        id: entry.id,
        split: entry.split,
        category: entry.category,
        task: entry.task,
        expected: expectedReqs,
        actual: actualReqs
      });
    }

    const expSet = new Set(expectedReqs);
    const actSet = new Set(actualReqs);
    for (const kind of EVIDENCE_KINDS) {
      if (expSet.has(kind) && actSet.has(kind)) perKind[kind].tp++;
      else if (!expSet.has(kind) && actSet.has(kind)) perKind[kind].fp++;
      else if (expSet.has(kind) && !actSet.has(kind)) perKind[kind].fn++;
    }

    if (runOutcomes && entry.scenario?.expectedOutcome) {
      outcomeTotal++;
      const assessed = await simulateOutcome(entry);
      if (assessed.outcome === entry.scenario.expectedOutcome) {
        outcomeMatches++;
      } else {
        outcomeDisagreements.push({
          id: entry.id,
          split: entry.split,
          category: entry.category,
          expectedOutcome: entry.scenario.expectedOutcome,
          actualOutcome: assessed.outcome,
          missing: assessed.missing,
          problems: assessed.problems
        });
      }
    }
  }

  const metricsByKind = {};
  for (const [kind, counts] of Object.entries(perKind)) {
    const precision = counts.tp + counts.fp ? counts.tp / (counts.tp + counts.fp) : null;
    const recall = counts.tp + counts.fn ? counts.tp / (counts.tp + counts.fn) : null;
    metricsByKind[kind] = { ...counts, precision, recall };
  }

  return {
    split,
    total: items.length,
    requirementsExact: {
      matches: reqExactMatches,
      total: items.length,
      accuracy: items.length ? reqExactMatches / items.length : 0,
      disagreements: reqDisagreements
    },
    outcomes: {
      matches: outcomeMatches,
      total: outcomeTotal,
      accuracy: outcomeTotal ? outcomeMatches / outcomeTotal : 0,
      disagreements: outcomeDisagreements
    },
    metricsByKind
  };
}

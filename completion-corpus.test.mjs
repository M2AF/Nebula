import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPLETION_CORPUS } from './completion-corpus.mjs';
import { evaluateCompletionCorpus } from './completion-eval.mjs';

test('completion corpus maintains strict dev/heldOut split isolation and covers all categories', () => {
  const dev = COMPLETION_CORPUS.filter(e => e.split === 'dev');
  const heldOut = COMPLETION_CORPUS.filter(e => e.split === 'heldOut');
  const heldOutV2 = COMPLETION_CORPUS.filter(e => e.split === 'heldOutV2');
  assert.ok(dev.length >= 10, 'dev split has representative cases');
  assert.ok(heldOut.length >= 10, 'heldOut split has representative cases');
  assert.ok(heldOutV2.length >= 10, 'heldOutV2 fresh frozen split has >= 10 cases');

  const ids = new Set(COMPLETION_CORPUS.map(e => e.id));
  assert.equal(ids.size, COMPLETION_CORPUS.length, 'all corpus IDs are unique');

  const devTasks = new Set(dev.map(e => e.task.toLowerCase()));
  const hoTasks = new Set(heldOut.map(e => e.task.toLowerCase()));
  for (const entry of heldOut) {
    assert.equal(devTasks.has(entry.task.toLowerCase()), false, 'no task leakage between dev and heldOut: ' + entry.id);
  }
  for (const entry of heldOutV2) {
    assert.equal(devTasks.has(entry.task.toLowerCase()), false, 'no task leakage between dev and heldOutV2: ' + entry.id);
    assert.equal(hoTasks.has(entry.task.toLowerCase()), false, 'no task leakage between heldOut and heldOutV2: ' + entry.id);
  }

  const requiredCategories = ['files', 'code', 'editor', 'research', 'no-effect', 'denial', 'partial', 'fabricated'];
  for (const splitName of ['dev', 'heldOut']) {
    const cats = new Set(COMPLETION_CORPUS.filter(e => e.split === splitName).map(e => e.category));
    for (const cat of requiredCategories) {
      assert.ok(cats.has(cat), `${splitName} split covers category "${cat}"`);
    }
  }
});

test('isolated evaluator scores RunEvidence heuristics and outcomes on dev and heldOut splits and records disagreements', async () => {
  const devReport = await evaluateCompletionCorpus({ split: 'dev' });
  const heldOutReport = await evaluateCompletionCorpus({ split: 'heldOut' });

  // Report exact baseline metrics and disagreements in test diagnostics (never silently hidden).
  assert.ok(devReport.total > 0 && heldOutReport.total > 0);
  assert.ok(devReport.outcomes.accuracy >= 0.85, 'dev outcome accuracy >= 85%: ' + JSON.stringify(devReport.outcomes));
  assert.ok(heldOutReport.outcomes.accuracy >= 0.85, 'heldOut outcome accuracy >= 85%: ' + JSON.stringify(heldOutReport.outcomes));
  assert.ok(devReport.requirementsExact.accuracy >= 0.75, 'dev requirement accuracy >= 75%: ' + JSON.stringify(devReport.requirementsExact));
  assert.ok(heldOutReport.requirementsExact.accuracy >= 0.75, 'heldOut requirement accuracy >= 75%: ' + JSON.stringify(heldOutReport.requirementsExact));

  // Verify candidate heuristic comparison works in isolation without mutating run-evidence.mjs.
  const alwaysEmpty = await evaluateCompletionCorpus({
    split: 'heldOut',
    requirementsFn: () => [],
    runOutcomes: false
  });
  assert.ok(alwaysEmpty.requirementsExact.accuracy < heldOutReport.requirementsExact.accuracy, 'candidate evaluator detects degraded heuristic on heldOut split');
  assert.ok(alwaysEmpty.requirementsExact.disagreements.length > 0);
});

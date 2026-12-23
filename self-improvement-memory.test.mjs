import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  emptySim, formatSim, loadSim, memoryBudget, mentionedTaskIds, newlyPassing, parseProposal, predictionOutcome, problemSummary, recordAttempt, resolveProblem, ruleDiff, saveSim
} from './self-improvement-memory.mjs';
import { evalDomain } from './eval.mjs';

const report = map => ({ results: Object.entries(map).map(([id, pass]) => ({ id, pass })) });

test('memory file: missing is empty, round-trips, and a corrupt file fails loudly instead of being replaced', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'sim-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'learned', 'sim.json');
  assert.deepEqual(await loadSim(file), emptySim());
  const sim = emptySim();
  const problem = resolveProblem(sim, { problem: 'Counts are guessed instead of computed', round: 1 });
  recordAttempt(sim, problem, { round: 1, accepted: true, what: '- Count with tools', predicted: ['a'], fixed: ['a'], passed: 3, baseline: 2, total: 4 });
  await saveSim(file, sim);
  assert.deepEqual(await loadSim(file), sim);
  await writeFile(file, '{not json');
  await assert.rejects(loadSim(file), /not valid JSON/);
  assert.equal(await readFile(file, 'utf8'), '{not json');
});

test('problems resolve by id, alias, or identical root cause, otherwise open a new entry', () => {
  const sim = emptySim();
  const first = resolveProblem(sim, { problem: 'Agent answers before reading the file.', round: 1 });
  assert.equal(first.id, 'P1');
  assert.equal(resolveProblem(sim, { problemId: 'P1', problem: 'something else', round: 2 }), first);
  assert.equal(resolveProblem(sim, { problem: 'agent answers before reading the file', round: 2 }), first);
  sim.aliases.P9 = 'P1';
  assert.equal(resolveProblem(sim, { problemId: 'P9', round: 3 }), first);
  const second = resolveProblem(sim, { problemId: 'P42', problem: 'Shell commands use bash syntax', round: 3 });
  assert.equal(second.id, 'P2');
  assert.equal(second.opened_round, 3);
  assert.equal(resolveProblem(sim, { problem: '', round: 4 }).name, 'Unspecified failure pattern');
  assert.equal(sim.next_id, 4);
});

test('outcomes split predictions into fixed and missed and list newly passing tasks', () => {
  const baseline = report({ a: true, b: false, c: false, d: false });
  const candidate = report({ a: false, b: true, c: false, d: true });
  assert.deepEqual(predictionOutcome(['b', 'c'], candidate), { fixed: ['b'], missed: ['c'] });
  assert.deepEqual(newlyPassing(candidate, baseline), ['b', 'd']);
});

const at = day => new Date(Date.UTC(2026, 0, day)).toISOString();

test('rule diffs capture the edit, ignoring bullet style, case and punctuation', () => {
  assert.deepEqual(ruleDiff('- Read files first.\n- Be careful\n- Count with tools', '* read files first\n- Count with tools\n- Verify totals before answering'),
    { added: ['Verify totals before answering'], removed: ['Be careful'] });
  assert.deepEqual(ruleDiff('', '- One'), { added: ['One'], removed: [] });
});

test('problem summaries are exact counts from the records', () => {
  const sim = emptySim();
  const problem = resolveProblem(sim, { problem: 'Counts guessed', round: 1 });
  recordAttempt(sim, problem, { round: 1, accepted: false, added: ['Be careful'], predicted: ['a', 'b'], fixed: [], missed: ['a', 'b'], passed: 3, baseline: 3, total: 9 });
  recordAttempt(sim, problem, { round: 2, accepted: true, added: ['Count with a tool'], predicted: ['a', 'b'], fixed: ['a'], missed: ['b'], passed: 5, baseline: 3, total: 9 });
  assert.equal(problemSummary(problem), '2 tries, 1 kept, predictions hit 1/4, never fixed: b; best kept change: +"Count with a tool"');
});

test('prompt view puts problems behind current failures first, shows diffs and only recent attempts', () => {
  const sim = emptySim();
  const other = resolveProblem(sim, { problem: 'Wrong shell syntax', round: 1 });
  recordAttempt(sim, other, { round: 1, at: at(1), added: ['Use PowerShell syntax'], predicted: ['shell-task'], missed: ['shell-task'], passed: 1, baseline: 1, total: 4 });
  const counts = resolveProblem(sim, { problem: 'Counts guessed', round: 2 });
  for (let round = 2; round <= 7; round++) {
    recordAttempt(sim, counts, { round, at: at(round), accepted: round === 7, added: ['rule ' + round], removed: round === 7 ? ['Be careful'] : [],
      predicted: ['count-task'], fixed: round === 7 ? ['count-task'] : [], missed: round === 7 ? [] : ['count-task'], passed: round === 7 ? 3 : 2, baseline: 2, total: 4,
      domain: { model: round === 2 ? 'gemma3:4b' : 'gemma4:12b', suite: 's1' } });
  }
  const text = formatSim(sim, { domain: { model: 'gemma4:12b', suite: 's1' }, focus: ['count-task'], maxChars: 100000 });
  assert.ok(text.indexOf('P2: Counts guessed [involves current failures]') < text.indexOf('P1: Wrong shell syntax'));
  assert.match(text, /summary: 6 tries, 1 kept, predictions hit 1\/6/);
  assert.match(text, /round 7 ACCEPTED.*\n    change: \+ rule 7 \| - Be careful/);
  assert.doesNotMatch(text, /round 4 rejected/);
  assert.match(text, /round 5 rejected/);
  const older = formatSim(sim, { domain: { model: 'gemma4:12b', suite: 's1' }, recent: 10, maxChars: 100000 });
  assert.match(older, /round 2 rejected, score 2 -> 2\/4 \[other context: model gemma3:4b/);
  assert.equal(formatSim(emptySim()), '');
});

test('over budget, the least informative attempts go first and problem lines always stay', () => {
  const sim = emptySim();
  const problem = resolveProblem(sim, { problem: 'Counts guessed', round: 1 });
  recordAttempt(sim, problem, { round: 1, at: at(1), accepted: true, added: ['kept rule ' + 'x'.repeat(200)], predicted: ['a'], fixed: ['a'], passed: 2, baseline: 1, total: 3 });
  recordAttempt(sim, problem, { round: 2, at: at(2), accepted: false, added: ['dull rule ' + 'y'.repeat(200)], passed: 2, baseline: 2, total: 3 });
  recordAttempt(sim, problem, { round: 3, at: at(3), accepted: false, added: ['missed rule ' + 'z'.repeat(200)], predicted: ['b'], missed: ['b'], passed: 2, baseline: 2, total: 3 });
  resolveProblem(sim, { problem: 'Wrong shell syntax', round: 4 });
  const full = formatSim(sim, { maxChars: 100000 });
  const capped = formatSim(sim, { maxChars: full.length - 50 });
  assert.ok(capped.length <= full.length - 50);
  assert.doesNotMatch(capped, /round 2 rejected/);
  assert.match(capped, /round 1 ACCEPTED/);
  assert.match(capped, /round 3 rejected/);
  assert.match(capped, /P2: Wrong shell syntax/);
  assert.match(capped, /1 less informative attempt\(s\) omitted/);
  assert.equal(memoryBudget(32768), 11468);
  assert.equal(memoryBudget(8192), 3000);
  assert.equal(memoryBudget(131072), 12000);
});

test('proposals parse fenced JSON, keep only known failing ids, and fall back to bullet rules', () => {
  const reply = 'Here you go:\n```json\n{"problem_id": "P2", "problem": "Counts guessed", "predicted": ["count-lines", "made-up", "count-lines"], "guidance": ["- Count with a tool.", "Verify totals."]}\n```';
  assert.deepEqual(parseProposal(reply, ['count-lines', 'other']), {
    problemId: 'P2', problem: 'Counts guessed', predicted: ['count-lines'], guidance: '- Count with a tool.\n- Verify totals.', structured: true
  });
  const loose = parseProposal('{"problem_id": null, "problem": "x", "guidance": "- One\\n- Two"}', []);
  assert.equal(loose.problemId, undefined);
  assert.equal(loose.guidance, '- One\n- Two');
  assert.deepEqual(parseProposal('- Read before editing\n* List the folder first\nnoise', ['a']),
    { problemId: undefined, problem: '', predicted: [], guidance: '- Read before editing\n- List the folder first', structured: false });
});

test('task ids in guidance count as leaks and the domain tag ignores task order', () => {
  assert.deepEqual(mentionedTaskIds('- Unlike Edit-Config, read first.', ['edit-config', 'create-and-run']), ['edit-config']);
  const domain = evalDomain(['b', 'a']);
  assert.deepEqual(domain, evalDomain(['a', 'b']));
  assert.match(domain.suite, /^[0-9a-f]{12}$/);
  assert.equal(typeof domain.model, 'string');
});

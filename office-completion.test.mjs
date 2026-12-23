// Completion of work delegated to Agent Office, and the success rule every entry point shares.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RunEvidence } from './run-evidence.mjs';
import { succeeded } from './run-outcome.mjs';

const task = 'Delegate a review of README.md to an agent in Agent Office and tell me what it found.';
const brief = (status, id = 't1') => ({ ok: true, result: JSON.stringify({ id, role: 'gemma', status, result: status === 'done' ? 'README is fine.' : null }) });

test('a delegated task counts only when Agent Office reports it done', async () => {
  const done = new RunEvidence(task);
  assert.deepEqual(done.required, ['office']);
  done.observe('mcp_office_delegate_task', { role: 'gemma' }, brief('running'));
  assert.equal((await done.assess('The office agent is still reviewing README.md.', false)).outcome !== 'verified', true);
  done.observe('mcp_office_wait_for_task', { id: 't1' }, brief('done'));
  assert.equal((await done.assess('The office agent reviewed README.md: it is fine.', false)).outcome, 'verified');

  const claimed = new RunEvidence(task);   // no office tool at all: a made-up completion
  const fabricated = await claimed.assess('I delegated the review to Agent Office and it finished: README.md is fine.', false);
  assert.notEqual(fabricated.outcome, 'verified');
  assert.ok(fabricated.missing.includes('office'), JSON.stringify(fabricated));

  for (const status of ['failed', 'cancelled', 'interrupted']) {
    const ended = new RunEvidence(task);
    ended.observe('mcp_office_delegate_task', {}, brief('running'));
    ended.observe('mcp_office_wait_for_task', { id: 't1' }, brief(status));
    assert.notEqual((await ended.assess('The office finished the review.', false)).outcome, 'verified', status);
  }
  const other = new RunEvidence(task);     // another task the run only read is not this run's delegation
  other.observe('mcp_office_delegate_task', {}, brief('running', 'mine'));
  other.observe('mcp_office_read_task', { id: 'someone-else' }, brief('done', 'someone-else'));
  assert.notEqual((await other.assess('The office finished the review.', false)).outcome, 'verified');
});

test('opening the office or unrelated requests do not require a delegated task', () => {
  for (const text of ['Open Agent Office', 'Show the office', 'What is an office chair?', 'Write hello.txt'])
    assert.equal(new RunEvidence(text).required.includes('office'), false, text);
  for (const text of ['Ask the office agent to review src/app.js', 'Have Claude in the office fix the login bug', 'Delegate the tests to Codex'])
    assert.equal(new RunEvidence(text).required.includes('office'), true, text);
});

test('one success rule: verified or answered with nothing missing', () => {
  for (const value of ['verified', 'answered', { outcome: 'verified', missing: [] }]) assert.equal(succeeded(value), true);
  for (const value of ['partial', 'blocked', 'failed', 'cancelled', 'interrupted', null, undefined, {}, { outcome: 'answered', missing: ['file'] }])
    assert.equal(succeeded(value), false, JSON.stringify(value));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWriteSubagent } from './subagent.mjs';

test('runWriteSubagent edits files, verifies, and returns structured JSON handoff receipt', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-writer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'math.mjs'), 'export const add = (a, b) => a - b;\n', 'utf8');

  const replies = [
    { tool_calls: [{ function: { name: 'workspace_edit', arguments: { path: 'math.mjs', old_text: 'a - b', new_text: 'a + b' } } }] },
    { content: 'Fixed add() to use + instead of -.' }
  ];
  const receipt = await runWriteSubagent({
    folder: dir,
    goal: 'Fix add() in math.mjs',
    targetFiles: ['math.mjs'],
    verifyCommand: 'node -e "import(\'./math.mjs\').then(m => { if (m.add(2,3) !== 5) process.exit(1); })"',
    infer: async () => replies.shift()
  });

  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.verifyPassed, true);
  assert.equal(receipt.filesChanged.length, 1);
  assert.equal(receipt.filesChanged[0].path, 'math.mjs');
  assert.match(await readFile(join(dir, 'math.mjs'), 'utf8'), /a \+ b/);
});

test('runWriteSubagent escalates immediately after 2 failed verification attempts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-writer-fail-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'bug.mjs'), 'export const x = 1;\n', 'utf8');

  let calls = 0;
  const replies = [
    { tool_calls: [{ function: { name: 'workspace_edit', arguments: { path: 'bug.mjs', old_text: '1', new_text: '2' } } }] },
    { content: 'First try' },
    { content: 'Second try without fixing' }
  ];
  const receipt = await runWriteSubagent({
    folder: dir,
    goal: 'Fix bug',
    verifyCommand: 'node -e "console.error(\'BROKEN_CHECK\'); process.exit(1)"',
    infer: async () => { calls++; return replies.shift() || { content: 'fallback' }; }
  });

  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.verifyPassed, false);
  assert.equal(calls, 3);
  assert.ok(receipt.failedAttempts.length >= 2);
  assert.ok(receipt.errorLines.some(line => line.includes('BROKEN_CHECK')));
});

test('runWriteSubagent rejects concurrent writer sub-runs on the same workspace', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-writer-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let releaseFirst;
  const first = runWriteSubagent({
    folder: dir,
    goal: 'First milestone',
    infer: () => new Promise(resolve => { releaseFirst = () => resolve({ content: 'done' }); })
  });
  await assert.rejects(
    runWriteSubagent({ folder: dir, goal: 'Second milestone', infer: async () => ({ content: 'nope' }) }),
    /already active/i
  );
  releaseFirst();
  const res = await first;
  assert.equal(res.status, 'passed');
});

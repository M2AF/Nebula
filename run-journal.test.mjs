import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunJournal } from './run-journal.mjs';

test('RunJournal atomically saves checkpoints, detects interrupted runs, and clears on finish', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = new RunJournal(dir);

  await journal.save({
    runId: 'run-1',
    chatId: 'chat-a',
    folder: 'C:/repo',
    worktreePath: 'C:/repo/.gemma-worktrees/wt-1',
    branch: 'gemma/wt-1',
    status: 'running',
    step: 4,
    todos: [{ text: 'Fix parser', status: 'in_progress' }],
    messages: [{ role: 'user', content: 'Fix parser' }]
  });
  await journal.save({
    runId: 'run-2',
    chatId: 'chat-b',
    status: 'completed',
    step: 2
  });

  const interrupted = await journal.listInterrupted();
  assert.equal(interrupted.length, 1);
  assert.equal(interrupted[0].runId, 'run-1');
  assert.equal(interrupted[0].branch, 'gemma/wt-1');

  await journal.markFinished('run-1', 'completed');
  assert.equal((await journal.listInterrupted()).length, 0);
  assert.equal((await journal.load('run-1')).status, 'completed');
});

test('RunJournal removes temporary files left by a save that was interrupted before its rename', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gemma-journal-tmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = new RunJournal(dir);
  await journal.save({ runId: 'run-1', task: 'task' });
  const stale = join(dir, 'run-1.json.0a1b2c3d.tmp'), fresh = join(dir, 'run-1.json.4e5f6a7b.tmp'), other = join(dir, 'notes.tmp');
  for (const file of [stale, fresh, other]) await writeFile(file, '{"runId":"run-1"');
  const old = new Date(Date.now() - 5 * 60_000);
  await utimes(stale, old, old);
  await utimes(other, old, old);
  assert.equal((await journal.list()).length, 1, 'temporary files are never read as runs');
  assert.deepEqual((await readdir(dir)).sort(), ['notes.tmp', 'run-1.json', 'run-1.json.4e5f6a7b.tmp'],
    'only a stale save temp is removed; one that may still be written, and unrelated files, stay');
});

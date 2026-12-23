import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tasks, proofTasks, tasksForSplit, forbiddenInGuidance } from './evals/tasks.mjs';
import { hardTasks } from './evals/hard-tasks.mjs';
import { memoryTasks } from './evals/memory-tasks.mjs';

const checked = [...proofTasks, ...hardTasks, ...memoryTasks];

async function inFolder(t, task) {
  const folder = await mkdtemp(join(tmpdir(), 'eval-task-test-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));
  await task.setup?.(folder);
  return folder;
}

for (const task of checked) {
  test('eval task ' + task.id + ': check fails untouched and passes the reference solution', async t => {
    assert.ok(task.solve || task.reference, 'task needs a reference solution');
    const untouched = await inFolder(t, task);
    const before = await task.check({ folder: untouched, answer: '', trace: [] });
    assert.equal(before.pass, false, 'untouched folder must fail: ' + before.detail);
    const solved = await inFolder(t, task);
    await task.solve?.(solved);
    const after = await task.check({ folder: solved, answer: task.reference?.answer ?? 'Done.', trace: task.reference?.trace ?? [] });
    assert.equal(after.pass, true, 'reference must pass: ' + after.detail);
  });
}

test('tasks have unique ids, a split each, and the held-out split is a real share', () => {
  assert.equal(new Set(tasks.map(task => task.id)).size, tasks.length);
  assert.ok(tasks.every(task => task.split === 'evolve' || task.split === 'heldout'));
  const heldout = tasksForSplit('heldout').length;
  assert.equal(heldout + tasksForSplit('evolve').length, tasks.length);
  assert.ok(heldout >= 8 && heldout <= tasks.length / 2);
  assert.ok(memoryTasks.some(task => task.split === 'heldout') && memoryTasks.some(task => task.split === 'evolve'));
  assert.throws(() => tasksForSplit('train'), /Unknown split/);
});

test('memory tasks declare roles and topics, and current learned guidance leaks no answers', async () => {
  for (const task of memoryTasks) {
    assert.ok(task.memories.every(memory => ['needed', 'noise'].includes(memory.role) && memory.topic && ['global', 'project'].includes(memory.scope)), task.id);
  }
  const guidance = (await readFile(new URL('./learned/guidance.md', import.meta.url), 'utf8')).toLowerCase();
  assert.deepEqual(forbiddenInGuidance.filter(token => guidance.includes(token.toLowerCase())), []);
});

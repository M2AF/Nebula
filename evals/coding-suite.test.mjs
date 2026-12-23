import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { multiFileCodingTasks } from './coding-suite.mjs';

test('multiFileCodingTasks all fail untouched and pass their reference solutions', async t => {
  for (const task of multiFileCodingTasks) {
    const dir = await mkdtemp(join(tmpdir(), 'nebula-mf-' + task.id + '-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await task.setup(dir);
    const before = await task.check({ folder: dir, answer: '', trace: [] });
    assert.equal(before.pass, false, task.id + ' should fail before solution');
    await task.referenceSolution(dir);
    const after = await task.check({ folder: dir, answer: '', trace: [] });
    assert.equal(after.pass, true, task.id + ' should pass after solution: ' + after.detail);
  }
});

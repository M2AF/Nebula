import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskQueue, targetsChatWorkspace } from './task-queue.mjs';
import { ResourceScheduler } from './resource-scheduler.mjs';

test('unbound jobs follow only the workspace created by their own desktop queue', () => {
  const job = { chatId: 'a', folder: '', source: 'desktop' };
  assert.equal(targetsChatWorkspace(job, { id: 'a', folder: '' }), true);
  assert.equal(targetsChatWorkspace(job, { id: 'a', folder: 'auto', queueWorkspaceFolder: 'auto' }), true);
  assert.equal(targetsChatWorkspace(job, { id: 'a', folder: 'manual', queueWorkspaceFolder: 'auto' }), false);
  assert.equal(targetsChatWorkspace(job, { id: 'a', folder: 'auto' }), false);
  assert.equal(targetsChatWorkspace(job, { id: 'b', folder: 'auto', queueWorkspaceFolder: 'auto' }), false);
  assert.equal(targetsChatWorkspace({ ...job, source: 'phone' }, { id: 'a', folder: '' }), false);
  assert.equal(targetsChatWorkspace({ ...job, folder: 'original' }, { id: 'a', folder: 'auto', queueWorkspaceFolder: 'auto' }), false);
});

test('TaskQueue persists tasks, runs them serially through ResourceScheduler, and survives reload', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scheduler = new ResourceScheduler({ gpuSlots: 1 });
  const queue = new TaskQueue(dir, { scheduler });

  const t1 = await queue.enqueue({ task: 'First task', folder: 'C:/repo', bestOfN: 2 });
  const t2 = await queue.enqueue({ task: 'Second task', folder: 'C:/repo' });
  assert.equal(t1.bestOfN, 2);

  const ran = [];
  await queue.drain(async item => {
    assert.equal(scheduler.isBusy('gpu'), true);
    ran.push(item.task);
    return { ok: true };
  });
  assert.deepEqual(ran, ['First task', 'Second task']);
  assert.equal(scheduler.isBusy('gpu'), false);

  const reloaded = new TaskQueue(dir);
  await reloaded.load();
  assert.equal(reloaded.get(t1.id).status, 'completed');
  assert.equal(reloaded.get(t2.id).status, 'completed');
});

test('TaskQueue enforces phone/remote security boundaries (trusted folder, worktree required, no auto-apply)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-queue-sec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const queue = new TaskQueue(dir);

  await assert.rejects(
    queue.enqueue({ task: 'Remote untrusted', folder: 'C:/untrusted', source: 'phone', trustedFolder: false, useWorktree: true }),
    /trusted folders/i
  );
  await assert.rejects(
    queue.enqueue({ task: 'Remote no worktree', folder: 'C:/repo', source: 'phone', trustedFolder: true, useWorktree: false }),
    /isolated git worktree/i
  );
  await assert.rejects(
    queue.enqueue({ task: 'Remote auto apply', folder: 'C:/repo', source: 'phone', trustedFolder: true, useWorktree: true, autoApply: true }),
    /cannot auto-apply/i
  );

  const safe = await queue.enqueue({ task: 'Safe remote', folder: 'C:/repo', source: 'phone', trustedFolder: true, useWorktree: true, autoApply: false });
  assert.equal(safe.autoApply, false);
  assert.equal(safe.useWorktree, true);
});

test('a timed-out queued task releases the GPU and stays timed out after restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-queue-timeout-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = new ResourceScheduler({ gpuSlots: 1 });
  const queue = new TaskQueue(dir, { scheduler });
  const first = await queue.enqueue({ task: 'Slow check', maxMinutes: 1 });
  const second = await queue.enqueue({ task: 'Next check' });
  const started = Promise.withResolvers();
  const drain = queue.drain(async (item, { signal }) => {
    assert.equal(item.id, first.id);
    assert.equal(scheduler.isBusy('gpu'), true);
    const aborted = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    started.resolve();
    await aborted;
    queue.pause();
    signal.throwIfAborted();
  });
  await started.promise;
  t.mock.timers.tick(60_000);
  await drain;
  assert.equal(scheduler.isBusy('gpu'), false);
  const restarted = new TaskQueue(dir);
  await restarted.load();
  assert.equal(restarted.get(first.id).status, 'timed_out');
  assert.equal(restarted.get(second.id).status, 'queued');
});

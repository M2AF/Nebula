import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentSession, reconcileJournal } from './agent-session.mjs';
import { RunJournal } from './run-journal.mjs';
import { MetricsStore } from './run-metrics.mjs';
import { runAgent } from './agent.mjs';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-session-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, journal: new RunJournal(join(dir, 'journal')), store: new MetricsStore(join(dir, 'metrics')) };
}

const start = ({ journal, store }, extra = {}) => createAgentSession({ settings: { model: 'gemma4:12b', inferenceBackend: 'ollama' },
  task: 'Create notes.txt', chatId: 'chat', folder: '', options: {}, journal, store, log: () => {}, ...extra });

test('a finished run writes exactly one row, removes its journal entry and keeps status apart from outcome', async t => {
  const ctx = await setup(t);
  const session = start(ctx);
  await session.save({ step: 1 });
  const [first, second] = await Promise.all([session.finish('ok', { outcome: 'partial', reason: 'missing-file' }), session.finish('failed')]);
  assert.equal(first, second);
  assert.equal(first.status, 'ok');
  assert.equal(first.outcome, 'partial');
  assert.equal(first.reason, 'missing-file');
  assert.equal((await ctx.store.recent()).length, 1);
  assert.deepEqual(await ctx.journal.list(), []);

  const failed = await start(ctx).finish('failed', { reason: 'response-verification' });
  assert.deepEqual([failed.status, failed.outcome, failed.reason], ['failed', 'failed', 'response-verification']);
  const cancelled = await start(ctx).finish('cancelled');
  assert.deepEqual([cancelled.status, cancelled.outcome, cancelled.reason], ['cancelled', 'cancelled', null]);
});

test('a failed metrics write is reported, not lost: the row waits in the journal and the next start writes it once', async t => {
  const ctx = await setup(t);
  // A file where the metrics folder should be makes every append fail.
  await writeFile(join(ctx.dir, 'metrics'), 'not a folder');
  const errors = [];
  const session = start(ctx, { log: (...args) => errors.push(args.join(' ')) });
  await session.save({ step: 2 });
  const row = await session.finish('ok', { outcome: 'verified' });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /not saved/);
  const [waiting] = await ctx.journal.list();
  assert.equal(waiting.status, 'finished');
  assert.equal(waiting.terminal.runId, row.runId);
  assert.deepEqual(await ctx.journal.listInterrupted(), [], 'a finished run is never offered for resume');

  await rm(join(ctx.dir, 'metrics'));
  assert.deepEqual(await reconcileJournal({ ...ctx, log: () => {} }), []);
  assert.deepEqual((await ctx.store.recent()).map(r => [r.runId, r.status, r.outcome]), [[row.runId, 'ok', 'verified']]);
  assert.deepEqual(await ctx.journal.list(), []);
  await reconcileJournal({ ...ctx, log: () => {} });
  assert.equal((await ctx.store.recent()).length, 1);
});

test('a later metrics write still works after one fails', async t => {
  const ctx = await setup(t);
  await writeFile(join(ctx.dir, 'metrics'), 'not a folder');
  await assert.rejects(ctx.store.append({ runId: 'a' }));
  await rm(join(ctx.dir, 'metrics'));
  await ctx.store.append({ runId: 'b' });
  assert.deepEqual((await ctx.store.recent()).map(r => r.runId), ['b']);
});

test('a run the app never finished gets one interrupted row, stays resumable, and is not counted again on the next start', async t => {
  const ctx = await setup(t);
  const session = start(ctx);
  session.metrics.recordTool(true, 'workspace_write');
  await session.save({ step: 3, pendingTools: ['shell_run'] });
  // The app stops here: no finish().
  const [row] = await reconcileJournal({ ...ctx, log: () => {} });
  assert.equal(row.runId, session.metrics.runId);
  const [recorded] = await ctx.store.recent();
  assert.deepEqual([recorded.runId, recorded.status, recorded.outcome, recorded.reason, recorded.toolCalls], [row.runId, 'interrupted', 'interrupted', 'tool', 1]);
  assert.equal((await reconcileJournal({ ...ctx, log: () => {} })).length, 1, 'still offered for resume');
  assert.equal((await ctx.store.recent()).length, 1, 'but not counted twice');
});

test('an entry left behind by a run that did record its row is removed at start, with no extra row', async t => {
  const ctx = await setup(t);
  const session = start(ctx);
  await session.save({ step: 1 });
  const row = await session.finish('ok', { outcome: 'answered' });
  // The journal removal was lost (for example a late checkpoint write recreated the file).
  await ctx.journal.save({ runId: row.runId, status: 'running', task: 'Create notes.txt' });
  assert.deepEqual(await reconcileJournal({ ...ctx, log: () => {} }), []);
  assert.deepEqual(await ctx.journal.list(), []);
  assert.equal((await ctx.store.recent()).length, 1);
});

test('an awaiting-approval checkpoint without metrics is recorded as interrupted during approval', async t => {
  const ctx = await setup(t);
  await ctx.journal.save({ runId: 'seeded', status: 'awaiting_approval', pendingApproval: { name: 'workspace_write' }, task: 't' });
  await reconcileJournal({ ...ctx, log: () => {} });
  const [recorded] = await ctx.store.recent();
  assert.deepEqual([recorded.runId, recorded.status, recorded.reason, recorded.toolCalls, recorded.schema], ['seeded', 'interrupted', 'approval', 0, 2]);
});

test('agent errors that are not crashes carry a reason for telemetry', async () => {
  const rejected = runAgent({ task: 'Answer in JSON', responseContract: { type: 'json', shape: 'object' }, record: () => {},
    infer: async () => ({ content: 'not json' }) });
  await assert.rejects(rejected, error => error.reason === 'response-verification');
  let turns = 0;
  await assert.rejects(runAgent({ task: 'Say hi', record: () => {}, infer: async () => { turns++; return { content: '' }; } }),
    error => error.reason === 'empty-answer');
  assert.equal(turns, 2);
});

test('regression planning ignores runs the app never finished and maps rejected responses to the format case', async () => {
  const { regressionPlan } = await import('./regression-library.mjs');
  assert.deepEqual(regressionPlan([{ schema: 2, status: 'interrupted', outcome: 'interrupted', reason: 'tool', toolErrors: 2 }]), []);
  assert.deepEqual(regressionPlan([{ schema: 2, status: 'failed', outcome: 'failed', reason: 'response-verification' }]), [{ id: 'structured-output', count: 1 }]);
});

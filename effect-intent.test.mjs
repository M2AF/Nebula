import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkpointFileEffect, effectArgsHash, inspectConnectorEffect, inspectEffectIntent, withEffectCheckpoint } from './effect-intent.mjs';
import { runAgent } from './agent.mjs';
import { RunJournal } from './run-journal.mjs';
import { reconcileJournal } from './agent-session.mjs';
import { PdfDocuments } from './pdf-documents.mjs';
import { PdfEngine } from './pdf-engine.mjs';
import { WordHost } from './word-host.mjs';

const settings = { model: 'gemma4:12b', numCtx: 8192 };
const call = (name, args) => ({ function: { name, arguments: args } });

test('workspace dispatch commits an intent before bytes land and reconciles exact data on resume', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-intent-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'report.txt'), args = { path: 'report.txt', content: 'complete report' };
  const journal = new RunJournal(join(folder, 'journal'));
  let intent, assessment, turn = 0;
  const options = { task: 'Write a report in report.txt.', folder, writable: true, settings, record: async () => {},
    infer: async () => turn++ === 0 ? { tool_calls: [call('workspace_write', args)] } : { content: 'Wrote report.txt.' } };
  await runAgent({ ...options, approve: async () => true, hooks: { onEffectIntent: async value => {
    intent = await journal.save({ runId: 'fixture', intent: value }).then(row => row.intent);
    if (value.targets.length) await assert.rejects(readFile(path), { code: 'ENOENT' });
  } } });
  assert.equal(intent.argsHash, effectArgsHash({ content: 'complete report', path: 'report.txt' }));
  assert.deepEqual(intent.targets[0].before, { exists: false, size: null, mtime: null, sha256: null });
  assert.equal((await inspectEffectIntent(intent)).status, 'reconciled');
  turn = 0;
  await runAgent({ ...options, resumeCheckpoint: { intent }, approve: async () => { throw Error('must skip approval and write'); },
    hooks: { onFinish: value => { assessment = value.assessment; } } });
  assert.equal(assessment.outcome, 'verified');
  await writeFile(path, 'comp');
  const conflict = await inspectEffectIntent(intent);
  assert.equal(conflict.status, 'blocked');
  assert.match(conflict.observations[0].detail, /4 bytes \(expected 15\)/);

  await rm(path);
  assert.equal((await inspectEffectIntent(intent)).status, 'unchanged');
  turn = 0;
  let requested = false;
  await runAgent({ ...options, resumeCheckpoint: { intent },
    approve: async request => { requested = request.alwaysAsk; return false; } });
  assert.equal(requested, true);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});

test('a changed mtime with the original bytes is ambiguous for a different expected post-state', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-intent-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'notes.txt');
  await writeFile(path, 'original');
  let target;
  await withEffectCheckpoint(async value => { target = value; }, () => checkpointFileEffect(path, 'expected'));
  assert.equal((await inspectEffectIntent({ targets: [target] })).status, 'unchanged');
  await utimes(path, new Date(1000), new Date(1000));
  assert.equal((await inspectEffectIntent({ targets: [target] })).status, 'blocked');
});

test('a resumed read batch reuses an out-of-order finished result and keeps tool transcript order', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-read-batch-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'first.txt'), 'fresh first');
  await writeFile(join(folder, 'second.txt'), 'this value must not be reread');
  const calls = [call('workspace_read', { path: 'first.txt', line: 1 }), call('workspace_read', { path: 'second.txt', line: 1 })];
  let batch, messages;
  await runAgent({ task: 'Read the two files.', folder, settings, record: async () => {},
    resumeCheckpoint: { readBatch: { calls, results: { 1: { name: 'workspace_read', args: { path: 'second.txt' },
      result: { ok: true, path: 'second.txt', content: 'saved second result' } } }, applied: 0 } },
    infer: async input => { messages = input.filter(message => message.role === 'tool'); return { content: 'Finished reading.' }; },
    hooks: { onReadBatch: value => { batch = structuredClone(value); } } });
  assert.deepEqual(Object.keys(batch.results), ['0', '1']);
  assert.match(messages[0].content, /fresh first/);
  assert.match(messages[1].content, /saved second result/);
});

test('a read that finishes before the first read reaches disk before the batch completes', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-read-crash-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const journal = new RunJournal(folder), order = [];
  const calls = [call('read_first', {}), call('read_second', {})];
  const tool = (name, run) => ({ risk: 'read', definition: { type: 'function', function: {
    name, description: 'Read the fixture.', parameters: { type: 'object', properties: {} }
  } }, run });
  const options = { task: 'Read the fixture.', settings: { ...settings, numCtx: 32768 }, record: async event => order.push(event.result.value) };
  await assert.rejects(runAgent({ ...options,
    extraTools: [tool('read_first', () => new Promise(() => {})), tool('read_second', async () => ({ data: { value: 'saved second' } }))],
    infer: async () => ({ tool_calls: calls }), hooks: { onReadBatch: async batch => {
      await journal.save({ runId: 'crashed', readBatch: batch });
      if (batch.results[1]) throw Error('fixture exit after the second read');
    } }
  }), /fixture exit after the second read/);
  const row = await journal.load('crashed');
  assert.deepEqual(Object.keys(row.readBatch.results), ['1']);
  await runAgent({ ...options, resumeCheckpoint: row,
    extraTools: [tool('read_first', async () => ({ data: { value: 'new first' } })), tool('read_second', async () => {
      assert.fail('the finished read must be reused');
    })], infer: async () => ({ content: 'Finished reading.' }) });
  assert.deepEqual(order, ['new first', 'saved second']);
});

test('retention prunes old overflow while preserving unreconciled intents and queued jobs', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-retention-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const journal = new RunJournal(folder);
  await Promise.all(Array.from({ length: 103 }, (_, i) => journal.save({ runId: 'row-' + i })));
  await journal.save({ runId: 'intent', intent: { tool: 'workspace_write', targets: [] } });
  await journal.save({ runId: 'queued', queueId: 'queued' });
  const store = { statuses: async () => new Map(), append: async () => {} };
  assert.equal((await reconcileJournal({ journal, store })).length, 105);
  const retained = await reconcileJournal({ journal, store, now: Date.now() + 31 * 24 * 60 * 60 * 1000 });
  assert.equal(retained.length, 100);
  assert.ok(retained.some(row => row.runId === 'intent'));
  assert.ok(retained.some(row => row.runId === 'queued'));
});

test('Word and the optional PDF host checkpoint the exact export bytes before creation', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-app-intent-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const word = new WordHost({ folder: () => folder, data: folder });
  const pdf = new PdfDocuments({ folder: () => folder, recovery: join(folder, 'pdf-recovery'), checkpointFileEffect });
  const engine = new PdfEngine();
  try {
    const bytes = engine.bytes();
    for (const write of [
      () => word.saveCopy({ name: 'word', format: 'txt', bytes: Buffer.from('exported text'), folder }),
      () => pdf.saveOutput(bytes, 'exported.pdf')
    ]) {
      let target;
      await withEffectCheckpoint(async value => {
        target = value;
        await assert.rejects(readFile(target.path), { code: 'ENOENT' });
      }, write);
      assert.equal((await inspectEffectIntent({ targets: [target] })).status, 'reconciled');
    }
  } finally { engine.close(); await pdf.close(); }
});

test('connector read-back is required for an uncertain mutating operation without an explicit safe retry', async () => {
  const tool = { definition: { function: { name: 'mcp_office_cancel_task' } }, risk: 'external',
    connector: { identity: 'office', destructive: true, idempotent: false }, recoverEffect: async ({ id }) => id === 'stopped' };
  const intent = { tool: tool.definition.function.name, connector: tool.connector, readBack: { id: 'running' } };
  assert.equal((await inspectConnectorEffect(intent, [tool])).status, 'blocked');
  assert.equal((await inspectConnectorEffect({ ...intent, readBack: { id: 'stopped' } }, [tool])).status, 'connector-reconciled');
  assert.equal((await inspectConnectorEffect(intent, [])).status, 'blocked');
});

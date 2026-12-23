import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregateMetrics, createRunMetrics, formatMetricsSummary, MetricsStore } from './run-metrics.mjs';

test('createRunMetrics tracks turns, tokens, tok/s, prefill, reloads, and verify status', () => {
  const m = createRunMetrics({ model: 'gemma4:12b', profile: 'smart', worktreeUsed: true, task: 'Fix bug' });
  m.recordTurn({ promptTokens: 1200, outputTokens: 100, promptSeconds: 0.8, outputSeconds: 2.5 });
  m.recordTurn({ promptTokens: 1500, outputTokens: 100, promptSeconds: 0.4, outputSeconds: 2.5 });
  m.recordTool(true);
  m.recordTool(false);
  m.recordReload(1);
  m.recordVerify(true);

  const summary = m.finish();
  assert.equal(summary.turns, 2);
  assert.equal(summary.toolCalls, 2);
  assert.equal(summary.toolErrors, 1);
  assert.equal(summary.promptTokens, 2700);
  assert.equal(summary.peakPromptTokens, 1500);
  assert.equal(summary.completionTokens, 200);
  assert.equal(summary.promptEvalDurationMs, 1200);
  assert.equal(summary.tokPerSec, 40);
  assert.equal(summary.modelReloads, 1);
  assert.equal(summary.verifyPassed, true);

  const formatted = formatMetricsSummary(summary);
  assert.match(formatted, /2 turns/);
  assert.match(formatted, /40 tok\/s/);
  assert.match(formatted, /1\.2s prefill/);
  assert.match(formatted, /1 reload/);
  assert.match(formatted, /verified/);
});

test('MetricsStore persists JSONL and aggregateMetrics summarizes by model/profile', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-metrics-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new MetricsStore(dir);
  const a = createRunMetrics({ model: 'gemma4:12b', profile: 'smart' });
  a.recordTurn({ promptTokens: 1000, outputTokens: 100, promptSeconds: 1.0, outputSeconds: 2.0 });
  a.recordVerify(true);
  await store.append(a.finish());

  const b = createRunMetrics({ model: 'gemma4:12b', profile: 'smart' });
  b.recordTurn({ promptTokens: 2000, outputTokens: 100, promptSeconds: 2.0, outputSeconds: 4.0 });
  b.recordVerify(false);
  await store.append(b.finish());

  const recent = await store.recent(10);
  assert.equal(recent.length, 2);
  const agg = aggregateMetrics(recent);
  assert.equal(agg.length, 1);
  assert.equal(agg[0].runs, 2);
  assert.equal(agg[0].avgTokPerSec, 37.5);
  assert.equal(agg[0].avgPrefillMs, 1500);
  assert.equal(agg[0].verifyPassRate, 50);
});

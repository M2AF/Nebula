import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryText, sameModel, expiresText, speedText, durationText, modelPerformance, modelRoles } from './dashboard-ui.mjs';

test('dashboard formats memory, speed, time and expiry for the tiles and lists', () => {
  assert.equal(memoryText(8 * 2 ** 30), '8.0 GB');
  assert.equal(memoryText(NaN), '—');
  assert.equal(speedText(41.25), '41.3 tok/s');
  assert.equal(speedText(123.4), '123 tok/s');
  assert.equal(durationText(900), '900 ms');
  assert.equal(durationText(9500), '9.5 s');
  assert.equal(durationText(125000), '2 min');
  const now = Date.parse('2026-12-18T12:00:00Z');
  assert.equal(expiresText('2026-12-18T12:04:00Z', now), 'Unloads in 4 min');
  assert.equal(expiresText('2318-01-01T00:00:00Z', now), 'Stays loaded');
  assert.equal(expiresText('', now), '');
});

test('model names match across the ollama/ prefix and :latest', () => {
  assert.equal(sameModel('ollama/gemma4:12b', 'GEMMA4:12b'), true);
  assert.equal(sameModel('qwen3:latest', 'qwen3'), true);
  assert.equal(sameModel('', ''), false);
  assert.equal(sameModel('gemma4:12b', 'gemma4:e4b'), false);
});

test('performance groups runs per model, most recent model first', () => {
  const rows = modelPerformance([
    { schema: 2, model: 'gemma4:12b', at: '2026-12-18T10:00:00Z', tokPerSec: 40, promptEvalDurationMs: 2000, turns: 2, wallTimeMs: 9000, outcome: 'verified' },
    { schema: 2, model: 'gemma4:12b', at: '2026-12-18T10:10:00Z', tokPerSec: 44, promptEvalDurationMs: 1000, turns: 1, wallTimeMs: 12000, outcome: 'partial' },
    { schema: 2, model: 'gemma4:12b', at: '2026-12-18T10:20:00Z', tokPerSec: 42, wallTimeMs: 60000, outcome: 'interrupted' },
    { schema: 1, model: 'old-record', at: '2026-12-18T11:00:00Z', tokPerSec: 10 },
    { schema: 2, model: 'gemma4:e4b', at: '2026-12-18T10:30:00Z', tokPerSec: 96.4, outcome: 'answered' }
  ]);
  assert.deepEqual(rows.map(row => row.model), ['gemma4:e4b', 'gemma4:12b']);
  const smart = rows[1];
  assert.equal(smart.runs, 3);
  assert.equal(smart.tokPerSec, 42);
  assert.equal(smart.prefillMs, 1000);
  assert.equal(smart.medianMs, 9000, 'interrupted runs do not count toward run time');
  assert.equal(smart.speeds.length, 3);
});

test('roles follow the active backend settings', () => {
  const settings = { model: 'gemma4:12b', fastModel: 'gemma4:e4b', cpuModel: 'qwen3.5:9b', assistantModel: 'gemma4:e4b' };
  assert.deepEqual(modelRoles('gemma4:e4b', settings), ['Fast', 'Assistant']);
  assert.deepEqual(modelRoles('nomic-embed-text', settings), ['Search']);
  assert.deepEqual(modelRoles('gemma4:12b', { ...settings, inferenceBackend: 'unsloth', unslothModel: 'other' }), []);
});

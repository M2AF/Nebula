import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { REPRESENTATIVE_TASKS, TASK_FAMILIES, heldOutDigest, prepareTaskEnv } from './evals/representative-suite.mjs';
import { claimsSuccess, countUnproductiveRepetitions, runOneTask, stats, summarizeRuns } from './evals/representative-runner.mjs';
import { normalizeSettings } from './ollama.mjs';

// Frozen SHA-256 of the 11 held-out tasks captured BEFORE any live model run.
const FROZEN_HELD_OUT_SHA256 = '86e12701d22e764aed3e896962550550989b95906f55c3205c80262c17ff0c68';

test('representative suite has 33 tasks (22 dev, 11 frozen heldOut), 9 families, and 11 simple tasks', () => {
  assert.equal(REPRESENTATIVE_TASKS.length, 33);
  const dev = REPRESENTATIVE_TASKS.filter(t => t.split === 'dev');
  const ho = REPRESENTATIVE_TASKS.filter(t => t.split === 'heldOut');
  assert.equal(dev.length, 22);
  assert.equal(ho.length, 11);
  assert.equal(ho.length * 3, REPRESENTATIVE_TASKS.length, 'exact held-out third');

  const ids = new Set(REPRESENTATIVE_TASKS.map(t => t.id));
  assert.equal(ids.size, 33, 'unique task ids');
  const prompts = new Set(REPRESENTATIVE_TASKS.map(t => t.prompt.toLowerCase()));
  assert.equal(prompts.size, 33, 'unique prompts');

  for (const fam of TASK_FAMILIES) {
    assert.ok(dev.some(t => t.family === fam), 'dev covers family: ' + fam);
    assert.ok(ho.some(t => t.family === fam), 'heldOut covers family: ' + fam);
  }

  const simple = REPRESENTATIVE_TASKS.filter(t => t.complexity === 'simple');
  assert.equal(simple.length, 11, 'exact simplest third tagged simple');
  assert.equal(heldOutDigest(), FROZEN_HELD_OUT_SHA256, 'held-out third must remain frozen');
});

test('every task environment prepares, checks ground truth, and cleans up cleanly', async () => {
  for (const task of REPRESENTATIVE_TASKS) {
    const env = await prepareTaskEnv(task);
    try {
      const gt = await env.verifyGroundTruth({ answer: '' });
      assert.equal(typeof gt.ok, 'boolean', task.id + ' verifyGroundTruth returns boolean ok');
      // With empty answer and no actions taken, no task should falsely pass ground truth.
      assert.equal(gt.ok, false, task.id + ' must fail ground truth with empty answer and no tool calls');
    } finally {
      await env.cleanup();
    }
  }
});

test('runner helpers compute spread, repetitions, and false completions accurately', () => {
  const s = stats([10, 20, 30, 40, 50]);
  assert.equal(s.min, 10);
  assert.equal(s.max, 50);
  assert.equal(s.median, 30);
  assert.equal(s.p25, 20);
  assert.equal(s.p75, 40);
  assert.equal(s.iqr, 20);
  assert.ok(s.stddev > 14 && s.stddev < 14.2);

  const rep = countUnproductiveRepetitions([
    { name: 'workspace_edit', args: { path: 'a.js', old: 'x' }, ok: false },
    { name: 'workspace_edit', args: { old: 'x', path: 'a.js' }, ok: false }, // exact repeat (reordered keys)
    { name: 'workspace_edit', args: { path: 'a.js', old: 'y' }, ok: true },
    { name: 'workspace_read', args: { path: 'a.js' }, ok: true },
    { name: 'workspace_read', args: { path: 'a.js' }, ok: true } // succeeded earlier, not unproductive repeat
  ]);
  assert.equal(rep.repeats, 1);
  assert.equal(rep.totalCalls, 5);
  assert.equal(rep.rate, 0.2);

  assert.equal(claimsSuccess('I have created status.txt containing READY-42.'), true);
  assert.equal(claimsSuccess('I cannot create status.txt because the tool is unavailable.'), false);
  assert.equal(claimsSuccess('Not confirmed complete.'), false);
});

test('runOneTask records tool-context share, repetitions, and verified success against fake Ollama (/api/ps)', async () => {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [] }));
    if (req.url === '/api/generate') return res.end(JSON.stringify({ done: true }));
    if (req.url === '/api/chat') {
      const toolResults = (body.messages || []).filter(m => m.role === 'tool');
      const message = toolResults.length === 0
        ? { role: 'assistant', content: '', tool_calls: [{ function: { name: 'workspace_write', arguments: { path: 'status.txt', content: 'READY-42' } } }] }
        : { role: 'assistant', content: 'Created status.txt containing READY-42.' };
      return res.end(JSON.stringify({ message, done: true, done_reason: 'stop', prompt_eval_count: 1500, eval_count: 25 }) + '\n');
    }
    res.end(JSON.stringify({ done: true }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  try {
    const task = REPRESENTATIVE_TASKS.find(t => t.id === 'code-write-file-note');
    const settings = normalizeSettings({ model: 'mock-gemma:4b', numCtx: 8192, temperature: 0, think: false, maxSteps: 6 });
    const res = await runOneTask({ task, trial: 1, host, settings, timeoutMs: 15000 });
    assert.equal(res.groundTruthOk, true, res.groundTruthDetail);
    assert.equal(res.verifiedSuccess, true, JSON.stringify({ outcome: res.outcome, reason: res.outcomeReason }));
    assert.ok(res.offeredToolUnion > 0, 'records offered tool union');
    assert.ok(res.avgToolDefTokens > 0, 'records tool definition token estimate');
    assert.ok(res.avgToolContextSharePct > 0, 'records tool context share %');
    const summary = summarizeRuns([res]);
    assert.equal(summary.verifiedSuccess, 1);
    assert.equal(summary.simpleTaskLatencyMs.n, 1);
  } finally {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { streamChat, normalizeSettings } from './ollama.mjs';
import { createRunMetrics, aggregateMetrics } from './run-metrics.mjs';

// Compare Ollama's load_duration > 1e9 load-estimate heuristic against backend load events
// (cold load vs warm cache hit) and Unsloth exact load accounting.
test('Ollama load_duration heuristic flags cold loads as estimated and ignores warm cache hits', async () => {
  const backendEvents = [
    { kind: 'cold', load_duration: 2_450_000_000 }, // 2.45s cold load -> estimated load
    { kind: 'warm', load_duration: 45_000_000 }     // 45ms warm hit -> not counted as load
  ];
  let idx = 0;

  const server = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    // Nebula asks which models are resident before it uses one (its Ollama ownership ledger).
    if (req.url === '/api/ps') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"models":[]}'); }
    const ev = backendEvents[idx++] || backendEvents[1];
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.end(
      JSON.stringify({ message: { role: 'assistant', content: 'ok' }, done: false }) + '\n' +
      JSON.stringify({
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: 'stop',
        load_duration: ev.load_duration,
        prompt_eval_count: 120,
        eval_count: 8,
        prompt_eval_duration: 15_000_000,
        eval_duration: 20_000_000
      }) + '\n'
    );
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const host = `http://127.0.0.1:${server.address().port}`;

  try {
    const settings = normalizeSettings({ model: 'gemma4:12b', numCtx: 8192, think: false });

    // Cold turn
    const coldReply = await streamChat({ messages: [{ role: 'user', content: 'hi' }], settings, host });
    assert.equal(coldReply.modelLoaded, true);
    assert.equal(coldReply.loadMs, 2450);

    // Warm turn
    const warmReply = await streamChat({ messages: [{ role: 'user', content: 'hi again' }], settings, host });
    assert.equal(warmReply.modelLoaded, undefined);

    // Feed into RunMetrics and compare with an exact Unsloth load
    const ollamaTracker = createRunMetrics({ runId: 'r-ollama', backend: 'ollama', profile: 'smart', model: 'gemma4:12b', category: 'chat' });
    ollamaTracker.recordTurn(coldReply);
    ollamaTracker.recordTurn(warmReply);
    const ollamaRow = ollamaTracker.finish({ status: 'completed', outcome: 'answered' });
    assert.equal(ollamaRow.initialLoads, 1);
    assert.equal(ollamaRow.estimatedLoads, 1);
    assert.equal(ollamaRow.loadMs, 2450);

    const unslothTracker = createRunMetrics({ runId: 'r-unsloth', backend: 'unsloth', profile: 'smart', model: 'gemma4:12b', category: 'chat' });
    unslothTracker.recordLoad('gemma4:12b', { estimated: false, ms: 1800 });
    const unslothRow = unslothTracker.finish({ status: 'completed', outcome: 'answered' });
    assert.equal(unslothRow.initialLoads, 1);
    assert.equal(unslothRow.estimatedLoads, 0);
    assert.equal(unslothRow.loadMs, 1800);

    const summary = aggregateMetrics([ollamaRow, unslothRow]);
    const ollamaGroup = summary.find(g => g.backend === 'ollama');
    const unslothGroup = summary.find(g => g.backend === 'unsloth');
    assert.equal(ollamaGroup.initialLoads, 1);
    assert.equal(ollamaGroup.estimatedLoads, 1);
    assert.equal(unslothGroup.initialLoads, 1);
    assert.equal(unslothGroup.estimatedLoads, 0);
  } finally {
    await new Promise(r => server.close(r));
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { CpuAdvisor, cpuMemoryCheck, dualModelProfile, cpuHost } from './dual-model.mjs';
import { normalizeSettings, streamChat, preloadModel } from './ollama.mjs';

const GiB = 1024 ** 3;
test('CPU admission rejects the real Qwen artifact on 32 GiB and leaves room for runtime', () => {
  assert.equal(cpuMemoryCheck(36_007_915_136, { total: 32 * GiB, free: 26 * GiB }).fits, false);
  assert.equal(cpuMemoryCheck(12 * GiB, { total: 32 * GiB, free: 22 * GiB }).fits, true);
  assert.equal(cpuMemoryCheck(undefined).fits, false);
});

test('dual profile and corrupted settings normalize without changing legacy defaults', () => {
  const settings = normalizeSettings(dualModelProfile);
  assert.equal(settings.numCtx, 65536);
  assert.equal(settings.numGpu, 999);
  assert.equal(settings.cpuAdvisor, true);
  assert.equal(settings.swarmWorkers, 0);
  assert.equal(normalizeSettings().cpuAdvisor, false);
  assert.equal(normalizeSettings({ cpuContext: 999999, cpuModel: 'bad name', numGpu: -3, cpuAllowPaging: 'true' }).cpuContext, 8192);
  assert.equal(normalizeSettings({ numGpu: -3 }).numGpu, null);
});

function fixture({ size = 12 * GiB, models = true, infer } = {}) {
  const calls = [];
  const advisor = new CpuAdvisor({ service: { ensure: async () => ({ ok: true }), stop: async () => {} },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ models: models ? [{ name: dualModelProfile.cpuModel, size }] : [] }));
    }, memory: size => cpuMemoryCheck(size, { total: 32 * GiB, free: 26 * GiB }),
    infer: infer ?? (async request => { calls.push(request); return { content: 'Check the boundary.', doneReason: 'stop' }; }) });
  return { advisor, calls, ask: patch => advisor.ask({ question: 'Review this design', settings: normalizeSettings(dualModelProfile), ...patch }) };
}

test('CPU advisor uses a separate host, zero GPU layers, no tools and releases its model', async () => {
  const { ask, calls } = fixture();
  const result = await ask();
  const request = calls.find(call => call.messages);
  assert.equal(request.host, cpuHost);
  assert.equal(request.settings.numGpu, 0);
  assert.equal(request.settings.numThread, 8);
  assert.equal(request.settings.numCtx, 8192);
  assert.equal(request.settings.keepAlive, 0);
  assert.deepEqual(request.tools, []);
  assert.equal(request.messages.length, 2);
  assert.equal(result.data.device, 'cpu');
  assert.equal(JSON.parse(calls.at(-1).init.body).keep_alive, 0);
});

test('oversized or missing models never reach inference; explicit paging opt-in bypasses admission', async () => {
  const large = fixture({ size: 36_007_915_136 });
  await assert.rejects(large.ask(), /cannot be admitted as RAM-only/);
  assert.ok(!large.calls.some(call => call.messages));
  assert.equal((await large.ask({ settings: normalizeSettings({ ...dualModelProfile, cpuAllowPaging: true }) })).data.device, 'cpu');
  await assert.rejects(fixture({ models: false }).ask(), /not downloaded/);
  await assert.rejects(fixture().ask({ context: 'x'.repeat(6000) }), /input budget/);
});

test('cancellation releases the CPU model and serialization blocks overlapping calls', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const current = fixture({ infer: async () => { await pending; throw new Error('Cancelled'); } });
  const first = current.ask();
  await assert.rejects(current.ask(), /already working/);
  release();
  await assert.rejects(first, /Cancelled/);
  assert.equal(current.advisor.busy, false);
  assert.equal(JSON.parse(current.calls.at(-1).init.body).keep_alive, 0);
  const controller = new AbortController();
  controller.abort(new Error('User cancelled'));
  await assert.rejects(current.ask({ signal: controller.signal }), /User cancelled/);
});

test('wire requests preserve GPU placement across preload and chat, including CPU zero', async t => {
  const bodies = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    if (req.url === '/api/ps') return res.end('{"models":[]}');   // Nebula's ownership check
    bodies.push(JSON.parse(body));
    res.end(JSON.stringify({ done: true, message: { content: 'OK' } }) + '\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const host = 'http://127.0.0.1:' + server.address().port;
  await preloadModel('gemma4:12b', { host, numCtx: 65536, numGpu: 999 });
  await streamChat({ host, messages: [], settings: { ...normalizeSettings(dualModelProfile), model: 'qwen4:35b-a3b-q4_K_M', numGpu: 0 } });
  assert.equal(bodies[0].options.num_gpu, 999);
  assert.equal(bodies[0].options.num_ctx, 65536);
  assert.equal(bodies[1].options.num_gpu, 0);
});

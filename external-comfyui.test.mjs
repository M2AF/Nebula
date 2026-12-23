// GPU handoff with ComfyUI: Nebula frees and stops only a ComfyUI it started, never an external server's queue,
// process or loaded models, and refuses an exclusive render with a clear blocker when external work is in the way.
// A fake local ComfyUI endpoint is driven through the real ComfyClient.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ComfyClient } from './comfy.mjs';
import { comfyOwnership, prepareComfyForExclusiveGpu, releaseIdleComfy } from './resource-scheduler.mjs';

const GB = 2 ** 30;
async function fakeComfy({ running = 0, pending = 0, argv = 'auto', vramFree = 12 * GB, queue = null } = {}) {
  const comfy = { calls: [], loaded: true };
  comfy.server = createServer(async (req, res) => {
    for await (const _ of req) {}
    comfy.calls.push(req.method + ' ' + req.url);
    res.setHeader('content-type', 'application/json');
    res.setHeader('connection', 'close');
    if (req.url === '/system_stats') return res.end(JSON.stringify({
      system: { comfyui_version: '0.4.0', ...(argv === null ? {} : { argv: argv === 'auto' ? ['main.py', ...launchArgs(comfy.port)] : argv }) },
      devices: [{ name: 'cuda:0 fake', vram_total: 16 * GB, vram_free: comfy.loaded ? vramFree : 15.8 * GB }] }));
    if (req.url === '/queue') return res.end(JSON.stringify(queue ?? {
      queue_running: Array.from({ length: running }, (_, i) => [i, 'run-' + i]),
      queue_pending: Array.from({ length: pending }, (_, i) => [i, 'pending-' + i]) }));
    if (req.url === '/free') { comfy.loaded = false; return res.end('{}'); }
    if (req.url === '/interrupt') return res.end('{}');
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(resolve => comfy.server.listen(0, '127.0.0.1', resolve));
  comfy.port = comfy.server.address().port;
  comfy.client = new ComfyClient('http://127.0.0.1:' + comfy.port);
  comfy.close = () => new Promise(resolve => comfy.server.close(resolve));
  return comfy;
}
const launchArgs = port => ['--listen', '127.0.0.1', '--port', String(port), '--disable-auto-launch'];
// Nebula's ComfyServer, as resource-scheduler sees it: a live child launched with these arguments.
const nebulaServer = port => ({ stops: 0, running: true, child: { spawnargs: ['python.exe', '-s', 'main.py', ...launchArgs(port)] },
  async stop() { this.stops++; this.running = false; } });
const touched = comfy => comfy.calls.filter(call => /\/(free|interrupt|queue\b.*POST)/.test(call) || call.startsWith('POST '));

test('owned idle: Nebula frees and stops its own ComfyUI as before', async () => {
  const comfy = await fakeComfy();
  try {
    const server = nebulaServer(comfy.port);
    assert.equal((await comfyOwnership({ comfy: comfy.client, comfyServer: server })).owned, true);
    assert.deepEqual(await releaseIdleComfy({ comfy: comfy.client, comfyServer: server, stopOwned: true }),
      { freed: true, stopped: true, busy: false, reachable: true, owned: true });
    assert.equal(server.stops, 1);
    const exclusive = await fakeComfy();
    try {
      const result = await prepareComfyForExclusiveGpu({ comfy: exclusive.client, comfyServer: nebulaServer(exclusive.port) });
      assert.deepEqual(result, { reachable: true, owned: true, freed: true, deviceFreeGb: 12 });
      assert.deepEqual(touched(exclusive), ['POST /free']);
    } finally { await exclusive.close(); }
  } finally { await comfy.close(); }
});

test('owned busy: the render is refused with the existing message and nothing is freed', async () => {
  const comfy = await fakeComfy({ running: 1 });
  try {
    const server = nebulaServer(comfy.port);
    await assert.rejects(prepareComfyForExclusiveGpu({ comfy: comfy.client, comfyServer: server }),
      /^Error: ComfyUI has active or queued work\. Wait for it or choose a CPU preview\.$/);
    assert.deepEqual(await releaseIdleComfy({ comfy: comfy.client, comfyServer: server, stopOwned: true }),
      { freed: false, stopped: false, busy: true, reachable: true, owned: true });
    assert.deepEqual(touched(comfy), []);
    assert.equal(server.stops, 0);
  } finally { await comfy.close(); }
});

test('external busy: a clear blocker, and the queue and process are left alone', async () => {
  const comfy = await fakeComfy({ running: 1, pending: 2 });
  try {
    await assert.rejects(prepareComfyForExclusiveGpu({ comfy: comfy.client, comfyServer: null }), error =>
      error.code === 'COMFY_EXTERNAL_BUSY' && error.running === 1 && error.pending === 2
      && /was not started by Nebula and has 1 running and 2 queued job\(s\)\. Nebula leaves its work alone/.test(error.message));
    assert.deepEqual(await releaseIdleComfy({ comfy: comfy.client, comfyServer: null, stopOwned: true }),
      { freed: false, stopped: false, busy: true, reachable: true, owned: false, external: true });
    assert.deepEqual(touched(comfy), [], 'no /free, /interrupt or queue changes');
  } finally { await comfy.close(); }
});

test('external idle: its loaded models stay, and the render may proceed unless the GPU is too full', async () => {
  const comfy = await fakeComfy({ vramFree: 3 * GB });
  try {
    const stopper = nebulaServer(comfy.port + 1);   // Nebula's own ComfyUI runs elsewhere
    assert.deepEqual(await releaseIdleComfy({ comfy: comfy.client, comfyServer: stopper, stopOwned: true }),
      { freed: false, stopped: false, busy: false, reachable: true, owned: false, external: true });
    assert.equal(stopper.stops, 0, 'Nebula does not stop its own server because of an external one');
    assert.deepEqual(await prepareComfyForExclusiveGpu({ comfy: comfy.client, comfyServer: stopper }),
      { reachable: true, owned: false, freed: false, external: true, deviceFreeGb: 3 });
    await assert.rejects(prepareComfyForExclusiveGpu({ comfy: comfy.client, comfyServer: stopper, minFreeGb: 6 }),
      error => error.code === 'COMFY_EXTERNAL_RESIDENT' && /only 3 GB of GPU memory is free/.test(error.message));
    assert.deepEqual(touched(comfy), []);
    assert.equal(comfy.loaded, true);
  } finally { await comfy.close(); }
});

test('Nebula\'s process is alive but another server answers the port: treated as external', async () => {
  const comfy = await fakeComfy({ argv: ['C:/ComfyUI/main.py', '--port', 'x', '--front-end-version', 'desktop'] });
  try {
    const server = nebulaServer(comfy.port);
    const ownership = await comfyOwnership({ comfy: comfy.client, comfyServer: server });
    assert.deepEqual([ownership.owned, ownership.why], [false, 'the server at this port was started with other arguments']);
    assert.deepEqual(await releaseIdleComfy({ comfy: comfy.client, comfyServer: server, stopOwned: true }),
      { freed: false, stopped: false, busy: false, reachable: true, owned: false, external: true });
    assert.equal(server.stops, 0);
    assert.deepEqual(touched(comfy), []);
  } finally { await comfy.close(); }
});

test('an older ComfyUI without argv: Nebula\'s live process on that port is the evidence', async () => {
  const comfy = await fakeComfy({ argv: null });
  try {
    assert.equal((await comfyOwnership({ comfy: comfy.client, comfyServer: nebulaServer(comfy.port) })).owned, true);
    assert.equal((await comfyOwnership({ comfy: comfy.client, comfyServer: { running: false, child: null } })).owned, false);
  } finally { await comfy.close(); }
});

test('unreachable: a closed port needs no release, an unverifiable queue refuses the render', async () => {
  const comfy = await fakeComfy();
  const closedPort = comfy.port;
  await comfy.close();
  const client = new ComfyClient('http://127.0.0.1:' + closedPort);
  assert.deepEqual(await releaseIdleComfy({ comfy: client, comfyServer: nebulaServer(closedPort), stopOwned: true }),
    { freed: false, stopped: false, busy: false, reachable: false, owned: false });
  assert.deepEqual(await prepareComfyForExclusiveGpu({ comfy: client, comfyServer: null }), { reachable: false, owned: false, freed: false });
  const broken = await fakeComfy({ queue: { error: 'not a queue' } });
  try {
    await assert.rejects(prepareComfyForExclusiveGpu({ comfy: broken.client, comfyServer: nebulaServer(broken.port) }),
      /Could not verify the ComfyUI queue/);
    assert.deepEqual(touched(broken), []);
  } finally { await broken.close(); }
});

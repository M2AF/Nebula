import test from 'node:test';
import assert from 'node:assert/strict';
import { ResourceScheduler, releaseIdleComfy, waitForVramRelease } from './resource-scheduler.mjs';

test('ResourceScheduler serializes exclusive GPU leases, respects priority, and counts handoffs', async () => {
  const scheduler = new ResourceScheduler({ gpuSlots: 1, cpuSlots: 2 });
  const order = [];

  const first = await scheduler.acquire('gpu', { ownerId: 'ollama-primary', vramGb: 10 });
  order.push('first');
  assert.equal(scheduler.isBusy('gpu'), true);

  const lowPrio = scheduler.acquire('gpu', { ownerId: 'comfyui', priority: 1 }).then(lease => {
    order.push('comfyui');
    return lease;
  });
  const highPrio = scheduler.acquire('gpu', { ownerId: 'blender', priority: 10 }).then(lease => {
    order.push('blender');
    return lease;
  });

  // Releasing first should grant highPrio (blender) before lowPrio (comfyui).
  first.release();
  first.release(); // idempotent
  const bLease = await highPrio;
  assert.equal(bLease.handoff, true);
  bLease.release();

  const cLease = await lowPrio;
  assert.equal(cLease.handoff, true);
  cLease.release();

  assert.deepEqual(order, ['first', 'blender', 'comfyui']);
  assert.equal(scheduler.snapshot().gpuHandoffs, 2);
  assert.equal(scheduler.isBusy('gpu'), false);
});

test('ResourceScheduler cancels queued requests cleanly on AbortSignal without blocking others', async () => {
  const scheduler = new ResourceScheduler({ gpuSlots: 1 });
  const hold = await scheduler.acquire('gpu', { ownerId: 'primary' });
  const ac = new AbortController();
  const queued = scheduler.acquire('gpu', { ownerId: 'cancelled', signal: ac.signal });
  const next = scheduler.acquire('gpu', { ownerId: 'survivor' });

  ac.abort();
  await assert.rejects(queued, /cancelled/i);

  hold.release();
  const survivor = await next;
  assert.equal(survivor.ownerId, 'survivor');
  survivor.release();
});

test('ResourceScheduler allows CPU and aux leases concurrently with an active GPU lease', async () => {
  const scheduler = new ResourceScheduler({ gpuSlots: 1, cpuSlots: 2 });
  const gpu = await scheduler.acquire('gpu', { ownerId: 'primary' });
  const cpu1 = await scheduler.acquire('cpu', { ownerId: 'rembg' });
  const cpu2 = await scheduler.acquire('cpu', { ownerId: 'image-layers' });
  const aux = await scheduler.acquire('aux', { ownerId: 'embeddinggemma' });
  assert.equal(scheduler.snapshot().gpu.active.length, 1);
  assert.equal(scheduler.snapshot().cpu.active.length, 2);
  assert.equal(scheduler.snapshot().aux.active.length, 1);
  gpu.release(); cpu1.release(); cpu2.release(); aux.release();
});

test('waitForVramRelease polls until size_vram drops to zero', async () => {
  let calls = 0;
  const result = await waitForVramRelease({
    loadedModels: async () => (++calls < 3 ? [{ name: 'gemma4:12b', size_vram: 9e9 }] : [{ name: 'embeddinggemma', size_vram: 0 }]),
    pollMs: 10,
    timeoutMs: 1000
  });
  assert.equal(result.released, true);
  assert.equal(calls, 3);
});

test('waitForVramRelease supports ollama.mjs vram shape, includeRam, and ignoreNames', async () => {
  let calls = 0;
  const result = await waitForVramRelease({
    loadedModels: async () => {
      calls++;
      if (calls === 1) return [{ name: 'qwen4-quality:ud-q4_k_xl', size: 20e9, vram: 15e9 }, { name: 'embeddinggemma', size: 6e8, vram: 0 }];
      if (calls === 2) return [{ name: 'qwen4-quality:ud-q4_k_xl', size: 20e9, vram: 0 }, { name: 'embeddinggemma', size: 6e8, vram: 0 }];
      return [{ name: 'embeddinggemma', size: 6e8, vram: 0 }];
    },
    includeRam: true,
    ignoreNames: ['embeddinggemma'],
    pollMs: 10,
    timeoutMs: 1000
  });
  assert.equal(result.released, true);
  assert.equal(calls, 3);
});

test('releaseIdleComfy frees and stops Nebula-owned idle ComfyUI, leaves busy or external untouched', async () => {
  const events = [];
  const launch = ['--listen', '127.0.0.1', '--port', '8188', '--disable-auto-launch'];
  const stats = { system: { argv: ['main.py', ...launch] } };
  const idleComfy = { base: 'http://127.0.0.1:8188', async json() { return stats; },
    async queueIdle() { return { reachable: true, idle: true, running: 0, pending: 0 }; },
    async free() { events.push('free'); }
  };
  const owned = { running: true, child: { spawnargs: ['python.exe', '-s', 'main.py', ...launch] }, async stop() { events.push('stop'); this.running = false; } };
  const r1 = await releaseIdleComfy({ comfy: idleComfy, comfyServer: owned, isLocal: true, stopOwned: true });
  assert.deepEqual(r1, { freed: true, stopped: true, busy: false, reachable: true, owned: true });
  assert.deepEqual(events, ['free', 'stop']);

  events.length = 0;
  const external = { running: false, async stop() { events.push('stop-should-not-run'); } };
  const r2 = await releaseIdleComfy({ comfy: idleComfy, comfyServer: external, isLocal: true, stopOwned: true });
  // A server Nebula did not start keeps its loaded models.
  assert.deepEqual(r2, { freed: false, stopped: false, busy: false, reachable: true, owned: false, external: true });
  assert.deepEqual(events, []);

  events.length = 0;
  const busyComfy = { base: 'http://127.0.0.1:8188', async json() { return stats; },
    async queueIdle() { return { reachable: true, idle: false, running: 1, pending: 0 }; },
    async free() { events.push('free-should-not-run'); }
  };
  const r3 = await releaseIdleComfy({ comfy: busyComfy, comfyServer: { ...owned, running: true, async stop() { events.push('stop-should-not-run'); } }, isLocal: true, stopOwned: true });
  assert.deepEqual(r3, { freed: false, stopped: false, busy: true, reachable: true, owned: true });
  assert.deepEqual(events, []);

  const r4 = await releaseIdleComfy({ comfy: idleComfy, comfyServer: owned, isLocal: false, stopOwned: true });
  assert.deepEqual(r4, { freed: false, stopped: false, busy: false, reachable: false, owned: false });
});

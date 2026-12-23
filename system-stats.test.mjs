import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { cpuPercent, parseGpuSample, summarizeGpu, GpuSampler, SystemStats, loadedRows } from './system-stats.mjs';

const cpu = (user, idle) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });

test('processor load is the busy share between two snapshots', () => {
  assert.equal(cpuPercent([cpu(100, 900), cpu(100, 900)], [cpu(150, 950), cpu(200, 900)]), 75);
  assert.equal(cpuPercent(null, [cpu(1, 1)]), null);
  assert.equal(cpuPercent([cpu(1, 1)], [cpu(1, 1)]), null);
});

test('a GPU reading picks the card with the most graphics memory and its busiest engine', () => {
  const sample = parseGpuSample(JSON.stringify({
    adapters: [{ luid: 'luid_0x0_0x14e5c_phys_0', dedicated: 0, shared: 8192 }, { luid: 'LUID_0x0_0x12B8A_phys_0', dedicated: 12e9, shared: 9e8 }],
    engines: [
      { key: 'luid_0x0_0x12b8a_phys_0|1|compute_0', util: 40 }, { key: 'luid_0x0_0x12b8a_phys_0|1|compute_0', util: 35 },
      { key: 'luid_0x0_0x12b8a_phys_0|0|3d', util: 20 }, { key: 'luid_0x0_0x14e5c_phys_0|0|3d', util: 99 }
    ]
  }));
  assert.deepEqual(summarizeGpu(sample), { dedicated: 12e9, shared: 9e8, load: 75, engine: 'Compute' });
  // PowerShell writes a single item without its array.
  assert.equal(parseGpuSample(JSON.stringify({ adapters: { luid: 'a', dedicated: 5, shared: 0 }, engines: null })).adapters.length, 1);
  assert.equal(summarizeGpu(parseGpuSample('{"adapters":[],"engines":[]}')), null);
  assert.equal(parseGpuSample('not json'), null);
  assert.equal(summarizeGpu({ adapters: [{ luid: 'a', dedicated: 1, shared: 0 }], engines: [{ luid: 'a', index: '0', type: '3d', util: 140 }] }).load, 100);
});

function fakeSpawn(lines) {
  const calls = [];
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.exitCode = null;
    child.kill = () => { child.exitCode = 0; child.killed = true; };
    calls.push({ command, args, options, child });
    queueMicrotask(() => { for (const line of lines) child.stdout.emit('data', line); });
    return child;
  };
  return { spawn, calls };
}

test('the sampler starts on the first read, keeps the latest reading and stops when idle', async () => {
  let clock = 1000;
  const { spawn, calls } = fakeSpawn(['{"adapters":[{"luid":"a","dedicated":4000,"shared":10}],"engines":[{"key":"a|0|3d","util":12.5}]}\n{"adap', 'ters":[{"luid":"a","dedicated":5000,"shared":20}],"engines":[]}\n']);
  const sampler = new GpuSampler({ spawn, platform: 'win32', idleMs: 50, now: () => clock });
  assert.equal(sampler.read(), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.windowsHide, true);
  assert.ok(calls[0].args.includes('-EncodedCommand'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sampler.read(), { dedicated: 5000, shared: 20, load: 0, engine: null, at: 1000 });
  assert.equal(calls.length, 1, 'one sampler process');
  clock += 1000;
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(calls[0].child.killed, true, 'stopped after the idle period');
  assert.equal(sampler.child, null);
});

test('without counters the sampler reports unavailable and never spawns off Windows', () => {
  const { spawn, calls } = fakeSpawn([]);
  const sampler = new GpuSampler({ spawn, platform: 'linux' });
  assert.equal(sampler.read(), null);
  assert.equal(calls.length, 0);
  assert.equal(sampler.available, false);
  const early = fakeSpawn([]);
  const failing = new GpuSampler({ spawn: early.spawn, platform: 'win32' });
  failing.read();
  early.calls[0].child.emit('exit', 1);
  assert.equal(failing.available, false, 'a sampler that exits before any reading is not retried');
  failing.read();
  assert.equal(early.calls.length, 1);
  failing.stop();
});

test('a Dashboard reading combines processor, memory and the graphics card', () => {
  let snapshot = [cpu(0, 0), cpu(0, 0)];
  const stats = new SystemStats({
    cpus: () => snapshot, memory: () => ({ total: 32e9, free: 12e9 }), now: () => 5,
    hardware: () => ({ gpu: { name: 'AMD Radeon RX 9070', vram: 16e9 } }),
    sampler: { read: () => ({ dedicated: 11e9, shared: 1e9, load: 64, engine: 'Compute' }), available: true, stop() {} }
  });
  snapshot = [cpu(30, 70), cpu(10, 90)];
  assert.deepEqual(stats.read(), {
    at: 5, cpu: { percent: 20, threads: 2 }, memory: { total: 32e9, used: 20e9 }, gpuCounters: true,
    gpu: { name: 'AMD Radeon RX 9070', total: 16e9, used: 11e9, shared: 1e9, load: 64, engine: 'Compute', live: true }
  });
  const blind = new SystemStats({ cpus: () => [], memory: () => ({ total: 8, free: 2 }), hardware: () => null, sampler: { read: () => null, available: false, stop() {} } });
  assert.equal(blind.read().gpu, null);
});

test('loaded rows report how much of each model sits on the graphics card', () => {
  const rows = loadedRows([
    { host: 'h1', label: 'Ollama', unload: true, models: [{ name: 'gemma4:12b', size: 10e9, vram: 7.5e9, numCtx: 65536, expiresAt: 'x' }] },
    { host: 'h2', label: 'Desktop assistant', models: [{ name: 'qwen3.5:2b', size: 2e9, vram: 0 }, { name: 'unsloth', size: null, vram: null }] }
  ]);
  assert.deepEqual(rows.map(row => [row.name, row.gpuShare, row.context, row.unload]), [
    ['gemma4:12b', 75, 65536, true], ['qwen3.5:2b', 0, null, false], ['unsloth', null, null, false]]);
});

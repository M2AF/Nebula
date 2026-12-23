import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { findOllama, ollamaCandidates, OllamaService } from './ollama-runtime.mjs';

test('looks for Ollama where the user chose, where the app put it, the official folder, then PATH', async () => {
  const env = { LOCALAPPDATA: 'C:\\L', ProgramFiles: 'C:\\P', PATH: 'C:\\tools;"C:\\quoted dir";' };
  const list = ollamaCandidates({ chosen: 'D:\\ollama', runtimeDir: 'C:\\app\\runtime', env });
  assert.deepEqual(list, [
    join('D:\\ollama', 'ollama.exe'), join('C:\\app\\runtime', 'ollama', 'ollama.exe'), join('C:\\L', 'Programs', 'Ollama', 'ollama.exe'),
    join('C:\\P', 'Ollama', 'ollama.exe'), join('C:\\tools', 'ollama.exe'), join('C:\\quoted dir', 'ollama.exe')
  ]);
  assert.equal(ollamaCandidates({ chosen: 'D:\\x\\ollama.exe', env: {} })[0], 'D:\\x\\ollama.exe');
  assert.equal(await findOllama(list, { exists: async file => file.startsWith('C:\\P') }), join('C:\\P', 'Ollama', 'ollama.exe'));
  assert.equal(await findOllama(list, { exists: async () => false }), null);
});

function fakeChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.pid = 4242;
  return child;
}

test('cancelled startup kills its owned child instead of leaving a background runtime', async () => {
  const controller=new AbortController(),killed=[];
  const service=new OllamaService({spawnProcess:()=>fakeChild(),isUp:async()=>false,isLocal:()=>true,kill:async pid=>killed.push(pid),sleep:async()=>controller.abort()});
  const result=await service.ensure({executable:'ollama.exe',signal:controller.signal});
  assert.equal(result.ok,false);assert.match(result.error,/cancelled/);assert.deepEqual(killed,[4242]);assert.equal(service.running,false);
});

test('an Ollama that is already running is used and never stopped', async () => {
  let spawned = 0;
  const service = new OllamaService({ isUp: async () => true, spawnProcess: () => { spawned++; } });
  assert.deepEqual(await service.ensure({ executable: 'ollama.exe' }), { ok: true, started: false });
  assert.equal(spawned, 0);
  assert.equal(service.running, false);
});

test('a dedicated CPU service overrides inherited server and device settings', async () => {
  let up = false;
  let options;
  const service = new OllamaService({ isUp: async () => up,
    environment: { OLLAMA_HOST: '127.0.0.1:11436', OLLAMA_NUM_PARALLEL: '1', HIP_VISIBLE_DEVICES: '-1' },
    spawnProcess: (_file, _args, captured) => { options = captured; up = true; return fakeChild(); } });
  await service.ensure({ executable: 'ollama.exe' });
  assert.equal(options.env.OLLAMA_HOST, '127.0.0.1:11436');
  assert.equal(options.env.OLLAMA_NUM_PARALLEL, '1');
  assert.equal(options.env.HIP_VISIBLE_DEVICES, '-1');
  assert.equal(options.windowsHide, true);
});

test('starts Ollama hidden, waits until it answers, and stops only that copy', async () => {
  let up = false;
  const killed = [];
  const calls = [];
  const child = fakeChild();
  const service = new OllamaService({
    isUp: async () => up,
    spawnProcess: (file, args, options) => { calls.push({ file, args, options }); setTimeout(() => { up = true; }, 5); return child; },
    kill: async pid => { killed.push(pid); child.exitCode = 1; },
    sleep: ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 5)))
  });
  const [first, second] = await Promise.all([service.ensure({ executable: 'C:\\o\\ollama.exe' }), service.ensure({ executable: 'C:\\o\\ollama.exe' })]);
  assert.deepEqual(first, { ok: true, started: true });
  assert.equal(second, first, 'two callers share one start');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['serve']);
  assert.equal(calls[0].options.windowsHide, true);
  assert.ok(service.running);
  await service.stop();
  assert.deepEqual(killed, [4242]);
  assert.equal(service.running, false);
});

test('explains a missing install, a turned-off setting, and an Ollama that closes at once', async () => {
  const down = { isUp: async () => false, sleep: async () => {} };
  assert.equal((await new OllamaService(down).ensure({ executable: null })).missing, true);
  assert.match((await new OllamaService(down).ensure({ executable: 'x', autoStart: false })).error, /turned off/);
  const child = fakeChild();
  const service = new OllamaService({ ...down, spawnProcess: () => { child.exitCode = 1; return child; } });
  const result = await service.ensure({ executable: 'x' });
  assert.equal(result.ok, false);
  assert.match(result.error, /closed straight away/);
  assert.equal(service.running, false);
});

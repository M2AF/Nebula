// Unit tests for starting ComfyUI in the background.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ComfyServer, comfyArgs, findComfyDesktop } from './comfy-launcher.mjs';

const install = { id: 'inst-1', name: 'ComfyUI', version: 'v1', cwd: 'C:/Comfy', python: 'C:/Comfy/ComfyUI/.venv/Scripts/python.exe',
  main: 'C:/Comfy/ComfyUI/main.py', modelPaths: 'C:/models.yaml', inputDir: 'C:/in', outputDir: 'C:/out' };

function fakeClient(base, upAfter = Infinity) {
  let calls = 0;
  return { base, async status() { calls++; return calls > upAfter ? { ok: true } : { ok: false, error: 'not reachable' }; }, get calls() { return calls; } };
}
function fakeSpawn(record) {
  return (command, args, options) => {
    record.push({ command, args, options });
    const child = new EventEmitter();
    child.exitCode = null;
    child.pid = undefined;
    return child;
  };
}

test('finds a ComfyUI Desktop install from its settings files', async () => {
  const appData = await mkdtemp(join(tmpdir(), 'comfy-find-'));
  try {
    const installPath = join(appData, 'Installs', 'ComfyUI');
    await mkdir(join(installPath, 'ComfyUI', '.venv', 'Scripts'), { recursive: true });
    await writeFile(join(installPath, 'ComfyUI', '.venv', 'Scripts', 'python.exe'), '');
    await writeFile(join(installPath, 'ComfyUI', 'main.py'), '');
    await mkdir(join(appData, 'Comfy Desktop', 'instance-model-paths'), { recursive: true });
    await writeFile(join(appData, 'Comfy Desktop', 'instance-model-paths', 'inst-9.yaml'), '');
    await writeFile(join(appData, 'Comfy Desktop', 'installations.json'), JSON.stringify([
      { id: 'inst-0', status: 'failed', installPath: 'nowhere' }, { id: 'inst-9', status: 'installed', installPath, name: 'ComfyUI' }]));
    await writeFile(join(appData, 'Comfy Desktop', 'settings.json'), JSON.stringify({ inputDir: 'C:/in', outputDir: 'C:/out' }));
    const found = await findComfyDesktop(appData);
    assert.equal(found.id, 'inst-9');
    assert.match(found.modelPaths, /inst-9\.yaml$/);
    assert.equal(found.outputDir, 'C:/out');
    assert.equal(await findComfyDesktop(join(appData, 'missing')), null);
  } finally { await rm(appData, { recursive: true, force: true }); }
});

test('headless arguments bind to localhost on the configured port and reuse Desktop folders', () => {
  const args = comfyArgs(install, 8190);
  assert.deepEqual(args.slice(0, 7), ['-s', install.main, '--listen', '127.0.0.1', '--port', '8190', '--disable-auto-launch']);
  assert.ok(args.includes('--extra-model-paths-config') && args.includes('C:/models.yaml'));
  assert.ok(args.includes('--output-directory') && args.includes('C:/out'));
});

test('does nothing when ComfyUI already answers', async () => {
  const spawned = [];
  const server = new ComfyServer({ find: async () => install, spawnProcess: fakeSpawn(spawned) });
  const result = await server.ensure(fakeClient('http://127.0.0.1:8188', 0));
  assert.deepEqual(result, { ok: true, started: false });
  assert.equal(spawned.length, 0);
});

test('starts ComfyUI hidden and waits until it answers', async () => {
  const spawned = [];
  const statuses = [];
  const server = new ComfyServer({ find: async () => install, spawnProcess: fakeSpawn(spawned) });
  const result = await server.ensure(fakeClient('http://127.0.0.1:8188', 2), { onStatus: text => statuses.push(text) });
  assert.deepEqual(result, { ok: true, started: true });
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].command, install.python);
  assert.equal(spawned[0].options.windowsHide, true);
  assert.equal(spawned[0].options.cwd, install.cwd);
  assert.match(statuses[0], /background/);
  assert.equal(server.running, true);
  server.scheduleIdleStop(10);
  assert.ok(server.idleTimer);
  await server.stop();
  assert.equal(server.running, false);
  assert.equal(server.idleTimer, null);
});

test('reports why it cannot start: disabled, remote address, no install, or early exit', async () => {
  const server = new ComfyServer({ find: async () => null, spawnProcess: fakeSpawn([]) });
  assert.match((await server.ensure(fakeClient('http://127.0.0.1:8188'), { autoStart: false })).error, /turned off/);
  assert.match((await server.ensure(fakeClient('http://192.168.1.20:8188'))).error, /only a local ComfyUI/);
  assert.match((await server.ensure(fakeClient('http://127.0.0.1:8188'))).error, /no ComfyUI installation/);
  const crashing = new ComfyServer({ find: async () => install, spawnProcess: (...args) => {
    const child = fakeSpawn([])(...args);
    setTimeout(() => { child.exitCode = 1; child.emit('exit', 1); }, 50);
    return child;
  } });
  assert.match((await crashing.ensure(fakeClient('http://127.0.0.1:8188'))).error, /exited while starting \(1\)/);
});

test('concurrent requests share one start', async () => {
  const spawned = [];
  const server = new ComfyServer({ find: async () => install, spawnProcess: fakeSpawn(spawned) });
  const client = fakeClient('http://127.0.0.1:8188', 3);
  const [a, b] = await Promise.all([server.ensure(client), server.ensure(client)]);
  assert.equal(spawned.length, 1);
  assert.equal(a.started && b.started, true);
  await server.stop();
});

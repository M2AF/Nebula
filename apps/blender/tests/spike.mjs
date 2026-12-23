// O1 engine spike: drive the real installed Blender through apps/blender/python/bridge.py
// in background and GUI mode, with an isolated Blender profile and a temporary project root.
//
//   node apps/blender/tests/spike.mjs [background|gui|both] [--blender <exe>]
//
// Evidence: %TEMP%/nebula-checks/blender/spike-<mode>.json, renders and Blender logs. Never touches the
// user's Blender profile; only the Blender process this script starts is ever stopped.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:net';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDir } from '../../../check-output.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..', '..');
const bootstrap = join(repo, 'apps', 'blender', 'python', 'bootstrap.py');
const outDir = checkDir('blender');
const argv = process.argv.slice(2);
const blenderExe = argv.includes('--blender') ? argv[argv.indexOf('--blender') + 1]
  : 'C:/Program Files/Blender Foundation/Blender 5.0/blender.exe';
const modeArg = argv.find(a => ['background', 'gui', 'both'].includes(a)) || 'both';

const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const encode = obj => { const body = Buffer.from(JSON.stringify(obj)); const head = Buffer.alloc(4); head.writeUInt32BE(body.length); return Buffer.concat([head, body]); };

function pngInfo(file) {
  const b = readFileSync(file);
  const sig = b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return { valid: sig && b.toString('ascii', 12, 16) === 'IHDR', width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length };
}

function memory(pid) {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `Get-Process -Id ${pid} | Select-Object WorkingSet64,PeakWorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress`], { encoding: 'utf8' });
    const m = JSON.parse(out);
    const mib = n => Math.round(n / 1048576);
    return { workingSetMiB: mib(m.WorkingSet64), peakWorkingSetMiB: mib(m.PeakWorkingSet64), privateMiB: mib(m.PrivateMemorySize64) };
  } catch (e) { return { error: String(e.message || e).slice(0, 200) }; }
}

class Host {
  constructor(socket, sessionId) { this.socket = socket; this.sessionId = sessionId; this.buf = Buffer.alloc(0); this.waiting = []; this.frames = [];
    socket.on('data', d => { this.buf = Buffer.concat([this.buf, d]); this.drain(); });
  }
  drain() {
    while (this.buf.length >= 4) { const n = this.buf.readUInt32BE(0); if (this.buf.length < 4 + n) break;
      const frame = JSON.parse(this.buf.subarray(4, 4 + n).toString('utf8')); this.buf = this.buf.subarray(4 + n);
      const w = this.waiting.shift(); if (w) w(frame); else this.frames.push(frame); }
  }
  next(timeoutMs = 120000) {
    if (this.frames.length) return Promise.resolve(this.frames.shift());
    return new Promise((ok, fail) => { const t = setTimeout(() => fail(Error('bridge reply timeout')), timeoutMs);
      this.waiting.push(f => { clearTimeout(t); ok(f); }); });
  }
  async call(operation, args = {}, extra = {}) {
    const req = { requestId: extra.requestId || randomUUID(), operation, sessionId: this.sessionId, sceneEpoch: this.epoch, expectedRevision: this.revision, args, ...extra };
    const started = performance.now();
    this.socket.write(encode(req));
    const res = await this.next();
    res.roundTripMs = Math.round((performance.now() - started) * 10) / 10;
    if (res.ok && !extra.keepState) { this.epoch = res.sceneEpoch; this.revision = res.revision; }
    return res;
  }
}

async function runMode(mode) {
  const work = mkdtempSync(join(tmpdir(), `nebula-blender-${mode}-`));
  const root = join(work, 'project');
  const profile = join(work, 'profile');
  mkdirSync(root, { recursive: true }); mkdirSync(profile, { recursive: true });
  const token = randomBytes(32).toString('hex');
  const sessionId = 's-' + randomUUID();
  const checks = []; const steps = [];
  const check = (name, pass, detail) => { checks.push({ name, pass: !!pass, ...(detail === undefined ? {} : { detail }) }); };
  const step = (name, res) => { steps.push({ name, ok: res.ok, revision: res.revision, sceneEpoch: res.sceneEpoch, elapsedMs: res.elapsedMs, roundTripMs: res.roundTripMs, ...(res.ok ? {} : { error: res.error?.code }) }); return res; };

  const server = createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const log = createWriteStream(join(outDir, `blender-${mode}.log`));
  const args = ['--factory-startup', '--disable-autoexec', '--offline-mode', ...(mode === 'background' ? ['--background'] : []), '--python', bootstrap];
  const env = { ...process.env, BLENDER_USER_RESOURCES: profile, NEBULA_BRIDGE_PORT: String(port), NEBULA_BRIDGE_TOKEN: token, NEBULA_BRIDGE_SESSION: sessionId, NEBULA_BRIDGE_ROOT: root };
  const t0 = performance.now();
  const child = spawn(blenderExe, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: mode === 'background' });
  child.stdout.pipe(log); child.stderr.pipe(log);
  const exited = new Promise(r => child.on('exit', (code, signal) => r({ code, signal })));
  let host; const result = { mode, blender: blenderExe, launch: [blenderExe, ...args].map(a => a.replace(work, '<tmp>')).join(' '), pid: child.pid };
  try {
    const socket = await new Promise((ok, fail) => { const t = setTimeout(() => fail(Error('Blender did not connect within 60s')), 60000);
      server.once('connection', s => { clearTimeout(t); ok(s); }); child.once('exit', () => fail(Error('Blender exited before connecting'))); });
    server.close(); // one bridge per session; refuse later connections
    host = new Host(socket, sessionId);
    const hello = await host.next(30000);
    result.readyMs = Math.round(performance.now() - t0);
    const tokenOk = hello.type === 'hello' && typeof hello.token === 'string' && hello.token.length === token.length && timingSafeEqual(Buffer.from(hello.token), Buffer.from(token));
    check('handshake token', tokenOk); check('handshake session', hello.sessionId === sessionId); check('protocol 1', hello.protocol === 1);
    if (!tokenOk) throw Error('bridge failed authentication');
    socket.write(encode({ type: 'welcome', token, protocol: 1 }));
    result.engineVersion = hello.engineVersion; result.capabilities = hello.capabilities; result.bridgePid = hello.pid;
    host.epoch = 1; host.revision = 0;
    result.memoryIdle = memory(child.pid);

    const inspect0 = step('inspect', await host.call('scene.inspect'));
    check('inspect factory scene', inspect0.ok && inspect0.result.objects.length >= 1, inspect0.result?.objects?.map(o => o.name));

    // A stand-in for the user's own file: saved once, then only ever opened and copied.
    const orig = step('save original', await host.call('file.save_copy', { path: 'original.blend' }));
    const origHash = sha256(join(root, 'original.blend'));
    const opened = step('open original', await host.call('file.open', { path: 'original.blend', discard: true }));
    check('open starts new epoch at revision 0', opened.ok && opened.sceneEpoch === 2 && opened.revision === 0, { epoch: opened.sceneEpoch, revision: opened.revision });
    step('checkpoint', await host.call('file.save_copy', { path: 'checkpoints/cp-0.blend' }));

    const createId = randomUUID();
    const created = step('create cube', await host.call('objects', { action: 'create', type: 'cube', name: 'NebulaCube', size: 1, location: [2, 0, 0.5] }, { requestId: createId }));
    check('create', created.ok && created.revision === 1 && created.result.created.mesh?.vertices === 8, created.ok ? created.result.created.mesh : created.error);
    const handle = created.result?.created?.handle;
    const dup = await host.call('objects', { action: 'create', type: 'cube' }, { requestId: createId, keepState: true });
    check('duplicate requestId returns stored receipt', dup.duplicate === true && dup.revision === 1 && dup.result?.created?.handle === handle);
    const stale = await host.call('objects', { action: 'transform', object: handle, location: [9, 9, 9] }, { expectedRevision: 0, keepState: true });
    check('stale revision rejected', !stale.ok && stale.error.code === 'STALE_REVISION');
    const wrong = await host.call('scene.inspect', {}, { sessionId: 's-other', keepState: true });
    check('wrong session rejected', !wrong.ok && wrong.error.code === 'WRONG_SESSION');
    const oldEpoch = await host.call('objects', { action: 'transform', object: handle, location: [9, 9, 9] }, { sceneEpoch: 1, keepState: true });
    check('stale epoch rejected', !oldEpoch.ok && oldEpoch.error.code === 'STALE_EPOCH');
    const denied = await host.call('file.save_copy', { path: '../escape.blend' }, { keepState: true });
    check('path outside root denied', !denied.ok && denied.error.code === 'PATH_DENIED' && !existsSync(join(work, 'escape.blend')));

    const moved = step('rename+transform by handle', await host.call('objects', { action: 'transform', object: handle, location: [3, 1, 0.5], rotation: [0, 0, 0.5 * 180 / Math.PI] }));
    const renamed = step('rename by handle', await host.call('objects', { action: 'rename', object: handle, name: 'RenamedCube' }));
    check('handle survives rename', moved.ok && renamed.ok && renamed.result.object.handle === handle && renamed.result.object.name === 'RenamedCube');

    const view = step('context.view_all (needs 3D Viewport)', await host.call('probe.operator', { operator: 'view3d.view_all' }, { keepState: true }));
    result.viewAll = view.ok ? { ok: true, ...view.result } : { ok: false, code: view.error.code, message: view.error.message };
    // Raw behavior of drawing-dependent operators, for the capability matrix (no bridge guard).
    result.probes = {};
    for (const operator of ['view3d.view_all', 'render.opengl', 'screen.screenshot']) {
      const p = await host.call('probe.operator', { operator, path: `probe/${operator}.png` }, { keepState: true });
      result.probes[operator] = p.ok ? p.result : p.error;
    }
    const cap = step('viewport.capture (needs drawn viewport)', await host.call('viewport.capture', { path: 'renders/viewport.png' }));
    if (mode === 'gui') {
      const info = cap.ok ? pngInfo(cap.result.path) : null;
      check('GUI-only viewport capture works in GUI', info?.valid, cap.ok ? info : cap.error);
      if (cap.ok) copyFileSync(cap.result.path, join(outDir, `${mode}-viewport.png`));
    } else check('GUI-only viewport capture fails honestly headless', !cap.ok && cap.error.code === 'CONTEXT_UNAVAILABLE', cap.error);
    const sculpt = step('mode_set SCULPT', await host.call('context.mode_set', { object: handle, mode: 'SCULPT' }));
    result.sculptMode = sculpt.ok ? sculpt.result : sculpt.error;
    if (sculpt.ok) step('mode_set OBJECT', await host.call('context.mode_set', { object: handle, mode: 'OBJECT' }));

    const wb = step('render workbench', await host.call('render.still', { path: 'renders/workbench.png', engine: 'BLENDER_WORKBENCH', width: 320, height: 240 }));
    const cy = step('render cycles cpu', await host.call('render.still', { path: 'renders/cycles.png', engine: 'CYCLES', width: 160, height: 120, samples: 8 }));
    for (const [name, r, w, h] of [['workbench', wb, 320, 240], ['cycles', cy, 160, 120]]) {
      const info = r.ok ? pngInfo(r.result.path) : null;
      check(`render ${name} png`, info?.valid && info.width === w && info.height === h, r.ok ? { renderMs: r.result.renderMs, ...info } : r.error);
      if (r.ok) copyFileSync(r.result.path, join(outDir, `${mode}-${name}.png`));
    }
    const afterRender = step('inspect after render', await host.call('scene.inspect'));
    // Renders now run in worker snapshots (O2), so in-session render.still deliberately leaves its settings applied.
    check('render settings visible after render', afterRender.ok && afterRender.result.engine === 'CYCLES', afterRender.result?.engine);
    result.memoryAfterRender = memory(child.pid);

    const saved = step('save copy', await host.call('file.save_copy', { path: 'work/scene-copy.blend' }));
    const reopened = step('reopen copy', await host.call('file.open', { path: 'work/scene-copy.blend', discard: true }));
    const re = step('inspect reopened', await host.call('scene.inspect'));
    const cubeRef = re.result?.objects?.find(o => o.handle === handle);
    const cube = cubeRef && (await host.call('object.info', { object: handle })).result;
    check('saved geometry survives reopen', saved.ok && reopened.ok && cube && cube.name === 'RenamedCube' && cube.mesh?.vertices === 8
      && cube.location.join() === [3, 1, 0.5].join() && Math.abs(cube.rotationDegrees[2] - 0.5 * 180 / Math.PI) < 1e-3, cube && { name: cube.name, location: cube.location, rotationDegrees: cube.rotationDegrees });
    check('original file unchanged', orig.ok && sha256(join(root, 'original.blend')) === origHash);

    const bye = await host.call('shutdown');
    check('shutdown acknowledged', bye.ok);
    const exit = await Promise.race([exited, new Promise(r => setTimeout(() => r(null), 20000))]);
    result.exit = exit; check('Blender exited by itself after shutdown', !!exit, exit);
  } catch (e) {
    result.fatal = String(e.stack || e);
  } finally {
    server.close();
    if (child.exitCode === null && child.signalCode === null) { child.kill(); result.killedOwnedProcess = true; await exited; }
    result.totalMs = Math.round(performance.now() - t0);
    result.steps = steps; result.checks = checks;
    result.passed = !result.fatal && checks.length > 0 && checks.every(c => c.pass);
    await new Promise(r => log.end(r));
    rmSync(work, { recursive: true, force: true });
  }
  writeFileSync(join(outDir, `spike-${mode}.json`), JSON.stringify(result, null, 2));
  return result;
}

mkdirSync(outDir, { recursive: true });
let ok = true;
for (const mode of modeArg === 'both' ? ['background', 'gui'] : [modeArg]) {
  const r = await runMode(mode);
  ok &&= r.passed;
  console.log(`${mode}: ${r.passed ? 'PASS' : 'FAIL'} ready ${r.readyMs}ms total ${r.totalMs}ms` + (r.fatal ? `\n  fatal: ${r.fatal.split('\n')[0]}` : ''));
  for (const c of r.checks) if (!c.pass) console.log(`  FAIL ${c.name} ${JSON.stringify(c.detail ?? '')}`);
}
process.exitCode = ok ? 0 : 1;

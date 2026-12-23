// O4 engine evidence on a real Blender: CPU vs GPU Cycles render jobs, the one-worker queue with
// workerActive, stop draining jobs, and a hung main thread detected, refused and recovered.
//   node apps/blender/tests/o4-check.mjs [--blender <blender.exe>]
// Writes %TEMP%/nebula-checks/blender/o4-check.json. Needs a Cycles-capable GPU for the GPU rows (else NO_GPU is recorded).
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlenderService } from '../service/service.mjs';
import { checkDir } from '../../../check-output.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..', '..');
const outDir = checkDir('blender');
mkdirSync(outDir, { recursive: true });
const flag = process.argv.indexOf('--blender');
const blender = flag > 0 ? process.argv[flag + 1] : 'C:/Program Files/Blender Foundation/Blender 5.0/blender.exe';

const results = [];
const evidence = {};
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(detail)}`); };
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const ok = r => { if (!r.ok) throw Object.assign(new Error(r.error.message), r.error); return r.result; };

const dir = mkdtempSync(join(tmpdir(), 'nebula-o4-'));
const project = join(dir, 'project');
const svc = new BlenderService({ blender, dataDir: join(dir, 'data'), projectRoots: [project], allowGpu: true, test: true, idleMinutes: 0 });
const waitJob = async jobId => (await svc.jobStatus(jobId, 60000)).job;

try {
  await svc.startSession({ mode: 'background' });
  ok(await svc.sceneOp('objects', { action: 'create', type: 'monkey', name: 'Suzanne', size: 2 }, { mutating: true }));
  ok(await svc.sceneOp('mesh', { action: 'add_modifier', object: 'Suzanne', modifier: 'SUBSURF', settings: { levels: 2 } }, { mutating: true }));
  ok(await svc.sceneOp('objects', { action: 'create', type: 'camera', name: 'Cam', location: [0, -7, 1.5] }, { mutating: true }));
  ok(await svc.sceneOp('cameras_lights', { action: 'look_at', object: 'Cam', target: 'Suzanne' }, { mutating: true }));
  ok(await svc.sceneOp('objects', { action: 'create', type: 'light_sun', name: 'Sun', location: [3, -3, 5] }, { mutating: true }));
  ok(await svc.sceneOp('scene.settings', { activeCamera: 'Cam' }, { mutating: true }));

  // ---- CPU vs GPU Cycles stills (same scene, same samples)
  for (const device of ['CPU', 'GPU']) {
    const start = await svc.startJob({ kind: 'still', engine: 'CYCLES', device, samples: 64, width: 640, height: 360 });
    const job = await waitJob(start.result.job.jobId);
    evidence[device] = { state: job.state, device: job.result?.device, renderMs: job.result?.renderMs, error: job.error };
    if (device === 'CPU') check('Cycles CPU still', job.state === 'completed' && job.result.device === 'CPU', evidence.CPU);
    else check('Cycles GPU still on a real device', job.state === 'completed' && /^(OPTIX|CUDA|HIP|ONEAPI|METAL):/.test(job.result.device), evidence.GPU);
  }

  // ---- GPU refused without the host grant
  const noGrant = new BlenderService({ blender, dataDir: join(dir, 'nogpu'), projectRoots: [project], idleMinutes: 0 });
  try {
    await noGrant.startSession({ mode: 'background' });
    let code = null;
    try { await noGrant.startJob({ kind: 'still', device: 'GPU' }); } catch (e) { code = e.code; }
    check('GPU job refused without --allow-gpu', code === 'GPU_NOT_GRANTED', code);
  } finally { await noGrant.close(); }

  // ---- one worker at a time; workerActive covers the whole worker lifetime
  const a = (await svc.startJob({ kind: 'contact_sheet' })).result.job.jobId;
  const b = (await svc.startJob({ kind: 'contact_sheet' })).result.job.jobId;
  let overlap = false, sawActive = false;
  for (let i = 0; i < 600; i++) {
    const ja = svc.jobView(svc.jobs.get(a)), jb = svc.jobView(svc.jobs.get(b));
    if (ja.workerActive) sawActive = true;
    if (ja.workerActive && jb.workerActive) overlap = true;
    if (['preparing', 'running'].includes(jb.state) && ja.workerActive) overlap = true;
    if (jb.state === 'completed' && !jb.workerActive) break;
    await new Promise(r => setTimeout(r, 50));
  }
  const ja = await waitJob(a), jb = await waitJob(b);
  check('second render waits for the first worker to exit', sawActive && !overlap && ja.state === 'completed' && jb.state === 'completed' && !jb.workerActive, { overlap, sawActive, a: ja.state, b: jb.state });

  // ---- stop drains queued and active jobs
  const c = (await svc.startJob({ kind: 'animation', frameStart: 1, frameEnd: 40, width: 320, height: 180 })).result.job.jobId;
  const d = (await svc.startJob({ kind: 'contact_sheet' })).result.job.jobId;
  await new Promise(r => setTimeout(r, 1500));
  ok(await svc.sceneOp('file.save_copy', { path: 'keep.blend' }, { mutating: false }));
  await svc.explicitCheckpoint();
  const t0 = Date.now();
  await svc.stopSession({ discard: true });
  const jc = svc.jobView(svc.jobs.get(c)), jd = svc.jobView(svc.jobs.get(d));
  check('stop cancels queued and active jobs and waits for the worker', jc.state === 'cancelled' && jd.state === 'cancelled' && !jc.workerActive && svc.activeJob === null,
    { c: jc.state, d: jd.state, stopMs: Date.now() - t0 });
  evidence.stopDrainMs = Date.now() - t0;

  // ---- hung main thread: detected, refused, recovered from the checkpoint
  await svc.startSession({ mode: 'background' });
  ok(await svc.sceneOp('objects', { action: 'create', type: 'cube', name: 'Before Hang' }, { mutating: true }));
  const original = join(project, 'original.blend');
  ok(await svc.sceneOp('file.save_copy', { path: original }, { mutating: false }));
  const originalHash = sha(original);
  await svc.explicitCheckpoint();
  const pid = svc.status().pid;
  let hangCode = null, nextCode = null;
  const t1 = Date.now();
  try { await svc.bridgeCall(svc.session, 'test.hang', { seconds: 600 }, { timeoutMs: 1500 }); } catch (e) { hangCode = e.code; }
  try { await svc.sceneOp('scene.inspect', {}, { mutating: false }); } catch (e) { nextCode = e.code; }
  check('hung operation times out with an unknown outcome', hangCode === 'TIMEOUT', hangCode);
  check('calls after a hang are refused, not queued behind it', nextCode === 'SESSION_UNRESPONSIVE', nextCode);
  const rec = await svc.recover({ mode: 'background' });
  evidence.hangToRecoveredMs = Date.now() - t1;
  const scene = ok(await svc.sceneOp('scene.inspect', {}, { mutating: false }));
  let oldAlive = true;
  try { process.kill(pid, 0); } catch { oldAlive = false; }
  check('recover replaces the hung process from the checkpoint', rec.recovered === true && svc.status().pid !== pid && !oldAlive && scene.objects.some(o => o.name === 'Before Hang'),
    { recovered: rec.recovered, oldAlive, newPid: svc.status().pid, pid });
  check('original file unchanged through hang and recovery', sha(original) === originalHash);
} catch (e) {
  check('fatal', false, `${e.code ?? ''} ${e.stack}`);
} finally {
  await svc.close().catch(() => {});
}

const passed = results.filter(r => r.ok).length;
writeFileSync(join(outDir, 'o4-check.json'), JSON.stringify({ blender, at: new Date().toISOString(), passed, total: results.length, results, evidence }, null, 2));
console.log(`o4-check: ${passed === results.length ? 'PASS' : 'FAIL'} ${passed}/${results.length} ${JSON.stringify(evidence)}`);
rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
process.exit(passed === results.length ? 0 : 1);

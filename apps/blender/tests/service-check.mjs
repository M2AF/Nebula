// O2 acceptance: drive the real Blender service over stdio with the official MCP SDK client against the
// installed Blender (isolated profile, temporary data/project folders).
//
//   node apps/blender/tests/service-check.mjs [--blender <exe>] [--skip-gui]
//
// Evidence: %TEMP%/nebula-checks/blender/service-check.json (+ images). A GUI Blender window opens for the GUI part.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkDir } from '../../../check-output.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..', '..');
const outDir = checkDir('blender');
const service = join(repo, 'apps', 'blender', 'service', 'blender-service.mjs');
const argv = process.argv.slice(2);
const blender = argv.includes('--blender') ? argv[argv.indexOf('--blender') + 1] : 'C:/Program Files/Blender Foundation/Blender 5.0/blender.exe';
const skipGui = argv.includes('--skip-gui');

/** The official MCP SDK client, from this checkout or the main checkout that owns node_modules. */
export async function loadSdk() {
  for (const base of [repo, resolve(repo, '..', '..', '..')]) {
    try {
      const req = createRequire(join(base, 'package.json'));
      const client = await import(pathToFileURL(req.resolve('@modelcontextprotocol/sdk/client/index.js')));
      const stdio = await import(pathToFileURL(req.resolve('@modelcontextprotocol/sdk/client/stdio.js')));
      return { Client: client.Client, StdioClientTransport: stdio.StdioClientTransport };
    } catch { /* try next */ }
  }
  throw new Error('@modelcontextprotocol/sdk not found (run npm install in the main checkout).');
}

export async function connect({ dataDir, projectRoot, extra = [] }) {
  const { Client, StdioClientTransport } = await loadSdk();
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [service, '--data-dir', dataDir, '--blender', blender, '--project-root', projectRoot, '--idle-minutes', '0', ...extra], stderr: 'pipe' });
  const client = new Client({ name: 'nebula-blender-check', version: '1.0.0' });
  await client.connect(transport);
  const call = async (name, args = {}, timeout = 600000) => {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout, resetTimeoutOnProgress: true });
    const text = r.content.find(c => c.type === 'text')?.text;
    const payload = r.structuredContent ?? JSON.parse(text);
    return { ...payload, isError: !!r.isError, image: r.content.find(c => c.type === 'image') };
  };
  return { client, call, close: () => client.close() };
}

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const pngOk = b64 => { const b = Buffer.from(b64, 'base64'); return b.subarray(1, 4).toString() === 'PNG' ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length } : null; };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'nebula-blender-svc-'));
  const dataDir = join(work, 'data'), project = join(work, 'project');
  mkdirSync(project, { recursive: true });
  const checks = []; const timings = {};
  const check = (name, pass, detail) => { checks.push({ name, pass: !!pass, ...(detail === undefined ? {} : { detail }) }); if (!pass) console.log(`  FAIL ${name} ${JSON.stringify(detail ?? '').slice(0, 400)}`); };
  const time = async (label, fn) => { const t = Date.now(); const r = await fn(); timings[label] = Date.now() - t; return r; };
  const result = { blender, checks, timings };
  let A, B;
  try {
    A = await connect({ dataDir, projectRoot: project });
    const { tools } = await A.client.listTools();
    result.tools = tools.map(t => ({ name: t.name, class: t._meta?.nebula?.class }));
    check('tools/list via official SDK client', tools.length >= 30 && tools.every(t => t._meta?.nebula?.class), tools.length);
    const caps = await A.call('blender_capabilities');
    check('capabilities without session', caps.ok && caps.result.engine?.version === '5.0.1' && caps.result.session.state === 'none', caps.result?.engine);
    const noSession = await A.call('blender_scene_info');
    check('scene_info without session -> NO_SESSION', noSession.isError && noSession.error.code === 'NO_SESSION');
    const bad = await A.call('blender_objects', { action: 'create', bogus: 1 });
    check('schema rejects unknown argument', bad.isError && bad.error.code === 'BAD_ARGS', bad.error);

    const start = await time('startBackground', () => A.call('blender_session_start', { mode: 'background' }));
    check('start background session', start.ok && start.result.status.state === 'ready', start.result?.status);
    const pidBg = start.result.status.pid;

    const c1 = await A.call('blender_objects', { action: 'create', type: 'cube', name: 'Box', size: 1, location: [0, 0, 0.5], requestId: 'create-box' });
    const boxHandle = c1.result?.created?.handle;
    check('create object', c1.ok && /^o-/.test(boxHandle), c1.error);
    const c1dup = await A.call('blender_objects', { action: 'create', type: 'cube', name: 'Box', size: 1, location: [0, 0, 0.5], requestId: 'create-box' });
    const count1 = (await A.call('blender_scene_info')).result.objects.filter(o => o.name.startsWith('Box')).length;
    check('requestId replay does not act twice', c1dup.duplicate === true && count1 === 1, { duplicate: c1dup.duplicate, count1 });
    const mat = await A.call('blender_materials', { action: 'create', material: 'Red', baseColor: [0.8, 0.05, 0.05], roughness: 0.4, object: boxHandle });
    check('material create+assign', mat.ok && mat.result.material.principled.roughness === 0.4, mat.error);
    const mod = await A.call('blender_mesh', { action: 'add_modifier', object: boxHandle, modifier: 'BEVEL', settings: { width: 0.08, segments: 3 } });
    check('modifier add', mod.ok && mod.result.object.modifiers[0]?.type === 'BEVEL', mod.error);

    // Original file safety: save a stand-in user file, reopen it, edit, save elsewhere.
    const saveOrig = await A.call('blender_save', { path: 'original.blend' });
    const origHash = sha(join(project, 'original.blend'));
    check('save into project root', saveOrig.ok && existsSync(join(project, 'original.blend')), saveOrig.error);
    const outside = await A.call('blender_save', { path: join(work, 'outside.blend') });
    check('save outside granted folders denied', outside.isError && outside.error.code === 'PATH_DENIED' && !existsSync(join(work, 'outside.blend')), outside.error);
    const opened = await A.call('blender_open', { path: 'original.blend', discard: true });
    check('open .blend starts new epoch', opened.ok && opened.sceneEpoch > c1.sceneEpoch && opened.revision === 0, { epoch: opened.sceneEpoch, rev: opened.revision });
    const info = await A.call('blender_object_info', { object: boxHandle });
    check('handle survives save/open', info.ok && info.result.name === 'Box' && info.result.materials[0] === 'Red', info.error);
    await A.call('blender_objects', { action: 'transform', object: boxHandle, location: [1, 2, 0.5], rotation: [0, 0, 30] });

    // Render job with a real Blender image back to the agent.
    const job = await time('contactSheetJob', async () => {
      const j = await A.call('blender_render_start', { kind: 'contact_sheet' });
      return { start: j, done: await A.call('blender_job_status', { jobId: j.result.job.jobId, waitMs: 60000 }) };
    });
    const png = job.done.image && pngOk(job.done.image.data);
    check('contact sheet job returns image', job.done.ok && job.done.result.state === 'completed' && png?.width === 768 && png?.height === 576, { state: job.done.result?.state, error: job.done.result?.error, png });
    result.artifactExample = job.done.result?.artifacts?.[0];
    check('artifact shape', /^a-/.test(result.artifactExample?.handle) && result.artifactExample.sha256?.length === 64 && result.artifactExample.relPath?.startsWith('jobs/') && result.artifactExample.revision === job.start.revision, result.artifactExample);
    if (png) writeFileSync(join(outDir, 'service-contact-sheet.png'), Buffer.from(job.done.image.data, 'base64'));
    const cached = await A.call('blender_cached_preview');
    check('cached preview matches revision', cached.ok && cached.result.stale === false && !!cached.image, cached.result);

    // Cancel a running worker; the authoritative session must be unaffected.
    const anim = await A.call('blender_render_start', { kind: 'animation', frameStart: 1, frameEnd: 400, engine: 'CYCLES', samples: 64, width: 320, height: 240 });
    const animId = anim.result.job.jobId;
    let st; for (let i = 0; i < 300; i++) { st = await A.call('blender_job_status', { jobId: animId }); if (st.result.state === 'running' && st.result.progress?.done >= 1) break; await sleep(200); }
    const cancel = await time('cancelJob', () => A.call('blender_job_cancel', { jobId: animId }));
    const after = await A.call('blender_session_status');
    check('cancel running job', cancel.ok && cancel.result.job.state === 'cancelled' && cancel.result.cancelled, cancel.result?.job);
    check('session unaffected by cancel', after.result.state === 'ready' && after.result.pid === pidBg && after.result.jobs.length === 0, after.result);

    const exp = await A.call('blender_export', { path: 'exports/box.glb', format: 'glb', objects: [boxHandle] });
    check('export glb', exp.ok && exp.result.bytes > 500, exp.error);
    const py = await A.call('blender_python', { code: 'import bpy\nprint("hello")\nresult = {"objects": len(bpy.data.objects)}' });
    check('python returns result+stdout', py.ok && py.result.result.objects >= 1 && py.result.stdout.includes('hello'), py.error);
    const pyErr = await A.call('blender_python', { code: 'raise ValueError("boom")' });
    check('python error reported, revision bumped', pyErr.isError && pyErr.error.code === 'PYTHON_ERROR' && pyErr.revision === py.revision + 1, pyErr.error);
    const sc = await A.call('blender_viewport_capture');
    check('viewport capture refused headless', sc.isError && sc.error.code === 'CONTEXT_UNAVAILABLE', sc.error);

    // Two independent projects: B cannot see A's handles.
    B = await connect({ dataDir: join(work, 'dataB'), projectRoot: join(work, 'projectB') });
    await B.call('blender_session_start', { mode: 'background' });
    const cross = await B.call('blender_object_info', { object: boxHandle });
    check('second session cannot resolve first session handle', cross.isError && cross.error.code === 'NOT_FOUND', cross.error);
    const bStatus = await B.call('blender_session_status');
    check('sessions have distinct ids and processes', bStatus.result.sessionId !== start.result.status.sessionId && bStatus.result.pid !== pidBg);
    await B.call('blender_session_stop', { discard: true });
    await B.close(); B = null;

    if (!skipGui) {
      // Single-writer transfer to a GUI window.
      const tr = await time('transferToGui', () => A.call('blender_session_transfer', { mode: 'gui' }));
      await sleep(500);
      check('transfer to gui: old process gone, one writer', tr.ok && tr.result.status.mode === 'gui' && !alive(pidBg) && tr.result.status.pid !== pidBg, tr.error ?? tr.result?.status);
      const gInfo = await A.call('blender_object_info', { object: boxHandle });
      check('handle and edits survive transfer', gInfo.ok && gInfo.result.location.join() === '1,2,0.5' && Math.round(gInfo.result.rotationDegrees[2]) === 30, gInfo.result?.location);
      const vc = await A.call('blender_viewport_capture', { width: 640, height: 360 });
      const vpng = vc.image && pngOk(vc.image.data);
      check('viewport capture in gui', vc.ok && vpng?.width === 640, vc.error ?? vpng);
      if (vpng) writeFileSync(join(outDir, 'service-gui-viewport.png'), Buffer.from(vc.image.data, 'base64'));

      // A change made outside any request (what a user edit looks like) makes the next agent write stale.
      await A.call('blender_python', { code: `import bpy\nfrom nb_common import find_object\ndef later():\n    find_object("${boxHandle}").location = (0, 0, 3)\nbpy.app.timers.register(later, first_interval=0.3)\nresult = True` });
      await sleep(1500);
      const stale = await A.call('blender_objects', { action: 'transform', object: boxHandle, location: [5, 5, 5] });
      check('user GUI edit makes agent write STALE_REVISION', stale.isError && stale.error.code === 'STALE_REVISION' && stale.error.externalEdits >= 1, stale.error);
      const re = await A.call('blender_object_info', { object: boxHandle });
      const retry = await A.call('blender_objects', { action: 'transform', object: boxHandle, location: [1, 2, 0.5] });
      check('re-inspect then edit succeeds', re.result.location[2] === 3 && retry.ok, retry.error);
      await sleep(800);
      const quiet = await A.call('blender_objects', { action: 'transform', object: boxHandle, rotation: [0, 0, 45] });
      check('own edits are not counted as user edits', quiet.ok, quiet.error);

      // Sculpt needs the drawn viewport.
      const sph = await A.call('blender_objects', { action: 'create', type: 'uv_sphere', name: 'Clay', size: 2, location: [4, 0, 1] });
      await A.call('blender_mesh', { action: 'subdivide', object: 'Clay', cuts: 2 });
      await A.call('blender_cameras_lights', { action: 'frame_objects', object: 'Camera', objects: ['Clay'] });
      const sculpt = await A.call('blender_sculpt', { object: 'Clay', points: [[4, -1, 1.2], [4, -1, 0.8], [4.3, -0.95, 1.0]], radius: 80, strength: 0.8 });
      result.sculpt = sculpt.ok ? { verticesMoved: sculpt.result.verticesMoved, brush: sculpt.result.brush } : sculpt.error;
      check('sculpt stroke in gui moves vertices', sculpt.ok && sculpt.result.verticesMoved > 0 && sph.ok, result.sculpt);
    }

    // Crash recovery: checkpoint, change, kill the owned Blender, recover.
    await A.call('blender_objects', { action: 'transform', object: boxHandle, location: [1, 2, 0.5] });
    const cp = await A.call('blender_checkpoint');
    await A.call('blender_objects', { action: 'transform', object: boxHandle, location: [9, 9, 9] });
    const before = await A.call('blender_session_status');
    execFileSync('taskkill', ['/PID', String(before.result.pid), '/T', '/F'], { stdio: 'ignore' });
    await sleep(1500);
    const dead = await A.call('blender_scene_info');
    check('crash detected', dead.isError && dead.error.code === 'SESSION_EXITED', dead.error);
    const rec = await time('recover', () => A.call('blender_session_recover', { mode: 'background' }));
    const recInfo = await A.call('blender_object_info', { object: boxHandle });
    check('recover from checkpoint', rec.ok && rec.result.checkpoint === cp.result.checkpoint && recInfo.ok && recInfo.result.location.join() === '1,2,0.5', rec.error ?? recInfo.result?.location);

    await A.call('blender_objects', { action: 'transform', object: boxHandle, location: [1, 1, 1] });
    const dirtyStop2 = await A.call('blender_session_stop');
    check('stop refuses changes since checkpoint', dirtyStop2.isError && dirtyStop2.error.code === 'DIRTY', dirtyStop2.error);
    const finalPid = (await A.call('blender_session_status')).result.pid;
    const stop = await A.call('blender_session_stop', { discard: true });
    await sleep(500);
    check('stop with discard ends the owned process', stop.ok && stop.result.stopped && !alive(finalPid), stop.result);
    check('original file unchanged', sha(join(project, 'original.blend')) === origHash);
  } catch (e) {
    result.fatal = String(e.stack || e);
    console.log('fatal:', result.fatal);
  } finally {
    await B?.close().catch(() => {});
    await A?.close().catch(() => {});
    result.serviceLog = existsSync(join(dataDir, 'logs', 'service.log')) ? readFileSync(join(dataDir, 'logs', 'service.log'), 'utf8').split('\n').slice(-60) : [];
    result.passed = !result.fatal && checks.length > 0 && checks.every(c => c.pass);
    writeFileSync(join(outDir, 'service-check.json'), JSON.stringify(result, null, 2));
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  console.log(`service-check: ${result.passed ? 'PASS' : 'FAIL'} ${checks.filter(c => c.pass).length}/${checks.length} ${JSON.stringify(timings)}`);
  process.exitCode = result.passed ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

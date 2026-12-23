// Blender session authority: one writer per service, checkpoints, background <-> GUI transfer,
// recovery, worker render jobs and artifacts. Transport-agnostic; blender-service.mjs puts MCP on top.
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BridgeError, launchBridge, newId } from './bridge-link.mjs';
import { Artifacts, artifactView, readJson, validateBlender, writeJsonAtomic } from './support.mjs';

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const SLOW_OPS = { 'file.open': 600000, 'file.import': 600000, 'file.export': 600000, 'file.save_copy': 600000, python: 600000, 'render.still': 3600000, 'render.contact_sheet': 1800000 };
const FORCE_CHECKPOINT = new Set(['python', 'file.import', 'file.open', 'file.new']);
const KEEP_CHECKPOINTS = 8;

export class BlenderService {
  constructor({ dataDir, blender, projectRoots = [], allowGpu = false, idleMinutes = 10, test = false, log = () => {} }) {
    this.dataDir = resolve(dataDir);
    this.blenderPath = blender;
    this.projectRoots = (projectRoots.length ? projectRoots : [join(this.dataDir, 'projects')]).map(p => resolve(p));
    for (const dir of [this.dataDir, ...this.projectRoots]) mkdirSync(dir, { recursive: true });
    this.roots = [this.projectRoots[0], ...this.projectRoots.slice(1), this.dataDir];
    Object.assign(this, { allowGpu, idleMs: idleMinutes * 60000, test, log });
    this.artifacts = new Artifacts(this.dataDir);
    this.session = null;
    this.queue = Promise.resolve();
    this.receipts = new Map();
    this.jobsFile = join(this.dataDir, 'jobs', 'index.json');
    this.jobs = new Map(readJson(this.jobsFile, []).map(j => [j.jobId, TERMINAL.has(j.state) ? j : { ...j, state: 'interrupted', error: { code: 'SERVICE_RESTARTED', message: 'The service stopped while this job was active.' } }]));
    this.workers = new Map(); // jobId -> BridgeLink
    this.jobQueue = [];
    this.activeJob = null;
    this.closing = false;
    this.lastPreview = null;
    this.lastCaps = null;
    this.engine = null;
    this.idleTimer = null;
    this.persistJobs();
  }

  // ------------------------------------------------------------ serialization and receipts
  serialize(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  async idempotent(tool, requestId, fn) {
    if (!requestId) return fn();
    const key = `${tool}\u0000${requestId}`;
    if (this.receipts.has(key)) return { ...(await this.receipts.get(key)), duplicate: true };
    const p = fn();
    this.receipts.set(key, p);
    if (this.receipts.size > 1000) this.receipts.delete(this.receipts.keys().next().value);
    try { return await p; } catch (e) { this.receipts.delete(key); throw e; }
  }

  async engineInfo() {
    if (!this.engine) this.engine = await validateBlender(this.blenderPath);
    if (!this.engine.supported) throw new BridgeError('UNSUPPORTED_BLENDER', `Blender ${this.engine.version} is older than the supported 4.2.`);
    return this.engine;
  }

  // ------------------------------------------------------------ status
  status() {
    const s = this.session;
    return {
      state: s ? s.state : 'none', mode: s?.mode ?? null, sessionId: s?.id ?? null, owned: s ? true : null,
      pid: s?.link?.pid ?? null, sceneEpoch: s?.epoch ?? null, revision: s?.revision ?? null,
      projectFile: s?.projectFile ?? null, unsavedSinceCheckpoint: !!s?.dirty, externalEditsSeen: s?.externalEdits ?? 0,
      checkpoints: (s?.checkpoints || []).map(c => ({ relPath: c.relPath, sceneEpoch: c.epoch, revision: c.revision, at: c.at })),
      readyMs: s?.readyMs ?? null,
      jobs: [...this.jobs.values()].filter(j => !TERMINAL.has(j.state)).map(j => ({ jobId: j.jobId, kind: j.kind, state: j.state })),
      dataDir: this.dataDir, projectRoots: this.projectRoots,
    };
  }

  async capabilities() {
    let engine = null, engineError = null;
    try { engine = await this.engineInfo(); } catch (e) { engineError = { code: e.code, message: e.message }; }
    return { engine, engineError, protocol: 1, session: this.status(), live: this.lastCaps, gpuGranted: this.allowGpu,
      modes: { background: 'hidden Blender; scene edits, imports/exports, jobs', gui: 'Blender window shared with the user; adds sculpt and viewport capture' },
      domains: ['objects', 'mesh+modifiers', 'materials', 'nodes (shader/world/geometry/compositor)', 'animation', 'rigging', 'scene settings', 'cameras+lights', 'sculpt (gui)', 'import/export', 'render jobs', 'python'],
      notes: ['Object handles (o-...) survive renames, saves, transfers and recovery.', 'STALE_REVISION means the scene changed (possibly by the user): inspect again before editing.'] };
  }

  // ------------------------------------------------------------ session lifecycle
  async launch(mode, sessionId, epoch) {
    const engine = await this.engineInfo();
    const link = await launchBridge({ exe: engine.exe, mode, roots: this.roots, sessionId, epoch,
      profileDir: join(this.dataDir, 'blender-profile'), logFile: join(this.dataDir, 'logs', `blender-${sessionId}-${mode}.log`), test: this.test });
    this.lastCaps = link.hello.capabilities;
    return link;
  }

  attach(session, link) {
    session.link = link; session.mode = link.mode; session.state = 'ready'; session.readyMs = link.readyMs;
    session.epoch = link.epoch; session.revision = link.revision;
    link.exited.then(x => {
      if (session.link !== link || session.state === 'stopping' || session.state === 'transferring') return;
      session.state = x.code === 0 ? 'closed' : 'crashed';
      session.exit = x;
      this.log(`session ${session.id} ${session.state} (${x.code ?? x.signal})`);
    });
    this.touch();
  }

  requireSession() {
    const s = this.session;
    if (!s || s.state === 'stopped') throw new BridgeError('NO_SESSION', 'No Blender session is running. Call blender_session_start.');
    if (s.state === 'closed' || s.state === 'crashed') throw new BridgeError('SESSION_EXITED', `The Blender session ${s.state === 'closed' ? 'was closed' : 'crashed'}. Call blender_session_recover to continue from the last checkpoint.`, { state: s.state });
    if (s.link?.unresponsive) throw new BridgeError('SESSION_UNRESPONSIVE', 'Blender has not answered the last operation. Wait and check blender_session_status, or call blender_session_recover.');
    if (s.state !== 'ready') throw new BridgeError('SESSION_BUSY', `The session is ${s.state}.`);
    return s;
  }

  startSession({ mode = 'background', file, trustScripts = false }) {
    return this.serialize(async () => {
      const s = this.session;
      if (s && s.state === 'ready') {
        if (s.mode !== mode) throw new BridgeError('SESSION_RUNNING', `A ${s.mode} session is running; use blender_session_transfer.`);
        if (file) await this.bridgeCall(s, 'file.open', { path: file, discard: false, trustScripts }, { mutating: true });
        return { started: false, status: this.status() };
      }
      if (s && (s.state === 'closed' || s.state === 'crashed') && s.checkpoints.length && !s.acknowledged)
        throw new BridgeError('RECOVERABLE_SESSION', 'The previous session ended with recoverable work. Call blender_session_recover, or blender_session_stop with discard to start fresh.');
      const session = { id: newId('s'), state: 'starting', checkpoints: [], dirty: false, projectFile: null, externalEdits: 0, epoch: 0, revision: 0 };
      this.session = session;
      try {
        this.attach(session, await this.launch(mode, session.id, 1));
        if (file) {
          await this.bridgeCall(session, 'file.open', { path: file, discard: true, trustScripts }, { mutating: true, skipCheckpoint: true });
          session.projectFile = file; session.dirty = false;
        }
      } catch (e) { session.state = 'stopped'; throw e; }
      return { started: true, status: this.status() };
    });
  }

  stopSession({ discard = false } = {}) {
    return this.serialize(async () => {
      const s = this.session;
      if (!s || s.state === 'stopped') return { stopped: false, status: this.status() };
      if (s.state === 'ready') {
        if (s.dirty && !discard) throw new BridgeError('DIRTY', 'There are changes since the last checkpoint. Save or checkpoint, or pass discard.');
        if (s.dirty) await this.checkpoint(s).catch(() => {});
      }
      await this.drainJobs();
      s.state = 'stopping';
      const out = s.link ? await s.link.shutdown() : {};
      s.state = 'stopped'; s.acknowledged = true;
      return { stopped: true, killed: !!out.killed, status: this.status() };
    });
  }

  transfer({ mode }) {
    return this.serialize(async () => {
      const s = this.requireSession();
      if (s.mode === mode) return { transferred: false, status: this.status() };
      const cp = await this.checkpoint(s, { force: true });
      s.state = 'transferring';
      const old = await s.link.shutdown();
      try {
        this.attach(s, await this.launch(mode, s.id, s.epoch + 1));
      } catch (e) {
        s.state = 'crashed';
        throw new BridgeError('TRANSFER_FAILED', `Could not start the ${mode} session: ${e.message}. The scene is safe in checkpoint ${cp.relPath}; call blender_session_recover.`, { checkpoint: cp.relPath });
      }
      await this.bridgeCall(s, 'file.open', { path: cp.path, discard: true }, { mutating: true, skipCheckpoint: true });
      s.dirty = false;
      return { transferred: true, from: cp.mode, to: mode, checkpoint: cp.relPath, oldProcessKilled: !!old.killed, status: this.status() };
    });
  }

  recover({ mode } = {}) {
    return this.serialize(() => this.recoverInner(mode));
  }

  async recoverInner(mode) {
    const s = this.session;
    if (!s || !s.checkpoints.length) throw new BridgeError('NOTHING_TO_RECOVER', 'There is no checkpoint to recover from.');
    if (s.state === 'ready' && !s.link?.unresponsive) throw new BridgeError('SESSION_RUNNING', 'The session is running; recovery is not needed.');
    if (s.link?.alive) await s.link.kill(); // only ever an owned, unresponsive process
    const cp = s.checkpoints[s.checkpoints.length - 1];
    s.state = 'starting';
    try {
      this.attach(s, await this.launch(mode || s.mode, s.id, s.epoch + 1));
    } catch (e) { s.state = 'crashed'; throw e; }
    try {
      const restored = await this.bridgeCall(s, 'file.open', { path: cp.path, discard: true }, { mutating: true, skipCheckpoint: true });
      if (!restored.ok) throw new BridgeError(restored.error.code, restored.error.message, restored.error);
    } catch (error) {
      if (s.link?.alive) await s.link.kill();
      s.state = 'crashed';
      throw error;
    }
    s.dirty = false;
    const resumed = !!s.idleStopped;
    s.idleStopped = false;
    return { recovered: true, resumedAfterIdleStop: resumed, checkpoint: cp.relPath, recoveredRevision: { sceneEpoch: cp.epoch, revision: cp.revision },
      note: resumed ? 'The idle session was checkpointed before stopping; nothing was lost.' : 'Changes made after this checkpoint are lost.', status: this.status() };
  }

  /** Requires a live session; transparently resumes a background session that was idle-stopped clean. */
  async liveSession() {
    const s = this.session;
    if (s && s.state === 'closed' && s.idleStopped) await this.recoverInner('background');
    return this.requireSession();
  }

  // ------------------------------------------------------------ bridge calls and checkpoints
  async bridgeCall(s, operation, args, { mutating = false, skipCheckpoint = false, requestId, timeoutMs } = {}) {
    if (mutating && !skipCheckpoint) await this.maybeCheckpoint(s, operation);
    const res = await s.link.call(operation, args, { sceneEpoch: s.epoch, expectedRevision: s.revision, requestId,
      timeoutMs: timeoutMs ?? SLOW_OPS[operation] ?? 120000 });
    this.touch();
    if (res.ok || !String(res.error?.code).startsWith('STALE')) {
      if (res.revision > s.revision && res.sceneEpoch === s.epoch && !mutating) s.externalEdits += res.revision - s.revision;
      s.epoch = res.sceneEpoch; s.revision = res.revision;
    }
    if (mutating && (res.ok || operation === 'python')) s.dirty = true;
    return res;
  }

  async sync(s) { return this.bridgeCall(s, 'ping', {}); }

  async maybeCheckpoint(s, operation) {
    const last = s.checkpoints[s.checkpoints.length - 1];
    const due = !last || FORCE_CHECKPOINT.has(operation)
      || (s.dirty && (Date.now() - last.time > 15000 || s.revision - last.revision >= 10 || last.epoch !== s.epoch));
    if (due && !(last && last.epoch === s.epoch && last.revision === s.revision)) await this.checkpoint(s);
  }

  async checkpoint(s, { force = false } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.sync(s);
      const last = s.checkpoints[s.checkpoints.length - 1];
      if (!force && last && last.epoch === s.epoch && last.revision === s.revision) return last;
      const dir = join(this.dataDir, 'sessions', s.id, 'checkpoints');
      const name = `cp-${s.epoch}-${s.revision}-${Date.now()}.blend`;
      const res = await s.link.call('file.save_copy', { path: join(dir, name), overwrite: true },
        { sceneEpoch: s.epoch, expectedRevision: s.revision, timeoutMs: SLOW_OPS['file.save_copy'] });
      if (!res.ok && String(res.error.code).startsWith('STALE')) continue; // the user edited in between: sync and retry
      if (!res.ok) throw new BridgeError(res.error.code, `Checkpoint failed: ${res.error.message}`);
      const cp = { path: res.result.path, relPath: `sessions/${s.id}/checkpoints/${name}`, epoch: s.epoch, revision: s.revision,
        mode: s.mode, at: new Date().toISOString(), time: Date.now(), bytes: res.result.bytes };
      s.checkpoints.push(cp);
      s.dirty = false;
      while (s.checkpoints.length > KEEP_CHECKPOINTS) rmSync(s.checkpoints.shift().path, { force: true });
      return cp;
    }
    throw new BridgeError('CHECKPOINT_CONFLICT', 'The scene kept changing while checkpointing; try again.');
  }

  /** Run a scene operation in the authoritative session (serialized; one writer). */
  sceneOp(operation, args, { mutating, requestId } = {}) {
    return this.serialize(async () => {
      const s = await this.liveSession();
      const res = await this.bridgeCall(s, operation, args, { mutating, requestId });
      return this.envelope(s, res);
    });
  }

  explicitCheckpoint() {
    return this.serialize(async () => {
      const s = await this.liveSession();
      const cp = await this.checkpoint(s, { force: true });
      return { ok: true, sessionId: s.id, sceneEpoch: s.epoch, revision: s.revision, result: { checkpoint: cp.relPath, bytes: cp.bytes } };
    });
  }

  envelope(s, res, extra = {}) {
    const base = { ok: res.ok, sessionId: s.id, sceneEpoch: res.sceneEpoch, revision: res.revision, ...(res.duplicate ? { duplicate: true } : {}) };
    return res.ok ? { ...base, result: res.result, elapsedMs: res.elapsedMs, ...extra } : { ...base, error: res.error };
  }

  async viewportCapture(args) {
    return this.serialize(async () => {
      const s = await this.liveSession();
      const dir = join(this.dataDir, 'jobs', newId('v'));
      const res = await this.bridgeCall(s, 'viewport.capture', { ...args, path: join(dir, 'viewport.png') });
      if (!res.ok) return this.envelope(s, res);
      const art = this.artifacts.register(res.result.path, { kind: 'viewport-capture', mime: 'image/png', sessionId: s.id, sceneEpoch: res.sceneEpoch, revision: res.revision });
      this.lastPreview = art;
      return this.envelope(s, res, { artifacts: [artifactView(art)], image: art.handle });
    });
  }

  // ------------------------------------------------------------ jobs
  persistJobs() {
    const list = [...this.jobs.values()].slice(-300);
    writeJsonAtomic(this.jobsFile, list);
  }

  jobView(j) {
    return { jobId: j.jobId, kind: j.kind, state: j.state, sessionId: j.sessionId, sceneEpoch: j.sceneEpoch, revision: j.revision,
      createdAt: j.createdAt, startedAt: j.startedAt ?? null, finishedAt: j.finishedAt ?? null, progress: j.progress ?? null, workerActive: this.activeJob?.jobId === j.jobId,
      artifacts: (j.artifacts || []).map(h => artifactView(this.artifacts.get(h))).filter(Boolean), error: j.error ?? null, result: j.result ?? null };
  }

  startJob(args) {
    return this.serialize(async () => {
      if (this.closing) throw new BridgeError('SESSION_BUSY', 'The Blender service is shutting down.');
      const s = await this.liveSession();
      if (args.device === 'GPU' && !this.allowGpu) throw new BridgeError('GPU_NOT_GRANTED', 'GPU rendering needs a host GPU grant; use device CPU.');
      if (args.kind === 'animation' && !(Number.isInteger(args.frameStart) && Number.isInteger(args.frameEnd) && args.frameEnd >= args.frameStart))
        throw new BridgeError('BAD_ARGS', 'animation needs frameStart <= frameEnd.');
      if (args.kind === 'animation' && Math.floor((args.frameEnd - args.frameStart) / (args.frameStep || 1)) + 1 > 1000)
        throw new BridgeError('BAD_ARGS', 'At most 1000 frames per animation job.');
      const jobId = newId('j');
      const dir = join(this.dataDir, 'jobs', jobId);
      await this.sync(s);
      const snap = await s.link.call('file.save_copy', { path: join(dir, 'snapshot.blend'), overwrite: true },
        { sceneEpoch: s.epoch, expectedRevision: s.revision, timeoutMs: SLOW_OPS['file.save_copy'] });
      if (!snap.ok) throw new BridgeError(snap.error.code, `Could not snapshot the scene: ${snap.error.message}`);
      const job = { jobId, kind: args.kind, args, state: 'queued', sessionId: s.id, sceneEpoch: s.epoch, revision: s.revision,
        createdAt: new Date().toISOString(), dir, snapshot: snap.result.path, artifacts: [] };
      this.jobs.set(jobId, job); this.persistJobs();
      this.jobQueue.push(jobId);
      this.pumpJobs();
      return { ok: true, sessionId: s.id, sceneEpoch: s.epoch, revision: s.revision, result: { job: this.jobView(job) } };
    });
  }

  pumpJobs() {
    if (this.activeJob || this.closing) return;
    while (this.jobQueue.length) {
      const job = this.jobs.get(this.jobQueue.shift());
      if (!job || job.state !== 'queued') continue;
      const active = { jobId: job.jobId };
      this.activeJob = active;
      active.done = this.runJob(job).finally(() => {
        this.workers.delete(job.jobId);
        this.activeJob = null;
        this.persistJobs();
        this.pumpJobs();
      });
      return;
    }
  }

  async drainJobs() {
    const queued = this.jobQueue.splice(0);
    for (const jobId of queued) await this.cancelJob(jobId);
    const active = this.activeJob;
    if (active) {
      await this.cancelJob(active.jobId);
      await active.done;
    }
  }

  async runJob(job) {
    const set = patch => { Object.assign(job, patch); this.persistJobs(); };
    set({ state: 'preparing', startedAt: new Date().toISOString() });
    let link;
    try {
      const engine = await this.engineInfo();
      link = await launchBridge({ exe: engine.exe, mode: 'background', roots: this.roots, sessionId: `w-${job.jobId}`, epoch: 1,
        profileDir: join(this.dataDir, 'blender-profile'), logFile: join(job.dir, 'worker.log'), test: this.test });
      if (job.state === 'cancelling') throw new BridgeError('CANCELLED', 'Cancelled.');
      this.workers.set(job.jobId, link);
      const call = async (op, args, timeoutMs) => {
        const res = await link.call(op, args, { sceneEpoch: link.epoch, expectedRevision: link.revision, timeoutMs: timeoutMs ?? SLOW_OPS[op] });
        if (!res.ok) throw new BridgeError(res.error.code, res.error.message, res.error);
        return res.result;
      };
      await call('file.open', { path: job.snapshot, discard: true });
      set({ state: 'running' });
      const a = job.args;
      const common = { engine: a.engine, device: a.device || 'CPU', samples: a.samples };
      const register = (file, kind, meta) => this.artifacts.register(file, { kind, mime: 'image/png', jobId: job.jobId, sessionId: job.sessionId, sceneEpoch: job.sceneEpoch, revision: job.revision, meta });
      let preview;
      if (a.kind === 'contact_sheet') {
        const r = await call('render.contact_sheet', { ...common, engine: a.engine || 'BLENDER_WORKBENCH', path: join(job.dir, 'contact-sheet.png'), views: a.views, objects: a.objects });
        preview = register(r.path, 'contact-sheet', { views: r.views, layout: r.layout, engine: r.engine, renderMs: r.renderMs });
        job.result = { views: r.views, layout: r.layout, tile: r.tile, boundsMin: r.boundsMin, boundsMax: r.boundsMax };
      } else if (a.kind === 'still') {
        const r = await call('render.still', { ...common, engine: a.engine || 'CYCLES', path: join(job.dir, 'still.png'), width: a.width, height: a.height, camera: a.camera, frame: a.frame });
        preview = register(r.path, 'render', { engine: r.engine, device: r.device, width: r.width, height: r.height, frame: r.frame, camera: r.camera, renderMs: r.renderMs });
        job.result = { engine: r.engine, device: r.device, frame: r.frame, camera: r.camera, renderMs: r.renderMs };
      } else {
        const frames = [];
        const step = a.frameStep || 1;
        const total = Math.floor((a.frameEnd - a.frameStart) / step) + 1;
        for (let f = a.frameStart, i = 0; f <= a.frameEnd; f += step, i++) {
          if (job.state === 'cancelling') throw new BridgeError('CANCELLED', 'Cancelled.');
          set({ progress: { done: i, total, frame: f } });
          const r = await call('render.still', { ...common, engine: a.engine || 'BLENDER_WORKBENCH', path: join(job.dir, 'frames', `frame-${String(f).padStart(5, '0')}.png`), width: a.width || 480, height: a.height || 270, camera: a.camera, frame: f });
          frames.push(r.path);
          job.artifacts.push(register(r.path, 'frame', { frame: f, renderMs: r.renderMs }).handle);
        }
        set({ progress: { done: total, total } });
        const pick = frames.length <= 8 ? frames : Array.from({ length: 8 }, (_, k) => frames[Math.round(k * (frames.length - 1) / 7)]);
        const sheet = await call('image.tile', { paths: pick, path: join(job.dir, 'filmstrip.png'), columns: Math.min(4, pick.length), tileWidth: 320 });
        preview = register(sheet.path, 'filmstrip', { frames: pick.length });
        job.result = { frames: frames.length, frameStart: a.frameStart, frameEnd: a.frameEnd, step };
      }
      if (preview) { job.artifacts.push(preview.handle); job.preview = preview.handle; this.lastPreview = preview; }
      set({ state: 'completed', finishedAt: new Date().toISOString() });
    } catch (e) {
      if (job.state === 'cancelling' || e.code === 'CANCELLED') set({ state: 'cancelled', finishedAt: new Date().toISOString() });
      else set({ state: 'failed', finishedAt: new Date().toISOString(), error: { code: e.code || 'FAILED', message: e.message } });
    } finally {
      if (link) await (job.state === 'cancelled' ? link.kill() : link.shutdown(10000));
    }
  }

  async cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) throw new BridgeError('NOT_FOUND', `No job ${jobId}.`);
    if (TERMINAL.has(job.state)) return { job: this.jobView(job), cancelled: false };
    if (job.state === 'queued') { job.state = 'cancelled'; job.finishedAt = new Date().toISOString(); this.persistJobs(); return { job: this.jobView(job), cancelled: true }; }
    job.state = 'cancelling';
    const link = this.workers.get(jobId);
    if (link) await link.kill(); // owned worker process only
    const deadline = Date.now() + 15000;
    while (!TERMINAL.has(job.state) && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
    return { job: this.jobView(job), cancelled: job.state === 'cancelled' };
  }

  async jobStatus(jobId, waitMs = 0) {
    const job = this.jobs.get(jobId);
    if (!job) throw new BridgeError('NOT_FOUND', `No job ${jobId}.`);
    const deadline = Date.now() + Math.min(waitMs, 60000);
    while ((!TERMINAL.has(job.state) || this.activeJob?.jobId === jobId) && Date.now() < deadline) await new Promise(r => setTimeout(r, 100));
    return { job: this.jobView(job), image: job.state === 'completed' ? job.preview : null };
  }

  cachedPreview() {
    const a = this.lastPreview && this.artifacts.get(this.lastPreview.handle);
    if (!a) throw new BridgeError('NO_PREVIEW', 'No preview exists yet; start a contact_sheet render job.');
    const s = this.session;
    const stale = !s || a.sceneEpoch !== s.epoch || a.revision !== s.revision;
    return { artifact: artifactView(a), stale, current: s ? { sceneEpoch: s.epoch, revision: s.revision } : null, image: a.handle };
  }

  // ------------------------------------------------------------ idle stop and shutdown
  touch() {
    clearTimeout(this.idleTimer);
    if (!this.idleMs) return;
    this.idleTimer = setTimeout(() => this.idleStop(), this.idleMs);
    this.idleTimer.unref?.();
  }

  async idleStop() {
    const s = this.session;
    if (!s || s.state !== 'ready' || s.mode !== 'background' || this.activeJob || this.jobQueue.length) return;
    await this.serialize(async () => {
      if (s.dirty) await this.checkpoint(s);
      s.state = 'stopping';
      await s.link.shutdown();
      s.state = 'closed'; // recoverable: the next tool call says to recover, or recover() restarts it
      s.idleStopped = true;
      this.log(`idle stop of ${s.id}`);
    }).catch(e => this.log(`idle stop failed: ${e.message}`));
  }

  async close() {
    clearTimeout(this.idleTimer);
    this.closing = true;
    await this.drainJobs().catch(e => this.log(`job cleanup failed: ${e.message}`));
    const s = this.session;
    if (s?.link?.alive) {
      if (s.state === 'ready' && s.dirty) await this.checkpoint(s).catch(() => {});
      s.state = 'stopping';
      await s.link.shutdown(10000);
      s.state = 'stopped';
    }
  }
}


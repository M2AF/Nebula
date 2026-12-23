// Manages the isolated, CPU-only Kokoro-82M neural TTS runtime inside %APPDATA%\Gemma Harness\runtime\kokoro-tts\.
// Installs kokoro-js + downloads ONNX weights on demand (never bloats app.asar, uses 0 GPU VRAM).
import { spawn } from 'node:child_process';
import { access, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KOKORO_MODEL_ID, KOKORO_PACKAGE, KOKORO_VERSION, KOKORO_VOICES, normalizeKokoroVoice, normalizeTtsQuality, normalizeTtsSpeed } from './tts-catalog.mjs';

const exists = path => access(path).then(() => true, () => false);
const IDLE_STOP_MS = 10 * 60 * 1000;

async function dirSize(dir) {
  let total = 0;
  let items;
  try { items = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const item of items) {
    const full = join(dir, item.name);
    if (item.isDirectory()) total += await dirSize(full);
    else if (item.isFile()) {
      try { total += (await stat(full)).size; } catch {}
    }
  }
  return total;
}

function runCommand(command, args, { cwd, env = {}, signal, timeout = 300000 } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const isWinBatch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command);
    const execFile = isWinBatch ? (process.env.ComSpec || 'cmd.exe') : command;
    const execArgs = isWinBatch ? ['/d', '/c', command, ...args] : args;
    const child = spawn(execFile, execArgs, {
      cwd,
      windowsHide: true,
      shell: false,
      env: { ...process.env, ...env }
    });
    let stdout = '';
    let stderr = '';
    let stopped = null;
    const stop = reason => {
      if (stopped) return;
      stopped = reason;
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore' });
        killer.on('error', () => child.kill());
      } else {
        child.kill();
      }
    };
    const onAbort = () => stop(signal.reason || new Error('Download cancelled.'));
    const timer = setTimeout(() => stop(new Error('TTS runtime installation timed out.')), timeout);
    signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    child.stdout?.on('data', b => { stdout = (stdout + b).slice(-32000); });
    child.stderr?.on('data', b => { stderr = (stderr + b).slice(-16000); });
    child.on('error', err => { cleanup(); reject(err); });
    child.on('close', code => {
      cleanup();
      if (stopped) reject(stopped);
      else if (code === 0) resolve(stdout);
      else reject(new Error((stderr || stdout || `Command exited with code ${code}`).trim()));
    });
    if (signal?.aborted) onAbort();
  });
}

function modelFileFor(dtype) {
  return dtype === 'q8' ? 'model_quantized.onnx' : 'model.onnx';
}

export class KokoroRuntime {
  constructor({ folder, nodeExec = process.execPath, nodeEnv = { ELECTRON_RUN_AS_NODE: '1' }, workerSource = new URL('./kokoro-worker.mjs', import.meta.url), npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm', run = runCommand, onProgress = () => {} } = {}) {
    this.folder = folder;
    this.nodeExec = nodeExec;
    this.nodeEnv = nodeEnv;
    this.workerSource = workerSource;
    this.npmCommand = npmCommand;
    this.run = run;
    this.onProgress = onProgress;

    this.worker = null;
    this.workerReady = null;
    this.stoppingWorker = null;
    this.pending = new Map();
    this.nextId = 1;
    this.idleTimer = null;
    this.installing = null;
    this.installAbort = null;
    this.activeProgress = null;
    this.lastError = '';
  }

  get pkgMarker() { return join(this.folder, 'ready-pkg-' + KOKORO_VERSION); }
  get workerScript() { return join(this.folder, 'kokoro-worker.mjs'); }
  get modelsDir() { return join(this.folder, 'models'); }

  modelPath(dtype = 'fp32') {
    const clean = normalizeTtsQuality(dtype);
    return join(this.modelsDir, ...KOKORO_MODEL_ID.split('/'), 'onnx', modelFileFor(clean));
  }

  async hasPackage() {
    return (await exists(this.pkgMarker)) && (await exists(join(this.folder, 'node_modules', 'kokoro-js', 'dist', 'kokoro.js')));
  }

  async hasModel(dtype = 'fp32') {
    return exists(this.modelPath(dtype));
  }

  async status(dtype = 'fp32') {
    const cleanDtype = normalizeTtsQuality(dtype);
    const pkgInstalled = await this.hasPackage();
    const fp32Ready = await this.hasModel('fp32');
    const q8Ready = await this.hasModel('q8');
    const modelReady = cleanDtype === 'q8' ? q8Ready : fp32Ready;
    const anyModelReady = fp32Ready || q8Ready;
    const diskBytes = (await exists(this.folder)) ? await dirSize(this.folder) : 0;
    return {
      installed: pkgInstalled && anyModelReady,
      packageInstalled: pkgInstalled,
      modelReady,
      fp32Ready,
      q8Ready,
      dtype: cleanDtype,
      running: Boolean(this.worker),
      installing: Boolean(this.installing),
      progress: this.activeProgress,
      diskBytes,
      folder: this.folder,
      error: this.lastError,
      voices: KOKORO_VOICES
    };
  }

  emitProgress(info) {
    this.activeProgress = info;
    try { this.onProgress(info); } catch {}
  }

  touchIdle() {
    clearTimeout(this.idleTimer);
    if (!this.worker) return;
    this.idleTimer = setTimeout(() => { void this.stopWorker(); }, IDLE_STOP_MS);
  }

  async syncWorkerScript() {
    await mkdir(this.folder, { recursive: true });
    const source = await readFile(this.workerSource, 'utf8');
    await writeFile(this.workerScript, source, 'utf8');
  }

  ensureWorker() {
    if (this.worker && this.workerReady) return this.workerReady;
    // Concurrent requests (read-aloud prefetch, several readers) share one startup: checking `this.worker` before the
    // await below let each caller spawn its own worker, loading the model several times and orphaning all but one.
    this.workerStarting ??= this.startWorker().finally(() => { this.workerStarting = null; });
    return this.workerStarting;
  }

  async startWorker() {
    await this.syncWorkerScript();
    const child = spawn(this.nodeExec, [this.workerScript], {
      cwd: tmpdir(),
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.nodeEnv, NEBULA_TTS_DIR: this.folder }
    });
    this.worker = child;
    let stderr = '';
    child.stderr?.on('data', b => { stderr = (stderr + b).slice(-8000); });

    const ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Kokoro TTS worker did not start in time.')), 20000);
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on('line', line => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.event === 'ready') {
          clearTimeout(timeout);
          resolve();
          return;
        }
        if (msg.event === 'progress') {
          const pct = Number.isFinite(msg.progress)
            ? msg.progress
            : (msg.total > 0 ? Math.min(100, Math.round((msg.loaded / msg.total) * 100)) : null);
          this.emitProgress({
            stage: 'model',
            status: msg.status,
            file: msg.file || '',
            loaded: msg.loaded || 0,
            total: msg.total || 0,
            percent: pct,
            message: pct !== null
              ? `Downloading Kokoro-82M voice model… ${pct}%`
              : 'Loading Kokoro-82M neural voice…'
          });
          return;
        }
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.ok) entry.resolve(msg);
        else entry.reject(new Error(msg.error || 'Kokoro synthesis failed.'));
      });

      child.on('error', err => {
        clearTimeout(timeout);
        this.failWorker(err);
        reject(err);
      });
      child.on('close', code => {
        clearTimeout(timeout);
        const err = new Error(stderr.trim() || `Kokoro TTS worker exited (${code ?? 'closed'}).`);
        this.failWorker(err);
        reject(err);
      });
    });

    this.workerReady = ready;
    await ready;
    this.touchIdle();
    return ready;
  }

  failWorker(error) {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.worker = null;
    this.workerReady = null;
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
  }

  async stopWorker() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const child = this.worker;
    if (!child) return this.stoppingWorker || undefined;
    this.worker = null;
    this.workerReady = null;
    for (const entry of this.pending.values()) entry.reject(new Error('TTS worker stopped.'));
    this.pending.clear();
    const wait = new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(() => {
        try { child.kill(); } catch {}
        setTimeout(done, 250);
      }, 1500);
      child.once('close', done);
      try { child.stdin?.write(JSON.stringify({ id: 0, op: 'shutdown' }) + '\n'); } catch {
        try { child.kill(); } catch {}
      }
    }).finally(() => {
      if (this.stoppingWorker === wait) this.stoppingWorker = null;
    });
    this.stoppingWorker = wait;
    return wait;
  }

  async request(payload, { signal, timeout = 120000 } = {}) {
    signal?.throwIfAborted();
    await this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Kokoro TTS timed out.'));
      }, timeout);
      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(signal.reason || new Error('Speech cancelled.'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); this.touchIdle(); resolve(value); },
        reject: err => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(err); }
      });
      try {
        this.worker.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
      } catch (err) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async install({ dtype = 'fp32' } = {}) {
    const cleanDtype = normalizeTtsQuality(dtype);
    if (this.installing) return this.installing;
    const controller = new AbortController();
    this.installAbort = controller;
    this.lastError = '';

    this.installing = (async () => {
      await mkdir(this.folder, { recursive: true });
      if (!(await this.hasPackage())) {
        this.emitProgress({ stage: 'runtime', percent: 10, message: 'Installing Kokoro-82M CPU runtime (first time only)…' });
        const installArgs = ['install', '--prefix', this.folder, '--no-audit', '--no-fund', '--omit=dev', KOKORO_PACKAGE];
        let usedNodeNpm = false;
        if (process.platform === 'win32' && this.run === runCommand && /^npm(?:\.cmd)?$/i.test(this.npmCommand)) {
          const candidates = [
            join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
            join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
            ...(process.env.APPDATA ? [join(process.env.APPDATA, 'npm', 'node_modules', 'npm', 'bin', 'npm-cli.js')] : [])
          ];
          for (const npmCli of candidates) {
            if (await exists(npmCli)) {
              await this.run(this.nodeExec, [npmCli, ...installArgs], {
                cwd: this.folder,
                env: this.nodeEnv,
                signal: controller.signal,
                timeout: 300000
              });
              usedNodeNpm = true;
              break;
            }
          }
        }
        if (!usedNodeNpm) {
          await this.run(this.npmCommand, installArgs, {
            cwd: this.folder,
            signal: controller.signal,
            timeout: 300000
          });
        }
        await writeFile(this.pkgMarker, KOKORO_VERSION, 'utf8');
      }
      this.emitProgress({ stage: 'model', percent: 0, message: `Downloading Kokoro-82M (${cleanDtype}) voice model…` });
      await this.request({ op: 'prepare', dtype: cleanDtype }, { signal: controller.signal, timeout: 600000 });
      this.emitProgress({ stage: 'done', percent: 100, message: 'Kokoro-82M neural voice ready.' });
      return this.status(cleanDtype);
    })().catch(error => {
      this.lastError = String(error?.message || error);
      this.emitProgress({ stage: 'error', percent: 0, message: this.lastError });
      throw error;
    }).finally(() => {
      this.installing = null;
      this.installAbort = null;
      this.activeProgress = null;
    });
    return this.installing;
  }

  cancelInstall() {
    this.installAbort?.abort(new Error('Kokoro download cancelled.'));
    void this.stopWorker();
    return true;
  }

  async uninstall() {
    this.cancelInstall();
    await this.stopWorker();
    await rm(this.folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
    this.lastError = '';
    return this.status();
  }

  async synthesize({ text, voice = 'af_heart', speed = 1.0, dtype = 'fp32', signal } = {}) {
    const cleanText = String(text || '').trim();
    if (!cleanText) throw new Error('Nothing to speak.');
    const cleanVoice = normalizeKokoroVoice(voice);
    const cleanSpeed = normalizeTtsSpeed(speed);
    const cleanDtype = normalizeTtsQuality(dtype);

    if (!(await this.hasPackage())) {
      throw new Error('Kokoro-82M is not installed yet. Download it in Settings → Images & voice.');
    }
    // If requested quality isn't downloaded yet, fall back to whichever Kokoro model IS on disk
    let chosenDtype = cleanDtype;
    if (!(await this.hasModel(chosenDtype))) {
      const alt = chosenDtype === 'fp32' ? 'q8' : 'fp32';
      if (await this.hasModel(alt)) chosenDtype = alt;
      else throw new Error('Kokoro-82M voice model is not downloaded yet. Download it in Settings → Images & voice.');
    }

    const res = await this.request({
      op: 'synthesize',
      text: cleanText,
      voice: cleanVoice,
      speed: cleanSpeed,
      dtype: chosenDtype
    }, { signal, timeout: 120000 });

    return {
      wavBase64: res.wavBase64,
      sampleRate: res.sampleRate,
      durationSeconds: res.durationSeconds,
      voice: cleanVoice,
      dtype: chosenDtype
    };
  }

  async close() {
    this.cancelInstall();
    await this.stopWorker();
  }
}

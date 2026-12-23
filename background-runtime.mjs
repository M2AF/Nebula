// Separate CPU-only runtime: never installs into ComfyUI or changes its workflows/models.
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const version = '2.0.88';
const exists = path => access(path).then(() => true, () => false);

export function backgroundProcess(command, args, { signal, timeout = 240000, env = {} } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false,
      env: { ...process.env, ...env } });
    let stdout = '', stderr = '';
    let stopped;
    // Windows venv Python launches a child interpreter: stopping only its launcher leaves the job running.
    const stop = reason => {
      if (stopped) return;
      stopped = reason;
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore' });
        killer.on('error', () => child.kill());
      } else child.kill();
    };
    const abort = () => stop(signal.reason || new Error('Background task cancelled.'));
    const timer = setTimeout(() => stop(new Error('Background task timed out. Original image preserved.')), timeout);
    signal?.addEventListener('abort', abort, { once: true });
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    child.stdout.on('data', bytes => { stdout = (stdout + bytes).slice(-64000); });
    child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-16000); });
    child.on('error', error => { cleanup(); reject(error); });
    child.on('close', (code, killed) => {
      cleanup();
      if (stopped) reject(stopped);
      else if (code === 0) resolve(stdout.trim());
      else { const error = new Error((stderr || stdout || 'Background worker stopped: ' + (killed || code)).trim());error.stdout=stdout;error.stderr=stderr;reject(error); }
    });
    if (signal?.aborted) abort();
  });
}

export class BackgroundRuntime {
  constructor({ folder, python = async () => 'python', run = backgroundProcess, onStatus = () => {} }) {
    this.folder = folder;
    this.findPython = python;
    this.run = run;
    this.onStatus = onStatus;
    this.preparing = null;
  }

  async prepare(signal, onStatus = this.onStatus) {
    if (this.preparing) return this.preparing;
    this.preparing = this.install(signal, onStatus).catch(error => { this.preparing = null; throw error; });
    return this.preparing;
  }

  async install(signal, onStatus = this.onStatus) {
    await mkdir(this.folder, { recursive: true });
    const venv = join(this.folder, 'venv');
    const python = join(venv, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
    const ready = join(this.folder, 'ready-' + version);
    if (!(await exists(python))) {
      onStatus('Preparing the separate background-removal runtime…');
      const base = await this.findPython();
      await this.run(base, ['-m', 'venv', venv], { signal });
    }
    if (!(await exists(ready))) {
      onStatus('Installing CPU background removal and alpha matting (first use only)…');
      await this.run(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--only-binary=:all:', 'rembg[cpu]==' + version],
        { signal, timeout: 600000 });
      await this.run(python, ['-c', 'import rembg, onnxruntime, PIL'], { signal });
      await writeFile(ready, version);
    }
    // Python cannot execute files inside an Electron asar. Node copies this bundled helper out first.
    const script = join(this.folder, 'image-background.py');
    await writeFile(script, await readFile(new URL('./image-background.py', import.meta.url)));
    return { python, script };
  }

  async process(bytes, options = {}) {
    if (this.active) throw new Error('Background removal is already working. Try again when it finishes.');
    const controller = new AbortController();this.active = controller;
    this.completion = this.processImage(bytes, {...options, signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal});
    try { return await this.completion; } finally { this.active = null; }
  }

  async close() { this.active?.abort(new Error('Background removal stopped.')); await this.completion?.catch(()=>{}); }

  async processImage(bytes, { action = 'remove', edgeMode = 'matting', signal, onStatus = this.onStatus } = {}) {
    const { python, script } = await this.prepare(signal, onStatus);
    signal?.throwIfAborted();
    const work = await mkdtemp(join(this.folder, 'job-'));
    try {
      const input = join(work, 'input');
      const output = join(work, 'result.png');
      const preview = join(work, 'preview.png');
      await writeFile(input, bytes);
      onStatus(action === 'inspect' ? 'Checking actual alpha transparency…' : 'Removing the background and refining edges on the CPU…');
      let text;try{text = await this.run(python, [script, action, input, output, preview, edgeMode], { signal, timeout: 900000,
        env: { U2NET_HOME: join(this.folder, 'models'), OMP_NUM_THREADS: '2', NUMBA_NUM_THREADS: '2',
          NUMBA_CACHE_DIR: join(this.folder, 'numba-cache') } });}catch(error){let failure;try{failure=JSON.parse(error.stdout||error.message);}catch{}if(failure?.error)throw new Error(failure.error);throw error;}
      let data;
      try { data = JSON.parse(text); } catch { throw new Error('Background worker returned an invalid result.'); }
      if (!data.ok) throw new Error(data.error || 'Background removal failed.');
      return { data, image: action !== 'inspect' ? await readFile(output) : undefined, preview: await readFile(preview) };
    } finally { await rm(work, { recursive: true, force: true }); }
  }
}

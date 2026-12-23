// Starts the ComfyUI server in the background (no window) when an image is requested and ComfyUI is not already
// running, and stops it again after it has been idle. It runs a folder the user chose, the portable build the app
// installed for them, or their ComfyUI Desktop install, in that order.
import { spawn, execFile } from 'node:child_process';
import { access, mkdir, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { desktopModelsDir } from './program-installs.mjs';

const exists = file => access(file).then(() => true, () => false);

/**
 * Find the ComfyUI Desktop installation: its Python, main.py, model-paths file and input/output folders.
 * Returns null when ComfyUI Desktop is not installed. `appData` is %APPDATA%.
 */
export async function findComfyDesktop(appData = process.env.APPDATA) {
  if (!appData) return null;
  const root = join(appData, 'Comfy Desktop');
  const readJson = async file => JSON.parse(await readFile(join(root, file), 'utf8'));
  let installations;
  try { installations = await readJson('installations.json'); } catch { return null; }
  const settings = await readJson('settings.json').catch(() => ({}));
  const last = await readJson('last-session.json').catch(() => ({}));
  const installed = (Array.isArray(installations) ? installations : []).filter(entry => entry?.status === 'installed' && entry.installPath);
  const install = installed.find(entry => entry.id === last.installationId) ?? installed[0];
  if (!install) return null;
  const python = join(install.installPath, 'ComfyUI', '.venv', 'Scripts', 'python.exe');
  const main = join(install.installPath, 'ComfyUI', 'main.py');
  const modelPaths = join(root, 'instance-model-paths', install.id + '.yaml');
  for (const file of [python, main]) {
    try { await access(file); } catch { return null; }
  }
  const hasModelPaths = await access(modelPaths).then(() => true, () => false);
  return {
    id: install.id, name: install.name || 'ComfyUI', version: install.comfyVersionTag || install.version || '', kind: 'desktop',
    cwd: install.installPath, python, main,
    modelPaths: hasModelPaths ? modelPaths : null,
    modelsDir: (hasModelPaths && await desktopModelsDir(modelPaths)) || join(install.installPath, 'ComfyUI', 'models'),
    inputDir: typeof settings.inputDir === 'string' ? settings.inputDir : null,
    outputDir: typeof settings.outputDir === 'string' ? settings.outputDir : null
  };
}

/**
 * A ComfyUI in a folder: the official portable build (python_embeded beside a ComfyUI folder; the inner ComfyUI
 * folder may be chosen too), or a manual install with its own .venv or venv. Returns null for anything else.
 */
export async function comfyFromFolder(dir) {
  if (!dir) return null;
  const blank = { version: '', modelPaths: null, inputDir: null, outputDir: null };
  if (await exists(join(dir, 'python_embeded', 'python.exe')) && await exists(join(dir, 'ComfyUI', 'main.py'))) {
    return { ...blank, id: 'portable', name: 'ComfyUI (portable)', kind: 'portable', cwd: dir, python: join(dir, 'python_embeded', 'python.exe'),
      main: join(dir, 'ComfyUI', 'main.py'), modelsDir: join(dir, 'ComfyUI', 'models'), extraArgs: ['--windows-standalone-build'] };
  }
  if (await exists(join(dir, 'main.py')) && await exists(join(dir, '..', 'python_embeded', 'python.exe'))) return comfyFromFolder(join(dir, '..'));
  for (const base of [dir, join(dir, 'ComfyUI')]) {
    if (!(await exists(join(base, 'main.py')))) continue;
    for (const venv of ['.venv', 'venv']) {
      const python = join(base, venv, 'Scripts', 'python.exe');
      if (await exists(python)) return { ...blank, id: 'manual', name: 'ComfyUI', kind: 'manual', cwd: base, python, main: join(base, 'main.py'), modelsDir: join(base, 'models') };
    }
  }
  return null;
}

/** The ComfyUI to run: the folder chosen in Settings, then the copy the app installed, then ComfyUI Desktop. */
export async function findComfy({ chosen = '', runtimeDir = '', appData = process.env.APPDATA } = {}) {
  return (await comfyFromFolder(chosen)) ?? (runtimeDir ? await comfyFromFolder(join(runtimeDir, 'ComfyUI_windows_portable')) : null) ?? findComfyDesktop(appData);
}

/** Command-line arguments for a headless ComfyUI server on the given local port. */
export function comfyArgs(install, port) {
  const args = ['-s', install.main, '--listen', '127.0.0.1', '--port', String(port), '--disable-auto-launch'];
  if (install.modelPaths) args.push('--extra-model-paths-config', install.modelPaths);
  if (install.inputDir) args.push('--input-directory', install.inputDir);
  if (install.outputDir) args.push('--output-directory', install.outputDir);
  args.push(...(install.extraArgs ?? []));
  return args;
}

export class ComfyServer {
  /**
   * client: ComfyClient for the configured address; logDir: where comfyui-background.log is written;
   * find: install locator (injectable for tests); spawnProcess: child_process.spawn (injectable).
   */
  constructor({ logDir, find = findComfy, spawnProcess = spawn, startTimeout = 240000, onStopped } = {}) {
    this.onStopped = onStopped;
    this.logDir = logDir;
    this.find = find;
    this.spawnProcess = spawnProcess;
    this.startTimeout = startTimeout;
    this.child = null;
    this.starting = null;
    this.idleTimer = null;
  }

  get running() { return Boolean(this.child && this.child.exitCode === null); }

  /**
   * Make sure ComfyUI answers at client's address. Starts it in the background when allowed and needed.
   * Returns { ok, started, error? }.
   */
  async ensure(client, { autoStart = true, signal, onStatus } = {}) {
    this.cancelIdle();
    if ((await client.status(signal)).ok) return { ok: true, started: false };
    if (!autoStart) return { ok: false, started: false, error: 'ComfyUI is not running and starting it automatically is turned off.' };
    const url = new URL(client.base);
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
      return { ok: false, started: false, error: 'ComfyUI at ' + client.base + ' is not reachable, and only a local ComfyUI can be started automatically.' };
    }
    this.starting ??= this.start(client, Number(url.port) || 80, { signal, onStatus }).finally(() => { this.starting = null; });
    return this.starting;
  }

  async start(client, port, { signal, onStatus }) {
    const install = await this.find();
    if (!install) return { ok: false, started: false, error: 'ComfyUI is not running and no ComfyUI installation was found to start. Choose or install one in Settings → Programs & models.' };
    onStatus?.('Starting ComfyUI in the background…');
    let log = 'ignore';
    if (this.logDir) {
      await mkdir(this.logDir, { recursive: true });
      this.logHandle = await open(join(this.logDir, 'comfyui-background.log'), 'w');
      log = this.logHandle.fd;
    }
    const child = this.spawnProcess(install.python, comfyArgs(install, port), {
      cwd: install.cwd, windowsHide: true, stdio: ['ignore', log, log],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' }
    });
    this.child = child;
    let exited = null;
    child.once('exit', code => { exited = code ?? 'signal'; if (this.child === child) this.child = null; });
    child.once('error', error => { exited = error.message; });
    const deadline = Date.now() + this.startTimeout;
    while (Date.now() < deadline) {
      if (signal?.aborted) { await this.stop(); throw signal.reason; }
      if (exited !== null) return { ok: false, started: false, error: 'ComfyUI exited while starting (' + exited + '). See comfyui-background.log in the app data folder.' };
      if ((await client.status()).ok) return { ok: true, started: true };
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    await this.stop();
    return { ok: false, started: false, error: 'ComfyUI did not start within ' + Math.round(this.startTimeout / 1000) + ' s.' };
  }

  /** Stop the server after `minutes` without image work, but only if this app started it. */
  scheduleIdleStop(minutes) {
    this.cancelIdle();
    if (!this.running || !(minutes > 0)) return;
    this.idleTimer = setTimeout(() => void this.stop(), minutes * 60000);
    this.idleTimer.unref?.();
  }

  cancelIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  /** Stop the background server and every process it spawned. */
  async stop() {
    this.cancelIdle();
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && child.pid) {
      if (process.platform === 'win32') {
        await new Promise(resolve => execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
      } else child.kill();
    }
    await this.logHandle?.close().catch(() => {});
    this.logHandle = null;
    if (child) this.onStopped?.();
  }
}

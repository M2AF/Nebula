// Finds Ollama on this PC and starts it in the background (no window) when the app needs it, so nobody has
// to start Ollama by hand. Only an Ollama the app started is stopped again when the app closes; one that was
// already running (the Ollama tray app, or a server the user started) is left alone.
import { spawn as nodeSpawn, execFile } from 'node:child_process';
import { access, mkdir, open } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { isLocalOllama, ollamaHost } from './ollama-host.mjs';

/**
 * Where ollama.exe may be, in order: the copy the user chose in Settings, the copy the app installed into its
 * own runtime folder, the official installer's location, Program Files, then every folder on PATH.
 */
export function ollamaCandidates({ chosen = '', runtimeDir = '', env = process.env } = {}) {
  const list = [];
  if (chosen) list.push(/\.exe$/i.test(chosen) ? chosen : join(chosen, 'ollama.exe'));
  if (runtimeDir) list.push(join(runtimeDir, 'ollama', 'ollama.exe'));
  if (env.LOCALAPPDATA) list.push(join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'));
  if (env.ProgramFiles) list.push(join(env.ProgramFiles, 'Ollama', 'ollama.exe'));
  for (const dir of String(env.PATH ?? env.Path ?? '').split(delimiter)) if (dir.trim()) list.push(join(dir.trim().replace(/^"|"$/g, ''), 'ollama.exe'));
  return [...new Set(list)];
}

/** The first candidate that exists, or null. */
export async function findOllama(candidates, { exists = file => access(file).then(() => true, () => false) } = {}) {
  for (const file of candidates) if (await exists(file)) return file;
  return null;
}

/** True when Ollama answers at the address in use. */
export async function ollamaUp({ fetchImpl = fetch, timeout = 2000, host = ollamaHost() } = {}) {
  try {
    const response = await fetchImpl(host + '/api/version', { signal: AbortSignal.timeout(timeout) });
    return response.ok;
  } catch {
    return false;
  }
}

export class OllamaService {
  /**
   * logDir: where ollama-background.log is written. spawnProcess, isUp, kill and sleep are injectable for tests.
   */
  constructor({ logDir, spawnProcess = nodeSpawn, isUp = () => ollamaUp(), startTimeout = 45000,
    kill = pid => new Promise(resolve => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve())),
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), isLocal = () => isLocalOllama(), environment = {} } = {}) {
    Object.assign(this, { logDir, spawnProcess, isUp, startTimeout, kill, sleep, isLocal, environment });
    this.child = null;
    this.starting = null;
  }

  /** True while an Ollama started by this app is running. */
  get running() { return Boolean(this.child && this.child.exitCode === null); }

  /**
   * Make sure Ollama answers. Resolves { ok, started, missing?, error? }: started is true when this call
   * started it; missing is true when Ollama is not installed (or not where the app looked).
   */
  ensure({ executable, autoStart = true, longContext = true, signal } = {}) {
    this.starting ??= this.start({ executable, autoStart, longContext, signal }).finally(() => { this.starting = null; });
    return this.starting;
  }

  async start({ executable, autoStart, longContext = true, signal }) {
    if(signal?.aborted)return {ok:false,started:false,error:"Ollama startup cancelled."};
    if (await this.isUp()) return { ok: true, started: false };
    // Ollama on another machine is only ever connected to; the app can't start it there.
    if (!this.isLocal()) return { ok: false, started: false, error: 'Ollama at ' + ollamaHost() + ' is not answering. Check that it is running there and reachable from this PC, or change the address in Settings > Backend.' };
    if (!autoStart) return { ok: false, started: false, error: 'Ollama is not running, and starting it automatically is turned off in Settings.' };
    if (!executable) return { ok: false, started: false, missing: true, error: 'Ollama is not installed on this PC (or not where the app looked).' };
    let log = 'ignore';
    if (this.logDir) {
      await mkdir(this.logDir, { recursive: true }).catch(() => {});
      log = await open(join(this.logDir, 'ollama-background.log'), 'a').catch(() => 'ignore');
    }
    const env = { ...process.env, ...this.environment };
    // The Ollama it starts listens where the app talks to it; a user's own OLLAMA_HOST is kept.
    env.OLLAMA_NOPRUNE ??= '1';
    if (!env.OLLAMA_HOST) env.OLLAMA_HOST = new URL(ollamaHost()).host.replace('localhost', '127.0.0.1');
    // Flash attention with an 8-bit KV cache about halves the memory a long context needs, so 64K-128K fits on a
    // 12-16 GB GPU. Ollama falls back by itself where a model or GPU can't use it. A user's own values win.
    if (longContext) {
      env.OLLAMA_FLASH_ATTENTION ??= '1';
      env.OLLAMA_KV_CACHE_TYPE ??= 'q8_0';
    }
    if(signal?.aborted){await log?.close?.();return {ok:false,started:false,error:'Ollama startup cancelled.'};}
    let child;
    try {
      child = this.spawnProcess(executable, ['serve'], { windowsHide: true, stdio: ['ignore', log === 'ignore' ? 'ignore' : log.fd, log === 'ignore' ? 'ignore' : log.fd], env });
    } catch (error) {
      await log?.close?.();
      return { ok: false, started: false, error: 'Could not start Ollama: ' + error.message };
    }
    let failure = '';
    child.once?.('error', error => { failure = error.message; });
    this.child = child;
    const deadline = Date.now() + this.startTimeout;
    while (Date.now() < deadline) {
      if(signal?.aborted){await log?.close?.();await this.stop();return {ok:false,started:false,error:'Ollama startup cancelled.'};}
      if (await this.isUp()) { await log?.close?.(); return { ok: true, started: true }; }
      if (failure || child.exitCode !== null) break;
      await this.sleep(500);
    }
    await log?.close?.();
    const exited = child.exitCode !== null;
    if (!exited) await this.stop();
    this.child = null;
    return { ok: false, started: false, error: 'Ollama did not start' + (failure ? ': ' + failure : exited ? ' (it closed straight away)' : ' within ' + Math.round(this.startTimeout / 1000) + ' seconds') + '. Details are in ollama-background.log.' };
  }

  /** Stop the Ollama this app started (and the model runners it started). Others are left alone. */
  async stop() {
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && child.pid) await this.kill(child.pid);
  }
}

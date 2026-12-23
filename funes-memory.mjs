// Hugging Face Funes local memory integration: detects funes.exe, wires it into Nebula's
// stdio MCP config with read-only recall/get/status tools, and supports one-click install/re-index.
import { access } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const funesServerName = 'funes';
export const funesReadOnlyTools = Object.freeze(['recall', 'get', 'status']);
export const funesInstallUrl = 'https://huggingface.co/buckets/huggingface/funes/resolve/install.ps1';
export const funesInstallCommand = `irm "${funesInstallUrl}" | iex`;

const exists = p => access(p).then(() => true, () => false);

export function funesCandidates(chosen = '', home = homedir(), env = process.env) {
  const exe = process.platform === 'win32' ? 'funes.exe' : 'funes';
  const localApp = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  const raw = [
    chosen,
    join(home, '.local', 'bin', exe),
    join(home, '.cargo', 'bin', exe),
    join(localApp, 'Programs', 'funes', exe),
    join(localApp, 'funes', exe)
  ].filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const abs = resolve(item);
    const key = abs.toLowerCase();
    if (!seen.has(key)) { seen.add(key); out.push(abs); }
  }
  return out;
}

function findOnPath() {
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
  const res = spawnSync(cmd, ['funes'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
  if (res.status !== 0 || !res.stdout) return '';
  const first = res.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean);
  return first || '';
}

function readFunesVersion(binary) {
  const res = spawnSync(binary, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  if (res.status !== 0) return '';
  return (res.stdout || res.stderr || '').trim().split(/\r?\n/)[0]?.slice(0, 80) || 'installed';
}

export async function findFunes({ chosen = '', home = homedir(), env = process.env, checkPath = true } = {}) {
  const candidates = funesCandidates(chosen, home, env);
  if (checkPath) {
    const onPath = findOnPath();
    if (onPath && !candidates.some(c => c.toLowerCase() === onPath.toLowerCase())) candidates.push(onPath);
  }
  for (const binary of candidates) {
    if (!(await exists(binary))) continue;
    const version = readFunesVersion(binary);
    return { binary, version: version || 'installed' };
  }
  return null;
}

function readServers(configText) {
  const parsed = JSON.parse(String(configText ?? '').trim() || '{}');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('The connector settings are not a JSON object.');
  }
  return { ...(parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : parsed) };
}

/** Add or update the local Funes stdio MCP server entry, preserving all other connectors. */
export function connectFunesConfig(configText, binaryPath) {
  const clean = String(binaryPath || '').trim();
  if (!clean) throw new Error('Funes binary path is required.');
  const servers = readServers(configText);
  servers[funesServerName] = {
    command: clean,
    args: ['mcp'],
    readOnlyTools: [...funesReadOnlyTools]
  };
  return JSON.stringify({ mcpServers: servers }, null, 2);
}

/** Remove the Funes entry from MCP config, leaving every other connector untouched. */
export function disconnectFunesConfig(configText) {
  const servers = readServers(configText);
  delete servers[funesServerName];
  return JSON.stringify({ mcpServers: servers }, null, 2);
}

export function isFunesConfigured(configText) {
  try {
    const servers = readServers(configText);
    return Boolean(servers[funesServerName] && !servers[funesServerName].disabled);
  } catch {
    return false;
  }
}

/** Run Funes's official Windows PowerShell installer (user-initiated from Settings → Connections). */
export function installFunes({ onProgress, signal } = {}) {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('One-click Funes install is currently configured for Windows. Install Funes from https://github.com/huggingface/funes and choose its binary.'));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    onProgress?.('Downloading and installing Hugging Face Funes…');
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-Command', `$ProgressPreference = 'SilentlyContinue'; ${funesInstallCommand}`
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const onAbort = () => { try { child.kill(); } catch {} };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', d => {
      const chunk = d.toString('utf8');
      stdout += chunk;
      const line = chunk.trim().split(/\r?\n/).at(-1);
      if (line) onProgress?.(line.slice(0, 140));
    });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', error => {
      signal?.removeEventListener('abort', onAbort);
      rejectPromise(error);
    });
    child.on('close', code => {
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolvePromise({ ok: true, output: (stdout || stderr).trim().slice(0, 1000) });
      else rejectPromise(new Error((stderr || stdout || `Funes installer exited with code ${code}`).trim().slice(0, 400)));
    });
  });
}

/** Run `funes index` to incrementally index new Claude Code / Codex / Antigravity / Pi transcripts. */
export function indexFunes(binaryPath, { signal } = {}) {
  const clean = String(binaryPath || '').trim();
  if (!clean) return Promise.reject(new Error('Funes is not installed yet.'));
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(clean, ['index'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const onAbort = () => { try { child.kill(); } catch {} };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', error => {
      signal?.removeEventListener('abort', onAbort);
      rejectPromise(error);
    });
    child.on('close', code => {
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolvePromise({ ok: true, output: (stdout || stderr || 'Indexed local agent sessions.').trim().slice(0, 500) });
      else rejectPromise(new Error((stderr || stdout || `funes index exited with code ${code}`).trim().slice(0, 400)));
    });
  });
}

import { spawn } from 'node:child_process';
import { win32 } from 'node:path';
import { wslMissing, wslSpawn } from './wsl.mjs';

export const shellTool = {
  type: 'function',
  function: {
    name: 'shell_run',
    description: 'Run one PowerShell command in the workspace folder and return its exit code and output. Use for builds, tests, git, and package managers. Avoid interactive commands.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 12000 },
        timeout_seconds: { type: 'integer', minimum: 1, maximum: 600 }
      },
      required: ['command'],
      additionalProperties: false
    }
  }
};

/** Linux counterpart of shell_run, offered only when Settings > Agent > Linux (WSL) access is not Off. */
export const wslTool = {
  type: 'function',
  function: {
    name: 'wsl_run',
    description: 'Run one bash command in Linux (WSL, the default Ubuntu distro) and return its exit code and output. ' +
      'It starts in the workspace folder, seen from Linux as /mnt/<drive>/... . Use it for Linux toolchains and scripts: ' +
      'make, gcc/cmake, python3/pip/venv, apt-installed tools, ./setup.sh. Not interactive: sudo password prompts, ' +
      'input prompts and full-screen programs do not work. Each call is a new shell, so chain steps with && and cd in the same command.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 12000 },
        timeout_seconds: { type: 'integer', minimum: 1, maximum: 600 }
      },
      required: ['command'],
      additionalProperties: false
    }
  }
};

const outputLimit = 30000;

/**
 * Sent before every command. Windows PowerShell 5.1 writes `>` redirection as UTF-16 and Set-Content in the ANSI code
 * page, which Node and most tools cannot read; these defaults make both write UTF-8 (with a BOM, which Node accepts).
 */
const preamble = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n$ProgressPreference = "SilentlyContinue"\n' +
  "$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'\n$PSDefaultParameterValues['Set-Content:Encoding'] = 'utf8'\n" +
  "$PSDefaultParameterValues['Add-Content:Encoding'] = 'utf8'\n";

/** Tools that run an arbitrary command. "Always allow" for them covers one exact command in one folder, never the tool. */
export const commandTools = new Set(['shell_run', 'shell_start', 'verify_gate', 'wsl_run', 'wsl_start']);

/** What "Always allow" remembers: the tool's name, or for a command tool that exact command in that folder. */
export function permissionKey(name, command, folder) {
  if (!commandTools.has(name)) return name;
  return name + ': ' + String(command ?? '').trim().replace(/\s+/g, ' ') + ' (in ' + (folder || 'no folder') + ')';
}

/**
 * Remove grants saved under a command tool's bare name. Older versions stored "Always allow" that way, which then let
 * every command run in every folder without asking. Returns the names removed.
 */
export function dropBlanketCommandGrants(permissions) {
  const removed = [...commandTools].filter(name => Object.hasOwn(permissions ?? {}, name));
  for (const name of removed) delete permissions[name];
  return removed;
}

// Locations outside any workspace: home and system folders named through variables, the registry, and network shares.
const outsideLocation = /\$env:(?:USERPROFILE|HOMEDRIVE|HOMEPATH|HOME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMW6432|PUBLIC|ONEDRIVE\w*|SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP)\b|\$HOME\b|%(?:USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PUBLIC|ONEDRIVE|SYSTEMROOT|WINDIR|TEMP|TMP)%|\[Environment\]::GetFolderPath|^~(?:[\\/]|$)|^(?:HKLM|HKCU|HKCR|HKU|HKCC):|^Registry::|^\\\\/i;

/**
 * The words of a command that could be paths: a quoted path whole, everything else split at spaces and operators.
 * quoted marks words from inside quotes, where a bare "A:" is prose rather than a change of drive.
 */
function pathCandidates(command) {
  const words = [];
  const split = (text, quoted) => words.push(...text.split(/[\s;|&<>(){},=]+/).map(word => ({ word, quoted })));
  const rest = String(command ?? '').replace(/(["'])(.*?)\1/gs, (match, quote, inner) => {
    if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(inner)) words.push({ word: inner, quoted: true });
    else split(inner, true);
    return ' ';
  });
  split(rest, false);
  return words.map(entry => ({ ...entry, word: entry.word.replace(/^['"`]+|['"`]+$/g, '') })).filter(entry => entry.word);
}

/**
 * Paths in a PowerShell command that lie outside the workspace folder: absolute paths elsewhere, `..` paths that leave
 * it (taken from the workspace root, where commands start), other drives, network shares, the registry, and home or
 * system folders named through variables. A best-effort check so such commands always ask first; it cannot see paths a
 * command builds at run time.
 */
export function outsideWorkspacePaths(command, folder) {
  if (!folder) return [];
  const root = win32.resolve(folder).toLowerCase().replace(/\\+$/, '');
  const inside = path => {
    const full = win32.resolve(folder, path).toLowerCase().replace(/\\+$/, '');
    return full === root || full.startsWith(root + '\\');
  };
  const found = [];
  for (const { word, quoted } of pathCandidates(command)) {
    const outside = outsideLocation.test(word) || (!quoted && /^[A-Za-z]:$/.test(word)) ||
      ((/^[A-Za-z]:[\\/]/.test(word) || /^\\(?!\\)/.test(word) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(word)) && !inside(word));
    if (outside && !found.includes(word)) found.push(word.slice(0, 200));
  }
  return found.slice(0, 5);
}

const shellMeta = /[;&|><`\r\n]|\$\(|\$\{/;
const unsafeFlags = /(?:^|\s)(?:--fix|--write|--in-place|--delete|--force|--exec|-exec|-eval|--eval|--output(?:=|\s|$)|--pre(?:=|\s|$)|--ext-diff|--textconv|--exec-path(?:=|\s|$)|--git-dir(?:=|\s|$)|--work-tree(?:=|\s|$)|--config(?:=|\s|$)|-c(?:\s|$))(?:\s|$)?/i;

function parseSafeCommand(command) {
  const text = String(command ?? '').trim();
  if (!text || text.length > 500 || shellMeta.test(text) || unsafeFlags.test(text)) return null;
  const parts = text.split(/\s+/);
  const head = parts[0].toLowerCase().replace(/^(npm|pnpm|yarn|bun)\.cmd$/, '$1');
  return { parts, head, sub: (parts[1] || '').toLowerCase(), rest: parts.slice(2) };
}

/**
 * Pure read-only inspection commands safe to auto-approve even in Plan mode or untrusted folders.
 * Rejects chaining, redirection, subshells, and mutating/code-exec flags (--output, -c, --pre, --ext-diff, etc.).
 */
export function isStrictlyReadOnlyCommand(command) {
  const parsed = parseSafeCommand(command);
  if (!parsed) return false;
  const { head, sub, rest } = parsed;
  if (head === 'git') {
    if (['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'grep', 'describe', 'shortlog', 'blame'].includes(sub)) return true;
    if (sub === 'branch') return rest.every(arg => /^-(?:a|r|v|vv|-all|-remotes|-list|-show-current|-contains|-merged|-no-merged)$/i.test(arg));
    if (sub === 'remote') return rest.length === 0 || (rest.length === 1 && rest[0] === '-v');
    if (sub === 'tag') return rest.length === 0 || rest[0] === '-l' || rest[0] === '--list';
    return false;
  }
  if (head === 'node') return sub === '--check' || sub === '-v' || sub === '--version';
  if (['rg', 'grep', 'findstr', 'ls', 'dir', 'pwd', 'get-childitem', 'get-location', 'where', 'which', 'get-command'].includes(head)) return true;
  return false;
}

/**
 * Project test, lint, and typecheck commands that execute project code/scripts and are only safe to auto-approve
 * inside a trusted workspace folder (never in Plan mode or untrusted folders).
 */
export function isTrustedRepoCheckCommand(command) {
  const parsed = parseSafeCommand(command);
  if (!parsed) return false;
  const { parts, head, sub, rest } = parsed;
  if (head === 'node') return sub === '--test';
  if (head === 'npm' || head === 'pnpm' || head === 'yarn') {
    if (sub === 'test' || sub === 't' || sub === 'ls' || sub === 'list' || sub === 'outdated' || sub === 'audit') return true;
    if (sub === 'run' && ['test', 'tests', 'lint', 'typecheck', 'type-check', 'check'].includes((parts[2] || '').toLowerCase())) return true;
    return false;
  }
  if (head === 'npx') {
    if (sub === 'tsc') return rest.some(arg => arg === '--noemit' || arg === '--noEmit');
    if (sub === 'vitest') return rest[0]?.toLowerCase() === 'run';
    if (['jest', 'eslint', 'prettier', 'pyright', 'mypy', 'ruff'].includes(sub)) {
      if (sub === 'prettier') return rest.includes('--check');
      if (sub === 'ruff') return rest[0]?.toLowerCase() === 'check';
      return true;
    }
    return false;
  }
  if (head === 'tsc') return parts.some(arg => arg === '--noEmit' || arg === '--noemit');
  if (head === 'pytest' || head === 'pyright' || head === 'mypy' || head === 'eslint' || head === 'vitest' || head === 'jest') {
    if (head === 'vitest') return sub === 'run';
    return true;
  }
  if (head === 'cargo') return ['test', 'check', 'clippy', 'metadata'].includes(sub);
  if (head === 'go') return ['test', 'vet', 'list', 'version'].includes(sub);
  if (head === 'ruff') return sub === 'check';
  return false;
}

/**
 * True when a shell command is a single, unchained read-only inspection command, or (when `trusted` is true)
 * a standard project test/lint/typecheck command. Anything with pipes, chaining, redirection, subshells, or
 * mutating/exec flags returns false and requires user approval.
 */
export function isSafeReadOnlyCommand(command, { trusted = true } = {}) {
  return isStrictlyReadOnlyCommand(command) || (trusted && isTrustedRepoCheckCommand(command));
}

function clip(text) {
  if (text.length <= outputLimit) return text;
  const half = outputLimit / 2;
  return text.slice(0, half) + '\n…[' + (text.length - outputLimit) + ' characters omitted]…\n' + text.slice(-half);
}

/** Collects a command's output until it closes, enforcing the timeout and abort signal. */
function collect(child, seconds, signal, onOutput, describeError = error => error) {
  return new Promise((resolvePromise, reject) => {
    let output = '';
    let timedOut = false;
    const kill = () => { if (child.exitCode === null) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); };
    const timer = setTimeout(() => { timedOut = true; kill(); }, seconds * 1000);
    const onAbort = () => kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', text => {
        if (output.length < outputLimit * 4) output += text;
        onOutput?.(text);
      });
    }
    child.once('error', error => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(describeError(error)); });
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'));
      resolvePromise({ data: { exitCode: code, timedOut, output: clip(output.trimEnd()) || '(no output)' } });
    });
  });
}

/** Run a PowerShell command. onOutput streams text for live display. */
import { runContainerShell } from './eval-container.mjs';
import { runWslSandbox } from './eval-wsl.mjs';

export function runShell({ command, timeout_seconds: seconds = 120 }, { cwd, signal, onOutput, env }) {
  if (!cwd) return Promise.reject(new Error('Choose a workspace folder before running commands.'));
  try { signal?.throwIfAborted(); } catch (error) { return Promise.reject(error); }
  const script = preamble + command;
  if(env?.NEBULA_EVAL_WSL) return runWslSandbox(JSON.parse(env.NEBULA_EVAL_WSL),command,{signal,seconds,onOutput});
  if(env?.NEBULA_EVAL_CONTAINER) return runContainerShell(env.NEBULA_EVAL_CONTAINER,command,{cwd,env,signal,seconds,onOutput});
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], { cwd, windowsHide: true, ...(env ? { env } : {}) });
  return collect(child, seconds, signal, onOutput);
}

const wslError = error => error?.code === 'ENOENT' ? new Error(wslMissing) : error;

/** Run a bash command in WSL, starting in the workspace folder. onOutput streams text for live display. */
export function runWsl({ command, timeout_seconds: seconds = 120 }, { cwd, signal, onOutput, spawnProcess = spawn }) {
  if (!cwd) return Promise.reject(new Error('Choose a workspace folder before running commands.'));
  try { signal?.throwIfAborted(); } catch (error) { return Promise.reject(error); }
  const { file, args, options } = wslSpawn(command, cwd, cwd);
  return collect(spawnProcess(file, args, options), seconds, signal, onOutput, wslError);
}

function killTree(child) {
  if (!child || child.exitCode !== null || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      child.kill('SIGTERM');
    }
  } catch { /* process already exited */ }
}

/**
 * Create session-scoped background shell tools (`shell_start`, `shell_logs`, `shell_stop`) for long-running
 * processes like dev servers or watchers. Always call `stopAll()` when the run finishes.
 */
export function createBackgroundShellTools({ cwd, signal, wsl = false } = {}) {
  const processes = new Map();
  let nextId = 1;
  const maxProcesses = 4;
  const maxLogChars = 64000;

  const stopOne = id => new Promise(resolve => {
    const entry = processes.get(id);
    if (!entry) return resolve(null);
    if (!entry.running) return resolve({ id, stopped: true, alreadyExited: true, exitCode: entry.exitCode });
    const done = () => resolve({ id, stopped: true, alreadyExited: false, exitCode: entry.exitCode });
    entry.child.once('close', done);
    killTree(entry.child);
    setTimeout(done, 1500).unref?.();
  });

  const stopAll = async () => {
    const ids = [...processes.keys()];
    await Promise.all(ids.map(stopOne));
    processes.clear();
  };

  const onAbort = () => { for (const entry of processes.values()) killTree(entry.child); };
  signal?.addEventListener('abort', onAbort, { once: true });

  // Starts one background process: PowerShell, or bash in WSL when linux is true.
  const startProcess = async (command, name, linux) => {
    if (!cwd) throw new Error('Choose a workspace folder before starting background processes.');
    signal?.throwIfAborted();
    const runningCount = [...processes.values()].filter(entry => entry.running).length;
    if (runningCount >= maxProcesses) {
      throw new Error('Too many background processes running (' + runningCount + '). Stop one with shell_stop first.');
    }
    const id = 'bg-' + (nextId++);
    let child;
    if (linux) {
      const launch = wslSpawn(command, cwd, cwd);
      child = spawn(launch.file, launch.args, launch.options);
    } else {
      const script = preamble + command;
      child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64')], { cwd, windowsHide: true });
    }
    const entry = { id, name: name || id, command, linux, child, pid: child.pid, running: true, exitCode: null, log: '' };
    processes.set(id, entry);
    const append = text => {
      entry.log += text;
      if (entry.log.length > maxLogChars) entry.log = entry.log.slice(-maxLogChars);
    };
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', append);
    }
    child.once('error', error => {
      append('\n[process error] ' + (linux ? wslError(error).message : error.message));
      entry.running = false;
    });
    child.once('close', code => {
      entry.running = false;
      entry.exitCode = code;
    });
    // Give the process a brief moment to emit startup output or fail immediately.
    await new Promise(resolve => setTimeout(resolve, 250));
    return { data: { id, name: entry.name, pid: entry.pid, running: entry.running, exitCode: entry.exitCode, output: clip(entry.log.trimEnd()) || '(no output yet)' } };
  };
  const startParameters = {
    type: 'object',
    properties: {
      command: { type: 'string', minLength: 1, maxLength: 12000 },
      name: { type: 'string', minLength: 1, maxLength: 80 }
    },
    required: ['command'],
    additionalProperties: false
  };

  const tools = [
    {
      definition: {
        type: 'function',
        function: {
          name: 'shell_start',
          description: 'Start a long-running background PowerShell command in the workspace (such as a dev server or watcher). Returns a process id for shell_logs and shell_stop.',
          parameters: startParameters
        }
      },
      risk: 'exec',
      describe: args => ({ title: 'Start background process' + (args.name ? ' (' + args.name + ')' : ''), detail: args.command, undoable: false }),
      run: ({ command, name }) => startProcess(command, name, false)
    },
    ...(wsl ? [{
      definition: {
        type: 'function',
        function: {
          name: 'wsl_start',
          description: 'Start a long-running background bash command in Linux (WSL), starting in the workspace folder (such as a model server, dev server or watcher). Returns a process id for shell_logs and shell_stop.',
          parameters: startParameters
        }
      },
      risk: 'exec',
      describe: args => ({ title: 'Start Linux (WSL) background process' + (args.name ? ' (' + args.name + ')' : ''), detail: args.command, undoable: false }),
      run: ({ command, name }) => startProcess(command, name, true)
    }] : []),
    {
      definition: {
        type: 'function',
        function: {
          name: 'shell_logs',
          description: 'Read recent stdout/stderr output and running status from a background process started with shell_start.',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 1, maxLength: 40 },
              tail_lines: { type: 'integer', minimum: 1, maximum: 500 }
            },
            required: ['id'],
            additionalProperties: false
          }
        }
      },
      risk: 'read',
      run: async ({ id, tail_lines: tailLines = 80 }) => {
        const entry = processes.get(id);
        if (!entry) throw new Error('Unknown background process "' + id + '". Active ids: ' + ([...processes.keys()].join(', ') || 'none'));
        const lines = entry.log.split(/\r?\n/);
        const text = lines.slice(-tailLines).join('\n').trimEnd();
        return { data: { id, name: entry.name, running: entry.running, exitCode: entry.exitCode, output: clip(text) || '(no output)' } };
      }
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'shell_stop',
          description: 'Stop a background process that was started with shell_start.',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 1, maxLength: 40 }
            },
            required: ['id'],
            additionalProperties: false
          }
        }
      },
      risk: 'read',
      run: async ({ id }) => {
        const result = await stopOne(id);
        if (!result) throw new Error('Unknown background process "' + id + '".');
        return { data: result };
      }
    }
  ];

  return { tools, stopAll };
}

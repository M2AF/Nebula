import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgent } from './agent.mjs';
import { createBackgroundShellTools, permissionKey, runWsl } from './shell-tool.mjs';
import { outsideWorkspaceLinuxPaths, windowsToWslPath, wslSpawn } from './wsl.mjs';
import { normalizeSettings } from './ollama.mjs';

const call = (name, args) => ({ function: { name, arguments: args } });
async function tempFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-wsl-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return folder;
}
// Runs the agent with scripted tool calls; wsl_run is replaced by a recorder so no real Linux command runs.
async function agentRun(t, { wsl, calls, planOnly = false, approveResult = true }) {
  const folder = await tempFolder(t);
  const replies = [{ tool_calls: calls }, { content: 'Done' }];
  const asked = [], trace = [], offered = [];
  await runAgent({
    task: 'use linux', folder, shell: true, autoApproveReadOnlyShell: true, planOnly, wsl,
    record: event => trace.push(event),
    approve: async request => { asked.push(request); return approveResult; },
    infer: async (messages, tools) => { offered.push(tools.map(tool => tool.function.name)); return replies.shift() ?? { content: 'Done' }; }
  });
  return { folder, asked, trace, offered };
}

test('setting defaults to off and rejects unknown values', () => {
  assert.equal(normalizeSettings({}).agentWsl, 'off');
  assert.equal(normalizeSettings({ agentWsl: 'everything' }).agentWsl, 'off');
  for (const value of ['off', 'ask', 'full']) assert.equal(normalizeSettings({ agentWsl: value }).agentWsl, value);
});

test('Windows folders map to their /mnt paths', () => {
  assert.equal(windowsToWslPath('C:\\Users\\me\\My App\\'), '/mnt/c/Users/me/My App');
  assert.equal(windowsToWslPath('D:\\'), '/mnt/d');
  assert.equal(windowsToWslPath('\\\\server\\share'), '');
});

test('outsideWorkspaceLinuxPaths flags paths outside the workspace and leaves ordinary commands alone', () => {
  const folder = 'C:\\Users\\me\\My App';
  for (const inside of ['make -j8', 'python3 -m venv .venv && . .venv/bin/activate', 'ls src/../lib', 'cat "/mnt/c/Users/me/My App/README.md"',
    'cat /mnt/C/users/ME/my\\ app/x', 'ls > /dev/null 2>&1', 'curl https://example.com/a/../b', 'gcc -O2 -Iinclude main.c'])
    assert.deepEqual(outsideWorkspaceLinuxPaths(inside, folder).filter(word => !word.startsWith('/mnt/C/users/ME/my')), [], inside);
  for (const [command, word] of [['rm -rf /', '/'], ['cat ~/.ssh/id_rsa', '~/.ssh/id_rsa'], ['ls $HOME', '$HOME'], ['cd .. && rm x', '..'],
    ['cp a /mnt/c/Windows/x', '/mnt/c/Windows/x'], ['echo hi > "/etc/hosts"', '/etc/hosts'], ['ls ../../other', '../../other']])
    assert.ok(outsideWorkspaceLinuxPaths(command, folder).includes(word), command);
  assert.deepEqual(outsideWorkspaceLinuxPaths('rm -rf /', ''), []);
});

test('wslSpawn passes the command only through the environment', () => {
  const launch = wslSpawn(`echo "a 'b'" $HOME`, 'C:\\work', 'C:\\home');
  assert.equal(launch.file, 'wsl.exe');
  assert.deepEqual(launch.args, ['--exec', 'bash', '-lc', 'eval "$NEBULA_WSL_COMMAND"']);
  assert.equal(launch.options.cwd, 'C:\\work');
  assert.equal(launch.options.env.NEBULA_WSL_COMMAND, `echo "a 'b'" $HOME`);
  assert.match(launch.options.env.WSLENV, /(^|:)NEBULA_WSL_COMMAND$/);
  assert.deepEqual(wslSpawn('ls', '/home/dev', 'C:\\home').args.slice(0, 2), ['--cd', '/home/dev']);
});

test('runWsl collects output and explains a missing WSL install', async () => {
  const fake = (exitWith, error) => (file, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.stdout.setEncoding = child.stderr.setEncoding = () => {};
    child.exitCode = null; child.pid = 1;
    queueMicrotask(() => {
      if (error) return child.emit('error', error);
      child.stdout.emit('data', 'Linux ' + options.env.NEBULA_WSL_COMMAND + '\n');
      child.exitCode = exitWith; child.emit('close', exitWith);
    });
    return child;
  };
  const ok = await runWsl({ command: 'uname' }, { cwd: 'C:\\work', spawnProcess: fake(0) });
  assert.deepEqual(ok.data, { exitCode: 0, timedOut: false, output: 'Linux uname' });
  await assert.rejects(runWsl({ command: 'uname' }, { cwd: 'C:\\work', spawnProcess: fake(0, Object.assign(Error('spawn wsl.exe ENOENT'), { code: 'ENOENT' })) }), /WSL is not installed/);
  await assert.rejects(runWsl({ command: 'uname' }, { cwd: '' }), /workspace folder/);
});

test('Linux commands get exact-command "Always allow" keys and only exist when enabled', () => {
  assert.equal(permissionKey('wsl_run', ' make   test ', 'C:\\w'), 'wsl_run: make test (in C:\\w)');
  assert.equal(permissionKey('wsl_start', 'serve', 'C:\\w'), 'wsl_start: serve (in C:\\w)');
  assert.deepEqual(createBackgroundShellTools({ cwd: 'C:\\w' }).tools.map(tool => tool.definition.function.name), ['shell_start', 'shell_logs', 'shell_stop']);
  assert.deepEqual(createBackgroundShellTools({ cwd: 'C:\\w', wsl: true }).tools.map(tool => tool.definition.function.name), ['shell_start', 'wsl_start', 'shell_logs', 'shell_stop']);
});

test('off: the agent is not offered wsl_run', async t => {
  const { offered, trace } = await agentRun(t, { wsl: 'off', calls: [call('wsl_run', { command: 'uname' })] });
  assert.ok(!offered[0].includes('wsl_run'));
  assert.equal(trace[0].result.ok, false);
  assert.match(trace[0].result.error, /unavailable/);
});

test('ask: every mutating Linux command needs approval and outside paths always ask', async t => {
  const { asked, trace, offered } = await agentRun(t, { wsl: 'ask', approveResult: false,
    calls: [call('wsl_run', { command: 'make install' }), call('wsl_run', { command: 'rm -rf ~/old' })] });
  assert.ok(offered[0].includes('wsl_run'));
  assert.deepEqual(asked.map(request => request.title), ['Run Linux (WSL) command', 'Run Linux (WSL) command outside the workspace']);
  assert.equal(asked[1].alwaysAsk, true);
  assert.ok(trace.every(event => /denied/.test(event.result.error)));
});

test('full: Linux commands run without asking, even outside the workspace; PowerShell still asks', async t => {
  const folder = await tempFolder(t);
  const replies = [{ tool_calls: [call('wsl_run', { command: 'cat ~/.bashrc > /dev/null; echo FULL_OK', timeout_seconds: 60 }), call('shell_run', { command: 'echo ps' })] }, { content: 'Done' }];
  const asked = [], trace = [];
  await runAgent({ task: 'use linux', folder, shell: true, autoApproveReadOnlyShell: true, wsl: 'full', record: event => trace.push(event),
    approve: async request => { asked.push(request.name); return false; }, infer: async () => replies.shift() ?? { content: 'Done' } });
  assert.deepEqual(asked, ['shell_run']);
  const linux = trace.find(event => event.name === 'wsl_run');
  // On machines without WSL the command fails to start, but it must still not have asked.
  if (linux.result.ok) assert.match(linux.result.output, /FULL_OK/);
  else assert.match(linux.result.error, /WSL is not installed/);
});

test('plan only stays read-only even with full access', async t => {
  const { asked, trace } = await agentRun(t, { wsl: 'full', planOnly: true, calls: [call('wsl_run', { command: 'rm -rf build' })] });
  assert.deepEqual(asked, []);
  assert.match(trace[0].result.error, /Plan mode/);
});

test('requests to run things in Linux are not treated as app launches', async () => {
  const { launchRequest } = await import('./pc-assistant.mjs');
  for (const text of ['Run uname in Linux', 'start the server in WSL', 'run make with bash', 'Open htop in Ubuntu']) assert.equal(launchRequest(text), false, text);
  assert.equal(launchRequest('Open Spotify'), true);
});

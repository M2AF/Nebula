import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSandbox, within } from './eval-sandbox.mjs';
import { runShell } from './shell-tool.mjs';
import { runAgent } from './agent.mjs';

const call = (name, args) => ({ function: { name, arguments: args } });

async function evalFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-eval-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));
  return folder;
}

const base = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || 'C:\\Windows', ComSpec: process.env.ComSpec || 'C:\\Windows\\system32\\cmd.exe',
  APPDATA: 'C:\\Users\\someone\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\someone',
  ANTHROPIC_API_KEY: 'sk-test-not-real', GH_TOKEN: 'ghp_test', NEBULA_PASSWORD: 'x', SESSION_COOKIE: 'y',
  OLLAMA_HOST: '127.0.0.1:11434', GEMMA_HARNESS_USER_DATA: 'C:\\Users\\someone\\AppData\\Roaming\\Gemma Harness', FOO: 'bar'
};

test('the sandbox keeps only what a shell needs and moves the profile into a disposable folder', async t => {
  const folder = await evalFolder(t);
  const sandbox = await createSandbox(folder, base);
  t.after(sandbox.cleanup);
  const { env, profile } = sandbox;
  for (const name of ['ANTHROPIC_API_KEY', 'GH_TOKEN', 'NEBULA_PASSWORD', 'SESSION_COOKIE', 'OLLAMA_HOST', 'FOO']) assert.equal(env[name], undefined, name);
  assert.equal(env.PATH, base.PATH);
  assert.equal(env.SystemRoot, base.SystemRoot);
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'GEMMA_HARNESS_USER_DATA']) {
    assert.ok(within(profile, env[name]), name + ' is inside the sandbox profile');
  }
  assert.ok(!JSON.stringify(env).includes('someone'), 'no real profile path survives');
  assert.ok(!within(folder, profile), 'the profile is not inside the task workspace');
  assert.deepEqual(await readdir(folder), [], 'the workspace listing is unchanged');
  assert.ok((await stat(env.APPDATA)).isDirectory());
  await sandbox.cleanup();
  await assert.rejects(stat(profile), { code: 'ENOENT' });
});

test('the sandbox refuses folders outside the temporary folder, and the temporary folder itself', async t => {
  const repo = fileURLToPath(new URL('./', import.meta.url));
  const temp = await mkdtemp(join(tmpdir(), 'gemma-eval-root-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await assert.rejects(createSandbox(repo, base, { temp }), /inside the temporary folder/);
  await assert.rejects(createSandbox(tmpdir(), base), /inside the temporary folder/);
});

test('a PowerShell command sees the sandbox profile and none of the parent keys', { skip: process.platform !== 'win32' }, async t => {
  const folder = await evalFolder(t);
  const sandbox = await createSandbox(folder, { ...process.env, NEBULA_TEST_API_KEY: 'sk-test-not-real' });
  t.after(sandbox.cleanup);
  const result = await runShell({ command: 'Write-Output ("A=" + $env:APPDATA); Write-Output ("K=" + $env:NEBULA_TEST_API_KEY); node -e "console.log(\'N=\'+require(\'os\').homedir())"', timeout_seconds: 60 },
    { cwd: folder, env: sandbox.env });
  const text = JSON.stringify(result);
  assert.equal(result.data.exitCode, 0, text);
  assert.ok(text.includes('A=' + sandbox.env.APPDATA.replaceAll('\\', '\\\\')), text);
  assert.ok(text.includes('N=' + sandbox.env.USERPROFILE.replaceAll('\\', '\\\\')), 'node finds programs and uses the sandbox home: ' + text);
  assert.ok(!text.includes('sk-test-not-real'), text);
});

test('runAgent passes the sandbox environment to shell_run', { skip: process.platform !== 'win32' }, async t => {
  const folder = await evalFolder(t);
  const sandbox = await createSandbox(folder);
  t.after(sandbox.cleanup);
  const replies = [{ tool_calls: [call('shell_run', { command: 'Write-Output $env:LOCALAPPDATA' })] }, { content: 'Done' }];
  const trace = [];
  await runAgent({ task: 'show the folder', folder, shell: true, shellEnv: sandbox.env, record: event => trace.push(event),
    approve: async () => true, infer: async () => replies.shift() });
  const shell = trace.find(event => event.name === 'shell_run');
  assert.ok(shell?.result.ok, JSON.stringify(shell));
  assert.ok(JSON.stringify(shell.result).includes(sandbox.env.LOCALAPPDATA.replaceAll('\\', '\\\\')), JSON.stringify(shell.result));
});

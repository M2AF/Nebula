// Unit tests for finding, connecting and starting Agent Office.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chainDelegation, delegationRefusal, ensureProjectRepo, officeTaskId, repoHint } from './agent-office.mjs';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findAgentOffice, listeningPid, nodeRuntime, officeCandidates, officeConnector, startAgentOffice, stopAgentOffice, withOfficeConnector } from './agent-office.mjs';
import { parseMcpConfig } from './mcp.mjs';

async function checkout(t, { launcher = false, name = 'agent-office' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'office-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name }));
  await mkdir(join(dir, 'mcp'));
  await writeFile(join(dir, 'mcp', 'office-mcp.mjs'), '');
  if (launcher) { await mkdir(join(dir, 'dist')); await writeFile(join(dir, 'dist', 'AgentOffice.exe'), ''); }
  return dir;
}

test('finds a real Agent Office checkout and skips folders that only look like one', async t => {
  const fake = await checkout(t, { name: 'something-else' });
  const real = await checkout(t, { launcher: true });
  const found = await findAgentOffice([join(fake, 'missing'), fake, real]);
  assert.equal(found.dir, real);
  assert.match(found.mcp, /office-mcp\.mjs$/);
  assert.match(found.launcher, /AgentOffice\.exe$/);
  assert.equal((await findAgentOffice([await checkout(t)])).launcher, null);
  assert.equal(await findAgentOffice([fake]), null);
  assert.equal(officeCandidates('C:/chosen', 'C:/Users/me')[0], 'C:/chosen', 'the chosen folder is tried first');
});

test('connecting adds the office connector and keeps every other connector', () => {
  const found = { dir: String.raw`C:\agent-office`, mcp: String.raw`C:\agent-office\mcp\office-mcp.mjs` };
  const existing = JSON.stringify({ mcpServers: { supabase: { url: 'https://mcp.supabase.com/mcp' } } });
  const merged = JSON.parse(withOfficeConnector(existing, found));
  assert.deepEqual(Object.keys(merged.mcpServers), ['supabase', 'office']);
  assert.deepEqual(merged.mcpServers.office.args, ['C:/agent-office/mcp/office-mcp.mjs']);
  assert.equal(JSON.parse(withOfficeConnector('', found)).mcpServers.office.command, 'node');
  assert.deepEqual(Object.keys(JSON.parse(withOfficeConnector('{"github":{"url":"https://x.dev/mcp"}}', found)).mcpServers), ['github', 'office'], 'a bare servers object is kept');
  assert.throws(() => withOfficeConnector('[1]', found), /not a JSON object/);
  const parsed = parseMcpConfig(withOfficeConnector(existing, found));
  assert.equal(parsed.office.timeoutSeconds, 600, 'the result is a valid connector config');
  assert.ok(officeConnector(found).hideTools.includes('ask_permission'));
});

test('starting runs the server hidden only when needed, waits until it answers, and explains a failure', async () => {
  const found = { dir: 'C:/ao', mcp: 'C:/ao/mcp/office-mcp.mjs', launcher: 'C:/ao/dist/AgentOffice.exe' };
  const runtime = { command: 'C:/app/Gemma Harness.exe', env: { ELECTRON_RUN_AS_NODE: '1' } };
  const spawned = [];
  const spawn = (command, args, options) => { spawned.push({ command, args, options }); return { unref() {} }; };
  assert.deepEqual(await startAgentOffice(found, { runtime, spawn, isUp: async () => true }), { started: false });
  assert.equal(spawned.length, 0, 'a running office is left alone');
  let checks = 0;
  assert.deepEqual(await startAgentOffice(found, { runtime, spawn, isUp: async () => ++checks > 2, sleep: async () => {} }), { started: true });
  assert.equal(spawned[0].command, runtime.command);
  assert.deepEqual(spawned[0].args, [join('server', 'supervise.js')]);
  assert.equal(spawned[0].options.cwd, 'C:/ao');
  assert.ok(spawned[0].options.windowsHide && !spawned[0].options.detached, 'hidden without Windows console popup');
  assert.equal(spawned[0].options.env.ELECTRON_RUN_AS_NODE, '1');
  await assert.rejects(startAgentOffice(found, { runtime, spawn, isUp: async () => false, wait: 0, sleep: async () => {} }), /did not start within 0 seconds/);
  await assert.rejects(startAgentOffice(null), /not found/);
});

test('the office runs on the PC\'s Node 22+ when there is one, otherwise on the app\'s own', () => {
  const runFor = (where, version) => (command, args) => command === 'where.exe' ? where : version;
  const own = nodeRuntime({ execPath: 'C:/app/Gemma Harness.exe', run: runFor({ status: 1, stdout: '' }) });
  assert.deepEqual(own, { command: 'C:/app/Gemma Harness.exe', env: { ELECTRON_RUN_AS_NODE: '1' } });
  const pc = nodeRuntime({ execPath: 'x', run: runFor({ status: 0, stdout: 'C:\\nodejs\\node.exe\r\n' }, { status: 0, stdout: 'v24.1.0\n' }) });
  assert.deepEqual(pc, { command: 'C:\\nodejs\\node.exe', env: {} });
  const old = nodeRuntime({ execPath: 'x', run: runFor({ status: 0, stdout: 'C:\\nodejs\\node.exe\r\n' }, { status: 0, stdout: 'v20.11.0\n' }) });
  assert.equal(old.command, 'x', 'Node older than 22 is not used');
  const merged = JSON.parse(withOfficeConnector('', { mcp: 'C:/ao/mcp/office-mcp.mjs' }, own)).mcpServers.office;
  assert.equal(merged.command, 'C:/app/Gemma Harness.exe');
  assert.deepEqual(merged.env, { ELECTRON_RUN_AS_NODE: '1', OFFICE_MCP_MODE: 'orchestrator' });
});

test('stopping finds the office by its port and stops its supervisor, or says nothing was running', async () => {
  const netstat = '  Proto  Local Address  Foreign Address  State  PID\r\n  TCP    0.0.0.0:135    0.0.0.0:0    LISTENING   900\r\n  TCP    127.0.0.1:4317    0.0.0.0:0    LISTENING   4242\r\n';
  assert.equal(listeningPid(netstat, 4317), 4242);
  assert.equal(listeningPid(netstat, 43170), 0);
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args].join(' '));
    if (command === 'netstat.exe') return { status: 0, stdout: netstat };
    if (command === 'powershell.exe') return { status: 0, stdout: '4100|"C:\\nodejs\\node.exe" server\\supervise.js\r\n' };
    return { status: 0, stdout: '' };
  };
  assert.deepEqual(await stopAgentOffice({ run, isUp: async () => false, readState: async () => null }), { stopped: true });
  assert.ok(calls.includes('taskkill.exe /PID 4100 /T /F'), 'the supervisor and everything under it is stopped');
  const alone = (command) => command === 'netstat.exe' ? { status: 0, stdout: netstat } : command === 'powershell.exe' ? { status: 0, stdout: '77|explorer.exe' } : { status: 0 };
  const killed = [];
  await stopAgentOffice({ run: (command, args) => { if (command === 'taskkill.exe') killed.push(args[1]); return alone(command); }, isUp: async () => false, readState: async () => null });
  assert.deepEqual(killed, ['4242'], 'without a supervisor, the server itself is stopped');
  assert.deepEqual(await stopAgentOffice({ run: () => ({ status: 0, stdout: '' }), isUp: async () => false, readState: async () => null }), { stopped: false });
  // netstat may not list the socket; Windows' port list finds it instead.
  const fallback = [];
  const hidden = (command, args) => {
    if (command === 'netstat.exe') return { status: 0, stdout: '  TCP    0.0.0.0:135    0.0.0.0:0    LISTENING   900\r\n' };
    if (command === 'powershell.exe' && args.join(' ').includes('Get-NetTCPConnection')) return { status: 0, stdout: '5150\r\n' };
    if (command === 'powershell.exe') return { status: 0, stdout: '5100|node server\\supervise.js' };
    if (command === 'taskkill.exe') fallback.push(args[1]);
    return { status: 0, stdout: '' };
  };
  assert.deepEqual(await stopAgentOffice({ run: hidden, isUp: async () => false, readState: async () => null }), { stopped: true });
  assert.deepEqual(fallback, ['5100']);
  // A current office says which process it is, so no port lookup is needed.
  const asked = [];
  const told = (command, args) => {
    asked.push(command);
    if (command === 'powershell.exe') return { status: 0, stdout: '6000|node server\supervise.js' };
    return { status: 0, stdout: '' };
  };
  assert.deepEqual(await stopAgentOffice({ run: told, isUp: async () => false, readState: async () => ({ server: { pid: 6001 } }) }), { stopped: true });
  assert.ok(!asked.includes('netstat.exe'), 'the office said which process it is');
  assert.ok(asked.includes('taskkill.exe'));
});

test('the bundled copy is found last and marked as bundled', async t => {
  assert.equal(officeCandidates('', 'C:/Users/me', 'C:/app/resources/agent-office').at(-1), 'C:/app/resources/agent-office');
  const dir = await checkout(t);
  assert.equal((await findAgentOffice([dir], { bundled: dir })).bundled, true);
  assert.equal((await findAgentOffice([dir])).bundled, false);
});

test('office tools get the chat folder as their project, and a chat without one says what to do', async () => {
  const { withProject } = await import('./agent-office.mjs');
  const delegate = { definition: { function: { parameters: { properties: { project: { type: 'string' }, role: { type: 'string' } } } } } };
  const roster = { definition: { function: { parameters: { properties: {} } } } };
  const folder = String.raw`C:\Users\me\Gemma Harness`;
  assert.equal(withProject(delegate, { role: 'opus', project: '.' }, folder).project, folder, '"." becomes the chat folder');
  assert.equal(withProject(delegate, { role: 'opus' }, folder).project, folder);
  assert.equal(withProject(delegate, { role: 'opus', project: 'sub' }, folder).project, folder + String.raw`\sub`);
  assert.equal(withProject(delegate, { project: 'D:/other' }, folder).project, 'D:/other', 'an absolute path the model gave is kept');
  assert.equal(withProject(delegate, { project: String.raw`\rooted` }, folder).project, folder, 'a drive-relative path is not trusted');
  assert.deepEqual(withProject(roster, { x: 1 }, ''), { x: 1 }, 'tools without a project are untouched');
  assert.throws(() => withProject(delegate, { project: '.' }, ''), /pc_find/);
});

test('tasks still running when a run ends are found from its tool receipts', async () => {
  const { pendingOfficeTasks } = await import('./agent-office.mjs');
  const receipt = (name, brief, ok = true) => ({ type: 'tool', name, result: ok ? { ok: true, result: JSON.stringify(brief) } : { ok: false, error: 'x' } });
  const receipts = [
    receipt('mcp_office_delegate_task', { id: 'gemini-1', role: 'gemini', status: 'running', title: 'Review' }),
    receipt('mcp_office_delegate_task', { id: 'opus-2', role: 'opus', status: 'running', title: 'Fix' }),
    receipt('mcp_office_wait_for_task', { id: 'opus-2', role: 'opus', status: 'done', result: 'fixed' }),
    receipt('mcp_office_delegate_task', {}, false),
    { type: 'tool', name: 'workspace_read', result: { ok: true } }
  ];
  assert.deepEqual(pendingOfficeTasks(receipts), [{ id: 'gemini-1', title: 'Review', role: 'gemini' }]);
  assert.deepEqual(pendingOfficeTasks([...receipts, receipt('mcp_office_send_followup', { id: 'opus-2', role: 'opus', status: 'running', title: 'Fix' })]).map(task => task.id), ['gemini-1', 'opus-2'], 'a follow-up starts watching again');
});

test('a finished task becomes a chat message with who did it, the report and where its changes wait', async () => {
  const { officeResultMessage } = await import('./agent-office.mjs');
  const text = officeResultMessage({ id: 'gemini-1', role: 'gemini', status: 'done', title: 'Review agent.mjs', result: 'Found 2 bugs.', branch: 'office/review-1' });
  assert.match(text, /^\*\*Agent Office: Gemini Neon finished “Review agent\.mjs”\*\* \(task `gemini-1`\)\./);
  assert.match(text, /Found 2 bugs\./);
  assert.match(text, /review branch `office\/review-1`/);
  assert.match(officeResultMessage({ id: 'opus-1', role: 'opus', status: 'error', error: 'usage limit' }), /Opus stopped \(error\)[\s\S]*Error: usage limit/);
});

test('the watcher polls until a task stops, retries while the office is unreachable, and watches each task once', async () => {
  const { OfficeWatcher } = await import('./agent-office.mjs');
  const replies = [new Error('offline'), { id: 't1', status: 'running' }, { id: 't1', status: 'done', result: 'ok' }];
  const done = [];
  let clock = 0;
  const watcher = new OfficeWatcher({
    readTask: async () => { const next = replies.shift(); if (next instanceof Error) throw next; return next; },
    onDone: (entry, brief, chatId) => done.push([entry.id, brief.status, chatId]),
    now: () => clock, sleep: async ms => { clock += ms; }
  });
  const first = watcher.watch({ id: 't1' }, 'chat-a');
  assert.equal(watcher.watch({ id: 't1' }, 'chat-a'), first, 'a second watch of the same task is the same watch');
  assert.equal((await first).status, 'done');
  assert.deepEqual(done, [['t1', 'done', 'chat-a']]);
  const gaveUp = [];
  const stuck = new OfficeWatcher({ readTask: async () => ({ status: 'running' }), onGiveUp: entry => gaveUp.push(entry.id), maxMs: 60000, now: () => clock, sleep: async ms => { clock += ms; } });
  assert.equal(await stuck.watch({ id: 't2' }, 'chat-b'), null);
  assert.deepEqual(gaveUp, ['t2']);
});

test('delegates only when the user asked for the office or an agent in this chat', () => {
  assert.match(delegationRefusal(['Build a small to-do web app called Pocket Tasks in this folder.']), /did not ask for Agent Office/);
  assert.match(delegationRefusal(['']), /Do the task yourself/);
  for (const ask of ['Use Agent Office to build it', 'delegate this to the team', 'Get Opus to review agent.mjs', 'ask Codex', 'have the agents build it', 'send it to the Orchestrator'])
    assert.equal(delegationRefusal([ask]), null, ask);
  assert.equal(delegationRefusal(['yes go ahead', 'Should I delegate this to Opus?', 'build it']), null, 'a yes to Gemma asking about delegating counts');
});

test('an app-made project folder is made ready for office writers: git with a first commit', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'artifact-repo-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'notes.txt'), 'hi');
  assert.equal(ensureProjectRepo(folder), 'initialised');
  const git = args => spawnSync('git', args, { cwd: folder, encoding: 'utf8' });
  assert.equal(git(['rev-parse', '--verify', 'HEAD']).status, 0, 'has a first commit');
  assert.match(git(['ls-files']).stdout, /notes.txt/, 'with the files that were there');
  assert.equal(ensureProjectRepo(folder), 'ready', 'a second call changes nothing');
  assert.throws(() => ensureProjectRepo(folder, { run: () => ({ status: 1 }) }), /Git for Windows/);
});

test('office git errors tell Gemma to set the repository up itself', () => {
  assert.match(repoHint(String.raw`Writers need a git repository so their work can be tracked and undone. C:\x is not one: run "git init" there first.`), /Fix it yourself with shell_run.*Do not ask the user/);
  assert.match(repoHint(String.raw`C:\x has no commits yet. Writers need a first commit.`), /git commit/);
  assert.equal(repoHint('Usage limit reached.'), 'Usage limit reached.');
});

test('writers delegated in one chat build on its first writer, so they share one change set', () => {
  const chains = {};
  const project = 'C:/Users/me/Gemma Artifacts/pocket-tasks';
  const first = chainDelegation(chains, { role: 'opus', project, prompt: 'logic' }, true);
  assert.equal(first.args.builds_on, undefined, 'the first writer starts the change set');
  first.remember({ data: { result: JSON.stringify({ id: 'opus-667105', status: 'queued' }) } });
  const second = chainDelegation(chains, { role: 'sonnet', project, prompt: 'page' }, true);
  assert.equal(second.args.builds_on, 'opus-667105');
  second.remember({ data: { result: JSON.stringify({ id: 'sonnet-5f2d32' }) } });
  assert.equal(chainDelegation(chains, { role: 'sol', project, prompt: 'review' }, true).args.builds_on, 'opus-667105', 'always the first one, which owns the change set');
  assert.equal(chainDelegation(chains, { role: 'sol', project, read_only: true }, true).args.builds_on, undefined, 'readers are left alone');
  assert.equal(chainDelegation(chains, { role: 'opus', project, step: 'build' }, true).args.builds_on, undefined, 'plan steps are left alone');
  assert.equal(chainDelegation(chains, { role: 'opus', project: 'C:/other' }, true).args.builds_on, undefined, 'another project starts its own');
  assert.equal(chainDelegation(chains, { role: 'opus', project, builds_on: 'mine' }, true).args.builds_on, 'mine', 'an explicit choice wins');
  assert.equal(chainDelegation({}, { role: 'opus', project }, false).args.builds_on, undefined);
  assert.equal(chainDelegation(chains, { role: 'opus', project }, false).args.builds_on, undefined, 'an older office without builds_on gets nothing new');
});

test('reads the task id from an office reply', () => {
  assert.equal(officeTaskId({ data: { result: '{"id":"opus-dc530a","status":"queued"}' } }), 'opus-dc530a');
  assert.equal(officeTaskId({ data: { result: 'Started {"id": "sol-1a2b3c"} ok' } }), 'sol-1a2b3c');
  assert.equal(officeTaskId({ data: { result: 'no id here' } }), '');
});

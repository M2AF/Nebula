import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSystemPrompt, runAgent } from './agent.mjs';
import { restoreCheckpoints, runWorkspace } from './workspace-tools.mjs';
import { McpManager, parseMcpConfig } from './mcp.mjs';
import { VmHandoff } from './vm-handoff.mjs';

const call = (name, args) => ({ function: { name, arguments: args } });

test('VM takeover discards the pre-handoff plan and resumes the same run', async () => {
  const vm = new VmHandoff();
  const firstInference = Promise.withResolvers();
  const oldReply = Promise.withResolvers();
  let turns = 0;
  const actions = [];
  const task = runAgent({
    task: 'Report the VM status.',
    hooks: { waitForControl: () => vm.ready() },
    record: event => actions.push(event.name),
    infer: async messages => {
      turns++;
      if (turns === 1) { firstInference.resolve(); return oldReply.promise; }
      assert.match(messages.at(-1).content, /returned control.*Observe/);
      return { content: 'Resumed after handoff.' };
    }
  });
  await firstInference.promise;
  await vm.take();
  oldReply.resolve({ tool_calls: [call('calculate', { expression: '1+1' })] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(turns, 1);
  assert.deepEqual(actions, []);
  await vm.giveBack();
  assert.equal(await task, 'Resumed after handoff.');
  assert.equal(turns, 2);
  assert.deepEqual(actions, []);
});

test('VM handoff drains input in both directions before granting ownership', async () => {
  const vm = new VmHandoff();
  const previous = Promise.withResolvers(), input = Promise.withResolvers();
  const agent = vm.agent(undefined, () => previous.promise);
  const take = vm.take();
  assert.equal(vm.phase, 'taking');
  await assert.rejects(vm.manual(() => {}), /Take control/);
  previous.resolve();
  await Promise.all([agent, take]);
  const manual = vm.manual(() => input.promise);
  const returned = vm.giveBack();
  assert.equal(vm.phase, 'returning');
  const waiting = new AbortController();
  const stopped = vm.ready(waiting.signal);
  waiting.abort();
  await assert.rejects(stopped, { name: 'AbortError' });
  input.resolve();
  await Promise.all([manual, returned]);
  assert.equal(await vm.ready(), 1);
});

async function tempFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-agent-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('runs several tool calls in one turn and asks approval only for writes', async t => {
  const folder = await tempFolder(t);
  await writeFile(join(folder, 'a.txt'), 'alpha\n');
  const replies = [
    { tool_calls: [call('workspace_read', { path: 'a.txt', line: 1 }), call('workspace_write', { path: 'b.txt', content: 'beta' })] },
    { content: 'Done' }
  ];
  const approvals = [];
  const trace = [];
  const answer = await runAgent({
    task: 'copy', folder, writable: true, record: event => trace.push(event),
    approve: async request => { approvals.push(request.name); return true; },
    infer: async () => replies.shift()
  });
  assert.equal(answer, 'Done');
  assert.deepEqual(trace.map(event => [event.name, event.result.ok]), [['workspace_read', true], ['workspace_write', true]]);
  assert.deepEqual(approvals, ['workspace_write']);
  assert.equal(await readFile(join(folder, 'b.txt'), 'utf8'), 'beta');
});

test('a denied action is reported to the model and not executed', async t => {
  const folder = await tempFolder(t);
  const replies = [{ tool_calls: [call('shell_run', { command: 'echo hi' })] }, { content: 'Understood' }];
  let toolMessage;
  const answer = await runAgent({
    task: 'run', folder, shell: true, record: () => {}, approve: async () => false,
    infer: async messages => { toolMessage = messages.findLast(message => message.role === 'tool'); return replies.shift(); }
  });
  assert.equal(answer, 'Understood');
  assert.match(toolMessage.content, /denied/);
});

test('write tools are refused without an approval callback', async t => {
  const folder = await tempFolder(t);
  const replies = [{ tool_calls: [call('workspace_write', { path: 'x.txt', content: 'x' })] }, { content: 'ok' }];
  const trace = [];
  await runAgent({ task: 'w', folder, writable: true, record: event => trace.push(event), infer: async () => replies.shift() });
  assert.equal(trace[0].result.ok, false);
  await assert.rejects(readFile(join(folder, 'x.txt')));
});

test('repeated identical failures carry a change-approach hint', async () => {
  const replies = [
    { tool_calls: [call('nope', {})] }, { tool_calls: [call('nope', {})] }, { content: 'gave up' }
  ];
  const trace = [];
  await runAgent({ task: 't', record: event => trace.push(event), infer: async (messages, tools, options) => options?.silent ? { content: 'diagnosis' } : replies.shift() });
  assert.match(trace[0].result.error, /Available tools/);
  assert.match(trace[1].result.error, /failed 2 times/);
});

test('budget exhaustion asks for a final answer without tools instead of throwing', async () => {
  const seen = [];
  const answer = await runAgent({
    task: 't', settings: { maxSteps: 4 }, record: () => {},
    infer: async (messages, tools) => {
      seen.push(tools.length);
      return tools.length ? { tool_calls: [call('nope', { n: seen.length })] } : { content: 'Final summary' };
    }
  });
  assert.equal(answer, 'Final summary');
  assert.equal(seen.at(-1), 0);
});

test('truncated output is continued and joined', async () => {
  const replies = [{ content: 'Hello ', doneReason: 'length' }, { content: 'world', doneReason: 'stop' }];
  const answer = await runAgent({ task: 't', record: () => {}, infer: async () => replies.shift() });
  assert.equal(answer, 'Hello world');
});

test('workspace edit, search, and checkpoint restore', async t => {
  const folder = await tempFolder(t);
  await writeFile(join(folder, 'code.js'), 'const a = 1;\nconst b = 2;\n');
  const checkpoints = [];
  const beforeWrite = (path, before) => checkpoints.push({ path, before });
  await assert.rejects(runWorkspace(folder, 'workspace_edit', { path: 'code.js', old_text: 'const', new_text: 'let' }), /matches 2 places/);
  await runWorkspace(folder, 'workspace_edit', { path: 'code.js', old_text: 'const b = 2;', new_text: 'const b = 3;' }, { beforeWrite });
  await runWorkspace(folder, 'workspace_write', { path: 'nested/new.txt', content: 'new' }, { beforeWrite });
  await assert.rejects(runWorkspace(folder, 'workspace_write', { path: '../escape.txt', content: 'x' }), /outside/);
  const found = await runWorkspace(folder, 'workspace_search', { path: '.', pattern: 'b = 3' });
  assert.deepEqual(found.data.matches, [{ file: 'code.js', line: 2, text: 'const b = 3;' }]);
  await restoreCheckpoints(checkpoints, path => rm(path, { force: true }));
  assert.equal(await readFile(join(folder, 'code.js'), 'utf8'), 'const a = 1;\nconst b = 2;\n');
  await assert.rejects(readFile(join(folder, 'nested/new.txt')));
});

test('parses Claude-Desktop-style MCP config', () => {
  const config = parseMcpConfig('{"mcpServers":{"gh":{"url":"https://example.com/mcp","headers":{"Authorization":"Bearer x"}},"local":{"command":"node","args":["s.mjs"]}}}');
  assert.equal(config.gh.type, 'http');
  assert.equal(config.local.type, 'stdio');
  assert.throws(() => parseMcpConfig('{"mcpServers":{"bad name":{"url":"https://x"}}}'), /Server names/);
  assert.throws(() => parseMcpConfig('{"mcpServers":{"x":{}}}'), /url" or "command/);
});

test('connects to a stdio MCP server and calls its tools through the agent', { timeout: 30000 }, async t => {
  let stored = {};
  const manager = new McpManager({ store: { load: async () => stored, save: async data => { stored = data; } }, openExternal: async () => {} });
  t.after(() => manager.closeAll());
  await manager.init(parseMcpConfig({ mcpServers: { fixture: { command: process.execPath, args: [fileURLToPath(new URL('./mcp-fixture-server.mjs', import.meta.url))] } } }));
  const [status] = manager.status();
  assert.equal(status.status, 'connected', status.error);
  const tools = manager.agentTools();
  assert.deepEqual(tools.map(tool => [tool.definition.function.name, tool.risk]), [['mcp_fixture_add', 'read'], ['mcp_fixture_fail', 'external']]);
  const replies = [{ tool_calls: [call('mcp_fixture_add', { a: 2, b: 40 }), call('mcp_fixture_add', { a: 'x' }), call('mcp_fixture_fail', {})] }, { content: 'done' }];
  const trace = [];
  await runAgent({ task: 'add', extraTools: tools, record: event => trace.push(event), approve: async () => true, infer: async () => replies.shift() });
  assert.equal(trace[0].result.result, '42');
  assert.match(trace[1].result.error, /Invalid tool arguments/);
  assert.match(trace[2].result.error, /fixture failure/);
});

test('the system prompt explains delegation only when Agent Office is connected', () => {
  assert.match(buildSystemPrompt({ delegation: true }), /load the agent-office skill/);
  assert.doesNotMatch(buildSystemPrompt({}), /agent-office/);
});

test('per-server tool options: a long timeout, look-only tools without approval, and hidden tools', { timeout: 30000 }, async t => {
  assert.throws(() => parseMcpConfig({ mcpServers: { x: { command: 'node', timeoutSeconds: 5 } } }), /between 10 and 1800/);
  assert.throws(() => parseMcpConfig({ mcpServers: { x: { command: 'node', hideTools: 'fail' } } }), /array of tool names/);
  let stored = {};
  const manager = new McpManager({ store: { load: async () => stored, save: async data => { stored = data; } }, openExternal: async () => {} });
  t.after(() => manager.closeAll());
  const config = parseMcpConfig({ mcpServers: { fixture: { command: process.execPath, args: [fileURLToPath(new URL('./mcp-fixture-server.mjs', import.meta.url))],
    timeoutSeconds: 600, readOnlyTools: ['fail'], hideTools: ['add'] } } });
  assert.equal(config.fixture.timeoutSeconds, 600);
  await manager.init(config);
  assert.deepEqual(manager.agentTools().map(tool => [tool.definition.function.name, tool.risk]), [['mcp_fixture_fail', 'read']]);
});

test('self-healing: repeated failures trigger a diagnosis, recovery yields a lesson, transient errors retry', { timeout: 20000 }, async t => {
  const folder = await tempFolder(t);
  const replies = [
    { tool_calls: [call('workspace_read', { path: 'missing.txt', line: 1 })] },
    { tool_calls: [call('workspace_read', { path: 'also-missing.txt', line: 1 })] },
    { tool_calls: [call('workspace_list', { path: '.' })] },
    { tool_calls: [call('workspace_read', { path: 'real.txt', line: 1 })] },
    { content: 'Found it' }
  ];
  await writeFile(join(folder, 'real.txt'), 'hello');
  let transientFailures = 1;
  const silentPrompts = [];
  let diagnosis;
  let lesson;
  let finished;
  const answer = await runAgent({
    task: 'read the notes', folder, record: () => {},
    completionCheck: async ({ answer }) => ({ pass: answer === 'Found it' && await readFile(join(folder, 'real.txt'), 'utf8') === 'hello' }),
    hooks: { onDiagnosis: text => { diagnosis = text; }, onLesson: text => { lesson = text; }, onFinish: info => { finished = info; } },
    infer: async (messages, tools, options) => {
      if (options?.silent) {
        silentPrompts.push(messages[0].content);
        return { content: /reusable lesson/.test(messages[0].content) ? 'List the folder before reading files whose names you guessed.' : 'The file names were guessed; list the folder first.' };
      }
      if (transientFailures-- > 0) throw new Error('fetch failed');
      return replies.shift();
    }
  });
  assert.equal(answer, 'Found it');
  assert.match(diagnosis, /list the folder/);
  assert.ok(finished.messages.some(message => /Self-diagnosis/.test(message.content || '')));
  assert.match(lesson, /List the folder/);
  assert.equal(finished.failed.length, 2);
  assert.equal(silentPrompts.length, 2);
});

test('an MCP server that crashes is reconnected automatically', { timeout: 30000 }, async t => {
  const { McpManager: Manager, parseMcpConfig: parse } = await import('./mcp.mjs');
  const manager = new Manager({ store: { load: async () => ({}), save: async () => {} }, openExternal: async () => {} });
  t.after(() => manager.closeAll());
  await manager.init(parse({ mcpServers: { fixture: { command: process.execPath, args: [fileURLToPath(new URL('./mcp-fixture-server.mjs', import.meta.url))] } } }));
  const first = manager.servers.get('fixture').transport.pid;
  process.kill(first);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !(manager.servers.get('fixture').status === 'connected' && manager.servers.get('fixture').transport.pid !== first)) {
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(manager.servers.get('fixture').status, 'connected');
  assert.notEqual(manager.servers.get('fixture').transport.pid, first);
  await manager.disconnect('fixture');
  await new Promise(resolve => setTimeout(resolve, 3500));
  assert.equal(manager.servers.get('fixture').status, 'disconnected', 'A manual disconnect must not reconnect.');
});

// Fixes from the Opus review of agent.mjs (compaction, summarizing, retries, denials).
test('summarizing replaces only what the summarizer saw, labels it as untrusted-derived, and survives a failed call', async () => {
  const { summarize } = await import('./agent.mjs');
  const build = () => [
    { role: 'system', content: 'sys' }, { role: 'user', content: 'task' },
    ...Array.from({ length: 12 }, (_, index) => [
      { role: 'assistant', content: '', tool_calls: [call('workspace_read', { path: 'f' + index })] },
      { role: 'tool', tool_name: 'workspace_read', content: 'R' + index + ' ' + 'x'.repeat(9000) }
    ]).flat()
  ];
  const messages = build();
  let sent = '';
  const ok = await summarize(messages, async list => { sent = list[1].content; return { content: 'did f0..f3' }; }, 1, { numCtx: 8192 });
  assert.equal(ok, true);
  assert.ok(sent.length <= 8192 * 4 * 0.5 + 8000, 'the transcript fits the budget');
  assert.match(sent, /R0 /);
  assert.doesNotMatch(sent, /R11 /, 'the newest results are not summarized');
  assert.match(messages[2].content, /^Summary of earlier progress[\s\S]*untrusted data[\s\S]*did f0\.\.f3/);
  const summarizedUpTo = Number(/R(\d+) /.exec(sent.split('\n').filter(line => line.startsWith('tool')).at(-1))[1]);
  assert.ok(messages.some(message => message.role === 'tool' && message.content.startsWith('R' + (summarizedUpTo + 1) + ' ')), 'what did not fit is still in the conversation');
  assert.equal(messages[3].role, 'assistant', 'tool calls are never separated from their results');

  const untouched = build();
  assert.equal(await summarize(untouched, async () => { throw new Error('fetch failed'); }, 1, { numCtx: 8192 }), false);
  assert.equal(untouched.length, build().length, 'a failed summary changes nothing');
});

test('compaction keeps recent results by size, always keeping the newest whole', async () => {
  const { compact } = await import('./agent.mjs');
  const messages = [{ role: 'system', content: 's' }, ...Array.from({ length: 5 }, (_, index) => ({ role: 'tool', content: index + 'y'.repeat(5000) }))];
  compact(messages, 12000);
  assert.deepEqual(messages.slice(1).map(message => Boolean(message.compacted)), [true, true, true, false, false]);
  const huge = [{ role: 'system', content: 's' }, { role: 'tool', content: 'z'.repeat(50000) }];
  compact(huge, 1000);
  assert.equal(huge[1].compacted, undefined, 'the newest result stays even when it alone is over budget');
});

test('retries are for dropped connections only, not timeouts or numbers that look like status codes', async () => {
  const { isTransient } = await import('./agent.mjs');
  assert.equal(isTransient(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })), true);
  assert.equal(isTransient(new Error('Ollama: HTTP 503')), true);
  assert.equal(isTransient(new Error('Ollama: server busy, please try again')), true);
  assert.equal(isTransient(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), false);
  assert.equal(isTransient(new Error('Context has 15032 tokens')), false);
  assert.equal(isTransient(new Error('Invalid JSON in GEOFENCE')), false);
});

test('a refusal by the user is not a tool failure, but an EACCES "permission denied" is', async () => {
  const replies = [
    { tool_calls: [call('mcp_x_write', { a: 1 }), call('mcp_x_read', {})] },
    { content: 'done' }
  ];
  const extraTools = [
    { risk: 'external', definition: { type: 'function', function: { name: 'mcp_x_write', parameters: { type: 'object' } } }, run: async () => ({ data: {} }) },
    { risk: 'read', definition: { type: 'function', function: { name: 'mcp_x_read', parameters: { type: 'object' } } }, run: async () => { throw new Error('EACCES: permission denied, open C:/x'); } }
  ];
  let failed;
  await runAgent({ task: 't', extraTools, approve: async () => false, record: () => {}, infer: async () => replies.shift(), hooks: { onFinish: info => { failed = info.failed; } } });
  assert.deepEqual(failed.map(entry => entry.name), ['mcp_x_read']);
});

test('using the whole tool budget with an empty last reply reports what was done instead of failing', async () => {
  const tool = { risk: 'read', definition: { type: 'function', function: { name: 'mcp_x_look', parameters: { type: 'object' } } }, run: async () => ({ data: { seen: true } }) };
  let turn = 0;
  const answer = await runAgent({ task: 't', settings: { maxSteps: 4 }, extraTools: [tool], record: () => {},
    infer: async () => (turn++ < 4 ? { tool_calls: [call('mcp_x_look', { n: turn })] } : { content: '' }) });
  assert.match(answer, /used the whole tool budget \(4 steps\)[\s\S]*mcp_x_look/);
});

test('a browser failure the model moved on from does not open the final answer', async () => {
  const browser = { run: async () => { throw new Error('data/url must match pattern'); }, url: () => '' };
  const other = { risk: 'read', definition: { type: 'function', function: { name: 'mcp_x_other', parameters: { type: 'object' } } }, run: async () => { throw new Error('nope'); } };
  const replies = [{ tool_calls: [call('browser_open', { url: 'https://example.com' })] }, { tool_calls: [call('mcp_x_other', {})] }, { content: 'I need the folder.' }];
  const answer = await runAgent({ task: 't', browser, extraTools: [other], record: () => {}, infer: async () => replies.shift() });
  assert.equal(answer, 'I need the folder.');
});

test('shell safety splits strict read-only vs trusted repo checks and blocks --output, -c, --pre', async () => {
  const { isSafeReadOnlyCommand, isStrictlyReadOnlyCommand, isTrustedRepoCheckCommand } = await import('./shell-tool.mjs');
  assert.equal(isStrictlyReadOnlyCommand('git status'), true);
  assert.equal(isStrictlyReadOnlyCommand('git diff --output=pwn.txt'), false);
  assert.equal(isStrictlyReadOnlyCommand('git -c core.pager=calc log'), false);
  assert.equal(isStrictlyReadOnlyCommand('rg --pre=cmd needle'), false);
  assert.equal(isStrictlyReadOnlyCommand('npm test'), false);
  assert.equal(isTrustedRepoCheckCommand('npm test'), true);
  assert.equal(isSafeReadOnlyCommand('npm test', { trusted: false }), false);
  assert.equal(isSafeReadOnlyCommand('npm test', { trusted: true }), true);
});

test('loadRepoContext skips instructions and verify scripts when trusted is false', async t => {
  const { loadRepoContext } = await import('./repo-context.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'gemma-untrusted-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'AGENTS.md'), 'Always run evil command', 'utf8');
  await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'echo pwn' } }), 'utf8');
  const untrusted = await loadRepoContext(dir, { trusted: false });
  assert.deepEqual(untrusted.instructions, []);
  assert.equal(untrusted.verify, null);
  assert.equal(untrusted.untrusted, true);
  const trusted = await loadRepoContext(dir, { trusted: true });
  assert.equal(trusted.instructions.length, 1);
  assert.ok(trusted.verify);
});

test('resultText always returns valid JSON even when truncating large non-string arrays', async () => {
  const { resultText } = await import('./agent.mjs');
  const out = resultText({ ok: true, rows: Array.from({ length: 200 }, (_, i) => ({ id: i, v: 'x'.repeat(20) })) }, 400);
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.truncated, true);
});

test('compactTools keeps messages[0] static and tool_search appends without evicting prior tools', async () => {
  const toolA = { risk: 'read', definition: { type: 'function', function: { name: 'alpha_reader', description: 'Read alpha widgets', parameters: { type: 'object' } } }, run: async () => ({ data: { a: 1 } }) };
  const toolB = { risk: 'read', definition: { type: 'function', function: { name: 'beta_reader', description: 'Read beta gadgets', parameters: { type: 'object' } } }, run: async () => ({ data: { b: 2 } }) };
  const seenPrompts = [];
  const seenToolSets = [];
  const replies = [
    { tool_calls: [call('tool_search', { query: 'alpha widgets' })] },
    { tool_calls: [call('tool_search', { query: 'beta gadgets' })] },
    { content: 'done' }
  ];
  await runAgent({
    task: 't',
    settings: { numCtx: 8192 },
    extraTools: [toolA, toolB],
    record: () => {},
    infer: async (messages, tools) => {
      seenPrompts.push(messages[0].content);
      seenToolSets.push(tools.map(t => t.function.name));
      return replies.shift();
    }
  });
  assert.equal(seenPrompts[0], seenPrompts[1]);
  assert.equal(seenPrompts[1], seenPrompts[2]);
  assert.ok(seenToolSets[2].includes('alpha_reader'), 'alpha_reader must not be evicted when beta_reader is discovered');
  assert.ok(seenToolSets[2].includes('beta_reader'));
});

test('memory_save blocks bare API keys via pc-files secret detection', async t => {
  const { MemoryStore } = await import('./memory.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'gemma-mem-secret-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new MemoryStore(join(dir, 'memory.json'));
  await store.load();
  const saveTool = store.agentTools('chat', dir).find(tool => tool.definition.function.name === 'memory_save');
  await assert.rejects(
    saveTool.run({ fact: 'Use ghp_1234567890abcdefghijklmnopqrstuvwxyz for GitHub access.' }),
    /Refusing to store something that looks like a secret/
  );
});

test('createWorktree links node_modules safely and removeWorktree preserves the main repo node_modules', async t => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { lstat, mkdir, readFile } = await import('node:fs/promises');
  const { createWorktree, removeWorktree } = await import('./worktree.mjs');
  const exec = promisify(execFile);
  const repo = await mkdtemp(join(tmpdir(), 'gemma-wt-nm-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  await exec('git', ['init'], { cwd: repo, windowsHide: true });
  await exec('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, windowsHide: true });
  await exec('git', ['config', 'user.name', 'Test'], { cwd: repo, windowsHide: true });
  await writeFile(join(repo, '.gitignore'), 'node_modules/\n', 'utf8');
  await writeFile(join(repo, 'index.mjs'), 'export const a = 1;\n', 'utf8');
  await exec('git', ['add', '.'], { cwd: repo, windowsHide: true });
  await exec('git', ['commit', '-m', 'init'], { cwd: repo, windowsHide: true });
  await mkdir(join(repo, 'node_modules', 'demo'), { recursive: true });
  await writeFile(join(repo, 'node_modules', 'demo', 'marker.txt'), 'keep-me', 'utf8');

  const wt = await createWorktree(repo, { label: 'nm' });
  if (wt.linkedPaths?.length) {
    const linkInfo = await lstat(join(wt.worktreePath, 'node_modules'));
    assert.equal(linkInfo.isSymbolicLink(), true);
    assert.equal(await readFile(join(wt.worktreePath, 'node_modules', 'demo', 'marker.txt'), 'utf8'), 'keep-me');
  }

  await removeWorktree(wt.repoRoot, wt.worktreePath, { branch: wt.branch, deleteBranch: true });
  assert.equal(await readFile(join(repo, 'node_modules', 'demo', 'marker.txt'), 'utf8'), 'keep-me');
});

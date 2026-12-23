import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { buildTurnContext, compact, formatTodoItems, parseTodoItems, runAgent, todoTool } from './agent.mjs';
import { createBackgroundShellTools, dropBlanketCommandGrants, isSafeReadOnlyCommand, outsideWorkspacePaths, permissionKey, runShell } from './shell-tool.mjs';
import { formatRepoContext, loadRepoContext } from './repo-context.mjs';
import { exploreSubagentTool, reviewSubagentTool } from './subagent.mjs';
import { applyWorktree, createWorktree, findGitRoot, inspectWorktree, removeWorktree } from './worktree.mjs';
import { runBestOfN } from './best-of-n.mjs';

const execFileAsync = promisify(execFile);

const call = (name, args) => ({ function: { name, arguments: args } });

async function tempFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-coding-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('isSafeReadOnlyCommand allows read-only inspection and test commands, and rejects mutating or chained commands', () => {
  for (const safe of [
    'git status',
    'git diff --stat',
    'git log -n 5 --oneline',
    'git branch --show-current',
    'git branch -a',
    'node --test agent.test.mjs',
    'node --check agent.mjs',
    'node --version',
    'npm test',
    'npm run lint',
    'npm run typecheck',
    'npx tsc --noEmit',
    'npx vitest run',
    'npx eslint src',
    'pytest tests/',
    'cargo check',
    'go test ./...',
    'rg TODO src'
  ]) {
    assert.equal(isSafeReadOnlyCommand(safe), true, 'expected safe: ' + safe);
  }

  for (const unsafe of [
    '',
    'echo hi',
    'git push origin main',
    'git commit -m "x"',
    'git branch -D feature',
    'git branch new-branch',
    'git checkout -b x',
    'node -e "process.exit(1)"',
    'node script.mjs',
    'npm install lodash',
    'npm test && rm -rf .',
    'git status; echo pwned',
    'git log | head',
    'git status > out.txt',
    'git status\nrm -rf .',
    'npx eslint --fix .',
    'npx prettier --write .',
    'git log $(whoami)'
  ]) {
    assert.equal(isSafeReadOnlyCommand(unsafe), false, 'expected unsafe: ' + unsafe);
  }
});

test('autoApproveReadOnlyShell skips approval for safe read-only commands and still prompts for others', async t => {
  const folder = await tempFolder(t);
  const replies = [
    { tool_calls: [call('shell_run', { command: 'node --version' })] },
    { tool_calls: [call('shell_run', { command: 'echo hi' })] },
    { content: 'Done' }
  ];
  const asked = [];
  const trace = [];
  const answer = await runAgent({
    task: 'check node',
    folder,
    shell: true,
    autoApproveReadOnlyShell: true,
    record: event => trace.push(event),
    approve: async req => { asked.push(req.args.command); return false; },
    infer: async () => replies.shift()
  });
  assert.equal(answer, 'Done');
  assert.deepEqual(asked, ['echo hi']);
  assert.equal(trace[0].result.ok, true);
  assert.match(trace[0].result.output, /^v\d+\./);
  assert.equal(trace[1].result.ok, false);
  assert.match(trace[1].result.error, /denied/);
});

test('outsideWorkspacePaths finds locations outside the workspace and leaves ordinary commands alone', () => {
  const folder = 'C:\\Users\\me\\Projects\\My App';
  for (const inside of [
    'npm test',
    'node --test agent.test.mjs',
    'git log --format="%H %s" -n 3',
    'git diff HEAD~1',
    'node "C:\\Users\\me\\Projects\\My App\\src\\demo.mjs"',
    "Get-ChildItem 'c:\\users\\me\\projects\\my app\\src'",
    'Get-Content src\\..\\README.md',
    'echo "Option A: keep it... or not"',
    'curl https://example.com/a/../b',
    '$env:NODE_ENV = "test"; npm test'
  ]) assert.deepEqual(outsideWorkspacePaths(inside, folder), [], 'expected inside: ' + inside);

  const cases = [
    ['mkdir "C:\\Users\\me\\Documents\\Skill-Library-Test"', 'C:\\Users\\me\\Documents\\Skill-Library-Test'],
    ['cd C:\\Users\\me\\Documents\\Test; dir', 'C:\\Users\\me\\Documents\\Test'],
    ['echo "x" > D:/notes/out.txt', 'D:/notes/out.txt'],
    ['cd ..', '..'],
    ['Copy-Item src\\a.txt ..\\..\\b.txt', '..\\..\\b.txt'],
    ['Set-Content $env:USERPROFILE\\x.txt hi', '$env:USERPROFILE\\x.txt'],
    ['Remove-Item ~/notes.txt', '~/notes.txt'],
    ['Get-ChildItem \\\\server\\share', '\\\\server\\share'],
    ['Set-ItemProperty HKCU:\\Software\\X -Name a -Value 1', 'HKCU:\\Software\\X'],
    ['D: ; del notes.txt', 'D:']
  ];
  for (const [command, path] of cases) assert.deepEqual(outsideWorkspacePaths(command, folder), [path], 'expected outside: ' + command);
  assert.deepEqual(outsideWorkspacePaths('cd ..', ''), []);
});

test('command approvals are remembered per command and folder, and blanket command grants are dropped', () => {
  assert.equal(permissionKey('workspace_write', undefined, 'C:\\a'), 'workspace_write');
  assert.equal(permissionKey('shell_run', '  npm   test ', 'C:\\a'), 'shell_run: npm test (in C:\\a)');
  assert.equal(permissionKey('shell_start', 'npm run dev', ''), 'shell_start: npm run dev (in no folder)');
  assert.equal(permissionKey('verify_gate', 'npm test', 'C:\\a'), 'verify_gate: npm test (in C:\\a)');
  const permissions = { shell_run: 'allow', shell_start: 'allow', workspace_edit: 'allow', 'shell_run: npm test (in C:\\a)': 'allow' };
  assert.deepEqual(dropBlanketCommandGrants(permissions), ['shell_run', 'shell_start']);
  assert.deepEqual(permissions, { workspace_edit: 'allow', 'shell_run: npm test (in C:\\a)': 'allow' });
  assert.deepEqual(dropBlanketCommandGrants({}), []);
});

test('a command that reaches outside the workspace always asks, even when it is read-only', async t => {
  const folder = await tempFolder(t);
  const outside = join(folder, '..');
  const replies = [
    { tool_calls: [call('shell_run', { command: 'git status' })] },
    { tool_calls: [call('shell_run', { command: 'Get-ChildItem "' + outside + '"' })] },
    { content: 'Done' }
  ];
  const asked = [];
  await runAgent({
    task: 'look around', folder, shell: true, autoApproveReadOnlyShell: true, record: () => {},
    approve: async request => { asked.push(request); return false; },
    infer: async () => replies.shift()
  });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].alwaysAsk, true);
  assert.match(asked[0].title, /outside the workspace/);
  assert.ok(asked[0].detail.includes(outside), asked[0].detail);
});

test('shell file writes are UTF-8 that Node can run', { skip: process.platform !== 'win32' }, async t => {
  const folder = await tempFolder(t);
  const result = await runShell({ command: `echo "console.log('ALPHA,BETA,GAMMA é')" > demo.mjs; Set-Content -Path note.txt -Value 'café'` }, { cwd: folder });
  assert.equal(result.data.exitCode, 0, result.data.output);
  const demo = await readFile(join(folder, 'demo.mjs'));
  assert.deepEqual([...demo.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal((await execFileAsync(process.execPath, [join(folder, 'demo.mjs')])).stdout.trim(), 'ALPHA,BETA,GAMMA é');
  assert.equal((await readFile(join(folder, 'note.txt'), 'utf8')).replace(/^\uFEFF/, '').trim(), 'café');
});

test('loadRepoContext loads AGENTS.md and .gemma/instructions.md with secret redaction and formats into turn context', async t => {
  const folder = await tempFolder(t);
  await mkdir(join(folder, '.gemma'), { recursive: true });
  const fakeSecret = 'password=' + 'example-placeholder-value';
  await writeFile(join(folder, 'AGENTS.md'), 'Always run npm test.\n' + fakeSecret + '\n');
  await writeFile(join(folder, '.gemma/instructions.md'), 'Keep edits minimal.\n');

  const repo = await loadRepoContext(folder);
  assert.deepEqual(repo.instructions.map(entry => entry.file), ['AGENTS.md', '.gemma/instructions.md']);
  assert.match(repo.instructions[0].text, /\[redacted\]/);
  assert.doesNotMatch(repo.instructions[0].text, /example-placeholder-value/);
  assert.equal(repo.git, null);

  const formatted = formatRepoContext(repo);
  assert.match(formatted, /Project instructions from AGENTS\.md/);
  assert.match(formatted, /Keep edits minimal/);

  const turnCtx = buildTurnContext({ repoContext: repo });
  assert.match(turnCtx, /Always run npm test/);
});

test('explore_codebase subagent runs read-only workspace tools on the same model and blocks write tools', async t => {
  const folder = await tempFolder(t);
  await writeFile(join(folder, 'math.mjs'), 'export const add = (a, b) => a + b;\n');

  const subReplies = [
    { tool_calls: [call('workspace_glob', { pattern: '*.mjs' }), call('workspace_write', { path: 'bad.txt', content: 'no' })] },
    { tool_calls: [call('workspace_read', { path: 'math.mjs', line: 1 })] },
    { content: 'Found math.mjs exporting add(a, b) on line 1.' }
  ];
  const seenSilent = [];
  const sharedInfer = async (messages, tools, options) => {
    seenSilent.push(Boolean(options?.silent));
    return subReplies.shift();
  };

  const mainReplies = [
    { tool_calls: [call('explore_codebase', { question: 'Where is add defined?' })] },
    { content: 'add is in math.mjs line 1.' }
  ];
  const trace = [];
  const statuses = [];
  const answer = await runAgent({
    task: 'find add',
    folder,
    extraTools: [exploreSubagentTool({ folder, infer: sharedInfer, onStatus: text => statuses.push(text) })],
    record: event => trace.push(event),
    infer: async () => mainReplies.shift()
  });

  assert.equal(answer, 'add is in math.mjs line 1.');
  assert.equal(trace[0].name, 'explore_codebase');
  assert.equal(trace[0].result.ok, true);
  assert.match(trace[0].result.answer, /math\.mjs/);
  assert.deepEqual(trace[0].result.filesRead, ['math.mjs']);
  assert.equal(trace[0].result.steps, 2);
  assert.ok(seenSilent.every(Boolean), 'subagent calls must run silently on the shared model');
  assert.ok(statuses.length >= 2);
});

test('compact collapses stale workspace_read results for files edited later while keeping fresh reads', () => {
  const big = 'x'.repeat(1200);
  const messages = [
    { role: 'user', content: 'edit a.js' },
    { role: 'tool', tool_name: 'workspace_read', content: JSON.stringify({ ok: true, path: 'a.js', text: big }) },
    { role: 'tool', tool_name: 'workspace_read', content: JSON.stringify({ ok: true, path: 'b.js', text: big }) },
    { role: 'tool', tool_name: 'workspace_edit', content: JSON.stringify({ ok: true, path: 'a.js', status: 'edited' }) },
    { role: 'tool', tool_name: 'workspace_read', content: JSON.stringify({ ok: true, path: 'a.js', text: big }) }
  ];

  compact(messages, 50000);
  assert.equal(messages[1].compacted, true, 'earlier read of edited a.js should be collapsed');
  assert.match(messages[1].content, /"stale":true/);
  assert.equal(messages[2].compacted, undefined, 'untouched b.js read should stay intact');
  assert.equal(messages[4].compacted, undefined, 'newer read after the edit should stay intact');
});

test('todo_write updates hooks.onTodos and stays pinned outside compact() truncation', async t => {
  const folder = await tempFolder(t);
  const seenTodos = [];
  const replies = [
    { tool_calls: [call('todo_write', { items: [
      { id: '1', text: 'Inspect files', status: 'completed' },
      { id: '2', text: 'Fix bug', status: 'in_progress' }
    ] })] },
    { content: 'Checklist updated.' }
  ];
  const answer = await runAgent({
    task: 'plan work',
    folder,
    record: () => {},
    hooks: { onTodos: items => seenTodos.push(items) },
    infer: async () => replies.shift()
  });
  assert.equal(answer, 'Checklist updated.');
  assert.equal(seenTodos.length, 1);
  assert.equal(seenTodos[0][1].status, 'in_progress');

  const longTodo = JSON.stringify({ ok: true, items: Array.from({ length: 15 }, (_, i) => ({ id: String(i), text: 'Step ' + i + ' ' + 'a'.repeat(60), status: 'pending' })) });
  const bigRead = JSON.stringify({ ok: true, path: 'big.txt', text: 'y'.repeat(1200) });
  const messages = [
    { role: 'user', content: 'work' },
    { role: 'tool', tool_name: 'todo_write', content: longTodo },
    { role: 'tool', tool_name: 'workspace_read', content: bigRead },
    { role: 'tool', tool_name: 'workspace_read', content: bigRead }
  ];
  compact(messages, 100);
  assert.equal(messages[1].compacted, undefined, 'latest todo_write must remain pinned');
  assert.equal(messages[2].compacted, true, 'older non-todo tool result should still compact');
});

test('todo_write advertises flat string steps and still accepts the earlier object items', async t => {
  // Ollama drops Gemma 4 tool calls holding an array of several objects; the advertised schema must stay flat.
  assert.equal(todoTool.function.parameters.properties.items.items.type, 'string');
  assert.deepEqual(parseTodoItems(['[x] Inspect files', '[>] Fix bug', '[ ] Run tests', '[~] Review', 'Report back', '[]Empty mark']), [
    { id: '1', text: 'Inspect files', status: 'completed' }, { id: '2', text: 'Fix bug', status: 'in_progress' },
    { id: '3', text: 'Run tests', status: 'pending' }, { id: '4', text: 'Review', status: 'in_progress' },
    { id: '5', text: 'Report back', status: 'pending' }, { id: '6', text: 'Empty mark', status: 'pending' }
  ]);
  assert.deepEqual(parseTodoItems([{ id: 7, text: 'Old style', status: 'completed' }]), [{ id: '7', text: 'Old style', status: 'completed' }]);
  assert.deepEqual(formatTodoItems(parseTodoItems(['[x] A', '[>] B', '[ ] C'])), ['[x] A', '[>] B', '[ ] C']);

  const folder = await tempFolder(t);
  const seen = [];
  const results = [];
  const replies = [
    { tool_calls: [call('todo_write', { items: ['[x] Inspect files', '[>] Fix bug'] })] },
    { tool_calls: [call('todo_write', { items: [{ id: '1', text: 'Inspect files', status: 'completed' }, 42] })] },
    { content: 'Done.' }
  ];
  const answer = await runAgent({
    task: 'plan work', folder, record: event => results.push(event), hooks: { onTodos: items => seen.push(items) },
    infer: async () => replies.shift()
  });
  assert.equal(answer, 'Done.');
  assert.deepEqual(seen, [[{ id: '1', text: 'Inspect files', status: 'completed' }, { id: '2', text: 'Fix bug', status: 'in_progress' }]]);
  assert.deepEqual(results[0].result.items, ['[x] Inspect files', '[>] Fix bug']);
  assert.equal(results[1].result.ok, false, 'a number item is rejected by validation');
});

test('planOnly mode disables write tools and blocks mutating shell commands without prompting', async t => {
  const folder = await tempFolder(t);
  await writeFile(join(folder, 'app.mjs'), 'export const x = 1;\n');
  let promptCalls = 0;
  const replies = [
    { tool_calls: [call('workspace_write', { path: 'x.txt', content: 'nope' })] },
    { tool_calls: [call('shell_run', { command: 'echo mutate' })] },
    { tool_calls: [call('shell_run', { command: 'node --version' })] },
    { content: 'Proposed plan ready.' }
  ];
  const trace = [];
  const answer = await runAgent({
    task: 'make a plan',
    folder,
    writable: true,
    shell: true,
    planOnly: true,
    record: event => trace.push(event),
    approve: async () => { promptCalls++; return true; },
    infer: async () => replies.shift()
  });
  assert.equal(answer, 'Proposed plan ready.');
  assert.equal(promptCalls, 0);
  assert.equal(trace[0].result.ok, false);
  assert.match(trace[0].result.error, /unavailable/);
  assert.equal(trace[1].result.ok, false);
  assert.match(trace[1].result.error, /Plan mode is active/);
  assert.equal(trace[2].result.ok, true);
  assert.match(trace[2].result.output, /^v\d+\./);
});

test('promising a patch continues to real tools, then returns the verified result', async t => {
  const folder = await tempFolder(t);
  const replies = [
    { content: "I'll start the patch now." },
    { tool_calls: [call('workspace_write', { path: 'result.txt', content: 'done' })] },
    { content: 'Created result.txt.' }
  ];
  const messagesSeen = [];
  const answer = await runAgent({ task: 'Create result.txt', folder, writable: true, approve: async () => true, record: () => {},
    infer: async messages => { messagesSeen.push(messages.at(-1).content); return replies.shift(); } });
  assert.equal(answer, 'Created result.txt.');
  assert.equal(await readFile(join(folder, 'result.txt'), 'utf8'), 'done');
  assert.match(messagesSeen[1], /does not carry it out/);
});

test('action retries are bounded, preserve Plan mode, and leave explanations and code examples alone', async t => {
  const folder = await tempFolder(t);
  let turns = 0;
  const answer = await runAgent({ task: 'Update the page', folder, writable: true,
    infer: async () => { turns++; return { content: "I'll use workspace_patch to insert this." }; } });
  assert.equal(turns, 3);
  assert.match(answer, /not confirmed complete/);
  for (const entry of [
    { task: 'Explain how you would update the page', text: "I'll edit the HTML and run the tests." },
    { task: 'Update the page', text: 'Example:\n```text\nI will patch it now.\n```' },
    { task: 'Update the page', text: '> I will patch it now.\n\nThis is a quoted example.' },
    { task: 'Update the page', text: 'The requested changes are complete.' },
    { task: 'Update the page', text: 'I cannot proceed because the file is missing.' },
    { task: 'Update the page', text: "I'll edit it after you select Work normally.", planOnly: true }
  ]) {
    let calls = 0;
    assert.equal(await runAgent({ task: entry.task, folder, writable: true, planOnly: entry.planOnly,
      infer: async () => { calls++; return { content: entry.text }; } }), entry.text);
    assert.equal(calls, 1);
  }
});

test('stopping to ask whether to proceed, once work has started, is nudged back to the task', async t => {
  const folder = await tempFolder(t);
  await writeFile(join(folder, 'brief.txt'), 'site notes');
  const replies = [
    { tool_calls: [call('workspace_read', { path: 'brief.txt', line: 1 })] },
    { content: 'I have read the notes.\n\nWould you like me to proceed with this delegation now, or audit the design first?' },
    { tool_calls: [call('workspace_write', { path: 'result.txt', content: 'done' })] },
    { content: 'Created result.txt.' }
  ];
  const seen = [];
  const answer = await runAgent({ task: 'Use the notes and create result.txt', folder, writable: true, approve: async () => true, record: () => {},
    infer: async messages => { seen.push(messages.at(-1).content); return replies.shift(); } });
  assert.equal(answer, 'Created result.txt.');
  assert.match(seen[2], /do not ask whether to proceed/);

  // Before any tool is used (ordinary conversation), and when the question is asked again after a nudge, it stands.
  let calls = 0;
  assert.equal(await runAgent({ task: 'hi', folder, infer: async () => { calls++; return { content: 'Hello! Would you like me to help with something?' }; } }),
    'Hello! Would you like me to help with something?');
  assert.equal(calls, 1);
  const again = [
    { tool_calls: [call('workspace_read', { path: 'brief.txt', line: 1 })] },
    { content: 'Should I proceed with the TypeScript version?' },
    { content: 'Should I proceed with the TypeScript version?' }
  ];
  assert.equal(await runAgent({ task: 'Port the notes', folder, record: () => {}, infer: async () => again.shift() }), 'Should I proceed with the TypeScript version?');
  assert.equal(again.length, 0);
});

test('promises in other words are continued, conditional offers are not', async t => {
  const folder = await tempFolder(t);
  for (const text of ['I am applying the correct patch now.', 'I will now perform the update correctly.', "I'll delegate this to opus.", 'Let me apply the fix.']) {
    const replies = [{ content: text }, { content: 'Done.' }];
    const seen = [];
    assert.equal(await runAgent({ task: 'Update the page', folder, writable: true, record: () => {},
      infer: async messages => { seen.push(messages.at(-1).content); return replies.shift(); } }), 'Done.', text);
    assert.match(seen[1], /does not carry it out/, text);
  }
  for (const text of ["The page is updated. If you'd like, I'll add tests next.", 'Let me know if you want changes.']) {
    let calls = 0;
    assert.equal(await runAgent({ task: 'Update the page', folder, writable: true, infer: async () => { calls++; return { content: text }; } }), text);
    assert.equal(calls, 1, text);
  }
});

test('stall allowances reset whenever Gemma acts again, so long runs are not cut short', async t => {
  const folder = await tempFolder(t);
  const promise = { content: "I'll write the next file now." };
  const replies = [
    promise, promise, { tool_calls: [call('workspace_write', { path: 'a.txt', content: 'a' })] },
    promise, promise, { tool_calls: [call('workspace_write', { path: 'b.txt', content: 'b' })] },
    { content: 'Wrote a.txt and b.txt.' }
  ];
  const answer = await runAgent({ task: 'Write a.txt then b.txt', folder, writable: true, approve: async () => true, record: () => {}, infer: async () => replies.shift() });
  assert.equal(answer, 'Wrote a.txt and b.txt.');
  assert.equal(await readFile(join(folder, 'b.txt'), 'utf8'), 'b');
});

test('verifyCommand stop gate catches broken edits, feeds failure back, and passes once fixed', async t => {
  const folder = await tempFolder(t);
  await writeFile(join(folder, 'sum.mjs'), 'export const sum = (a, b) => a + b;\n');
  const replies = [
    { tool_calls: [call('workspace_write', { path: 'sum.mjs', content: 'export const sum = (a, b) => a + ;\n' })] },
    { content: 'All done!' },
    { tool_calls: [call('workspace_write', { path: 'sum.mjs', content: 'export const sum = (a, b) => a + b;\n' })] },
    { content: 'Fixed syntax error and verified.' }
  ];
  const trace = [];
  const seenPrompts = [];
  const answer = await runAgent({
    task: 'update sum.mjs',
    folder,
    writable: true,
    verifyCommand: 'node --check sum.mjs',
    approve: async () => true,
    record: event => trace.push(event),
    infer: async messages => {
      seenPrompts.push(messages.at(-1)?.content || '');
      return replies.shift();
    }
  });
  assert.equal(answer, 'Fixed syntax error and verified.');
  const gates = trace.filter(event => event.name === 'verify_gate');
  assert.equal(gates.length, 2);
  assert.equal(gates[0].result.ok, false);
  assert.equal(gates[1].result.ok, true);
  assert.ok(seenPrompts.some(text => /Verification gate failed/.test(text)));
});

test('loadRepoContext loads .gemma/verify.json when present', async t => {
  const folder = await tempFolder(t);
  await mkdir(join(folder, '.gemma'), { recursive: true });
  await writeFile(join(folder, '.gemma/verify.json'), JSON.stringify({ command: 'npm test', timeoutSeconds: 90 }));
  const repo = await loadRepoContext(folder);
  assert.deepEqual(repo.verify, { command: 'npm test', timeoutSeconds: 90, source: '.gemma/verify.json' });
});

test('review_changes subagent inspects uncommitted git diff and returns verdict', async t => {
  const folder = await tempFolder(t);
  await execFileAsync('git', ['init'], { cwd: folder });
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: folder });
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: folder });
  await writeFile(join(folder, 'calc.mjs'), 'export const mul = (a, b) => a * b;\n');
  await execFileAsync('git', ['add', 'calc.mjs'], { cwd: folder });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: folder });
  // Introduce a bug in working tree.
  await writeFile(join(folder, 'calc.mjs'), 'export const mul = (a, b) => a + b;\n');

  let receivedDiff = '';
  const sharedInfer = async (messages, _tools, options) => {
    assert.equal(options?.silent, true);
    receivedDiff = messages[1].content;
    return { content: 'calc.mjs:1 multiplies with + instead of *.\nVERDICT: ISSUES' };
  };
  const tool = reviewSubagentTool({ folder, infer: sharedInfer });
  const output = await tool.run({ focus: 'arithmetic' });
  assert.match(receivedDiff, /\+export const mul = \(a, b\) => a \+ b;/);
  assert.equal(output.data.verdict, 'issues');
  assert.match(output.data.review, /multiplies with \+/);
});

test('background shell tools start a process, read its logs, and stop it cleanly', async t => {
  const folder = await tempFolder(t);
  const bg = createBackgroundShellTools({ cwd: folder });
  t.after(() => bg.stopAll());
  const byName = Object.fromEntries(bg.tools.map(tool => [tool.definition.function.name, tool]));
  assert.equal(byName.shell_start.risk, 'exec');
  assert.equal(byName.shell_logs.risk, 'read');
  assert.equal(byName.shell_stop.risk, 'read');

  const started = await byName.shell_start.run({
    name: 'ticker',
    command: 'node -e "console.log(\'BG_READY\'); setInterval(() => {}, 1000)"'
  });
  assert.ok(started.data.id.startsWith('bg-'));
  // Wait briefly for node to print BG_READY if PowerShell took a moment to launch it.
  let logs = started.data.output;
  for (let i = 0; i < 20 && !logs.includes('BG_READY'); i++) {
    await new Promise(resolve => setTimeout(resolve, 150));
    logs = (await byName.shell_logs.run({ id: started.data.id })).data.output;
  }
  assert.match(logs, /BG_READY/);

  const stopped = await byName.shell_stop.run({ id: started.data.id });
  assert.equal(stopped.data.stopped, true);
});

async function initGitRepo(t, files = { 'app.mjs': 'export const value = 1;\n' }) {
  const folder = await tempFolder(t);
  await execFileAsync('git', ['init'], { cwd: folder });
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: folder });
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: folder });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(folder, rel);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content);
  }
  await execFileAsync('git', ['add', '-A'], { cwd: folder });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: folder });
  return folder;
}

test('worktree lifecycle isolates edits, applies modified and untracked files cleanly, and removes branch', async t => {
  const repo = await initGitRepo(t, { 'sub/app.mjs': 'export const value = 1;\n' });
  const sub = join(repo, 'sub');
  assert.equal(await findGitRoot(sub), repo);

  const wt = await createWorktree(sub, { label: 'Feature Fix' });
  t.after(() => removeWorktree(wt.repoRoot, wt.worktreePath, { branch: wt.branch, deleteBranch: true }).catch(() => {}));
  assert.match(wt.branch, /^gemma\/wt-feature-fix-/);
  assert.ok(wt.workFolder.endsWith('sub'));

  // Edit tracked file and add an untracked file inside the isolated worktree.
  await writeFile(join(wt.workFolder, 'app.mjs'), 'export const value = 42;\n');
  await writeFile(join(wt.workFolder, 'extra.mjs'), 'export const extra = true;\n');

  // Main workspace must still be untouched before applyWorktree.
  assert.equal(await readFile(join(sub, 'app.mjs'), 'utf8'), 'export const value = 1;\n');

  const inspected = await inspectWorktree(wt.worktreePath);
  assert.equal(inspected.hasChanges, true);
  assert.ok(inspected.changedFiles.some(f => f.includes('app.mjs')));
  assert.ok(inspected.untracked.some(f => f.includes('extra.mjs')));

  const applied = await applyWorktree(wt.repoRoot, wt.worktreePath);
  assert.equal(applied.ok, true);
  assert.equal(applied.applied, true);
  assert.equal(applied.files.length, 2);
  assert.equal((await readFile(join(sub, 'app.mjs'), 'utf8')).replace(/\r\n/g, '\n'), 'export const value = 42;\n');
  assert.equal((await readFile(join(sub, 'extra.mjs'), 'utf8')).replace(/\r\n/g, '\n'), 'export const extra = true;\n');

  await removeWorktree(wt.repoRoot, wt.worktreePath, { branch: wt.branch, deleteBranch: true });
  const { stdout: branches } = await execFileAsync('git', ['branch', '--list', wt.branch], { cwd: repo });
  assert.equal(branches.trim(), '');
});

test('applyWorktree fails cleanly without corrupting workspace when patch conflicts', async t => {
  const repo = await initGitRepo(t, { 'app.mjs': 'export const value = 1;\n' });
  const wt = await createWorktree(repo, { label: 'conflict' });
  t.after(() => removeWorktree(wt.repoRoot, wt.worktreePath, { branch: wt.branch, deleteBranch: true }).catch(() => {}));

  await writeFile(join(wt.workFolder, 'app.mjs'), 'export const value = 2;\n');
  // Conflicting edit in main workspace.
  await writeFile(join(repo, 'app.mjs'), 'export const value = 99;\n');

  const applied = await applyWorktree(wt.repoRoot, wt.worktreePath);
  assert.equal(applied.ok, false);
  assert.equal(applied.applied, false);
  assert.match(applied.error, /does not apply cleanly/);
  assert.equal(await readFile(join(repo, 'app.mjs'), 'utf8'), 'export const value = 99;\n');
});

test('runBestOfN retries in isolated worktrees, passes failure feedback, applies winner, and cleans up', async t => {
  const repo = await initGitRepo(t, {
    'math.mjs': 'export const add = (a, b) => a - b;\n',
    'check.mjs': 'import assert from "node:assert/strict"; import { add } from "./math.mjs"; assert.equal(add(2, 3), 5);\n'
  });

  const seenFailures = [];
  const res = await runBestOfN({
    folder: repo,
    attempts: 3,
    verifyCommand: 'node check.mjs',
    runAttempt: async ({ attempt, workFolder, previousFailures }) => {
      seenFailures.push(previousFailures.length);
      if (attempt === 1) {
        // Still broken on attempt 1.
        await writeFile(join(workFolder, 'math.mjs'), 'export const add = (a, b) => a * b;\n');
        return 'tried multiply';
      }
      // Fixed on attempt 2.
      await writeFile(join(workFolder, 'math.mjs'), 'export const add = (a, b) => a + b;\n');
      return 'fixed add';
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.applied, true);
  assert.equal(res.winner, 2);
  assert.equal(res.answer, 'fixed add');
  assert.deepEqual(seenFailures, [0, 1]);
  assert.equal((await readFile(join(repo, 'math.mjs'), 'utf8')).replace(/\r\n/g, '\n'), 'export const add = (a, b) => a + b;\n');

  const { stdout: wtList } = await execFileAsync('git', ['worktree', 'list'], { cwd: repo });
  assert.equal(wtList.trim().split(/\r?\n/).length, 1, 'all temporary worktrees must be removed');
});

test('runBestOfN returns failure summary and leaves workspace untouched when all attempts fail', async t => {
  const repo = await initGitRepo(t, {
    'math.mjs': 'export const add = (a, b) => a - b;\n',
    'check.mjs': 'import assert from "node:assert/strict"; import { add } from "./math.mjs"; assert.equal(add(2, 3), 5);\n'
  });

  const res = await runBestOfN({
    folder: repo,
    attempts: 2,
    verifyCommand: 'node check.mjs',
    runAttempt: async ({ workFolder }) => {
      await writeFile(join(workFolder, 'math.mjs'), 'export const add = (a, b) => 0;\n');
      return 'still wrong';
    }
  });

  assert.equal(res.ok, false);
  assert.equal(res.applied, false);
  assert.equal(res.winner, null);
  assert.equal(res.attempts.length, 2);
  assert.equal(await readFile(join(repo, 'math.mjs'), 'utf8'), 'export const add = (a, b) => a - b;\n');
});

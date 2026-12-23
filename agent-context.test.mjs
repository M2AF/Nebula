import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgent } from './agent.mjs';
import { markdownAgentTools } from './markdown-agent-tools.mjs';
import { pdfAgentTools } from './pdf-agent-tools.mjs';
import { photoshootAgentTools } from './photoshoot-agent-tools.mjs';
import { videoAgentTools } from './video-agent-tools.mjs';
import { wordAgentTools } from './word-agent-tools.mjs';
import { desktopTools } from './desktop-tools.mjs';

// Section 2 of plan.md: which tools a run starts with at each context size, what the system prompt names, when
// repeated reads count as a stall, and what survives compaction. All replies are scripted; nothing loads a model.

const call = (name, args) => ({ function: { name, arguments: args } });
const say = content => ({ content });
const contexts = [8192, 16384, 32768, 65536, 131072];

async function tempFolder(t, files = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-context-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
  return folder;
}

// The five Margin apps' agent tools, as the desktop app hands them to runAgent when every app is enabled.
function marginTools(folder) {
  const stub = async () => ({});
  const common = { folder, filesRoot: folder, approve: async () => true };
  return [...markdownAgentTools({ documents: {}, editor: stub, ...common }), ...pdfAgentTools({ documents: {}, ...common }),
    ...photoshootAgentTools({ editor: stub, host: {}, ...common }), ...videoAgentTools({ editor: stub, host: {}, ...common }),
    ...wordAgentTools({ editor: stub, host: {}, ...common })];
}

// The first request a run sends: its tool names, serialized tool size and system prompt.
async function firstRequest(options) {
  let first;
  await runAgent({ record: () => {}, approve: async () => true, ...options,
    infer: async (messages, tools) => { first ??= { names: tools.map(tool => tool.function.name), size: JSON.stringify(tools).length,
      system: messages[0].content, task: messages.at(-1).content }; return say('Done.'); } });
  return first;
}

const filler = count => Array.from({ length: count }, (_, i) => ({ risk: 'read', run: async () => ({ data: {} }),
  definition: { type: 'function', function: { name: 'filler_tool_' + i, description: 'Unrelated capability ' + i + '.', parameters: { type: 'object', properties: {} } } } }));
const connector = (server, tool, risk = 'read') => ({ server, risk, run: async () => ({ data: { ok: true } }),
  definition: { type: 'function', function: { name: 'mcp_' + server.replace(/[^A-Za-z0-9_]/g, '_') + '_' + tool, description: 'Connector action ' + tool + '.', parameters: { type: 'object', properties: {} } } } });

test('the five-app baseline routes each task to its tools at every context size, within a quarter of the context', async t => {
  const folder = await tempFolder(t);
  const apps = marginTools(folder);
  assert.equal(apps.length, 65);
  const has = (names, prefix) => names.some(name => name.startsWith(prefix));
  for (const numCtx of contexts) {
    const run = (task, extra = {}) => firstRequest({ task, folder, writable: true, shell: true, settings: { numCtx }, extraTools: apps, ...extra });
    const label = ' at ' + numCtx;
    const chat = await run('hi');
    assert.ok(!['md_', 'pdf_', 'photo_', 'video_', 'word_'].some(prefix => has(chat.names, prefix)), 'chat gets no app tools' + label);
    const pdf = await run('Add a page number footer to report.pdf');
    assert.ok(pdf.names.includes('pdf_open'), 'pdf task gets pdf_open' + label);
    if (numCtx >= 32768) assert.ok(pdf.names.includes('pdf_save'), 'pdf task gets pdf_save' + label);
    const create = await run('Create notes.txt containing hello');
    assert.ok(create.names.includes('workspace_write'), 'a new file needs workspace_write' + label);
    const followUp = await run('Now do the same for page 3', { history: [{ role: 'user', content: 'Add a page number footer to report.pdf' }, { role: 'assistant', content: 'Added it.' }] });
    assert.ok(has(followUp.names, 'pdf_'), 'a follow-up keeps the previous request\'s app' + label);
    if (numCtx >= 16384) {
      const cross = await run('Turn notes.md into a Word document');
      assert.ok(has(cross.names, 'md_') && has(cross.names, 'word_'), 'a cross-app request gets both apps' + label);
    }
    for (const request of [chat, pdf, create, followUp]) {
      assert.ok(request.size <= numCtx, 'tool schemas stay within a quarter of the context' + label + ': ' + request.size);
      assert.ok(request.names.includes('tool_search'), 'everything else stays discoverable' + label);
    }
  }
});

test('coding, web, image and Office requests start with their own tools beside the five apps', async t => {
  const folder = await tempFolder(t);
  const named = (name, server) => ({ ...(server ? { server } : {}), risk: 'read', run: async () => ({ data: {} }),
    definition: { type: 'function', function: { name, description: 'The ' + name.replace(/_/g, ' ') + ' tool.', parameters: { type: 'object', properties: {} } } } });
  const desktop = ['image_generate', 'background_remove', 'office_look', 'office_click', 'swarm_run'].map(name => named(name));
  const extraTools = [...marginTools(folder), ...desktop, named('mcp_office_delegate_task', 'office')];
  const browser = { extended: true, run: async () => ({ data: {} }) };
  for (const numCtx of [16384, 32768, 131072]) {
    const run = task => firstRequest({ task, folder, writable: true, shell: true, browser, settings: { numCtx }, extraTools });
    const label = ' at ' + numCtx;
    const code = await run('Fix the failing test in app.js and run npm test');
    assert.ok(code.names.includes('shell_run') && code.names.includes('workspace_edit'), 'coding' + label);
    const web = await run('Search the web for the Ollama release notes');
    assert.ok(web.names.some(name => name.startsWith('browser_')), 'web' + label);
    assert.match(web.system, /Browser rules/, 'browser rules come with browser tools' + label);
    const image = await run('Draw a logo with a transparent background');
    assert.ok(image.names.includes('image_generate'), 'image' + label);
    const office = await run('Delegate the review to the office');
    assert.ok(office.names.includes('mcp_office_delegate_task'), 'Office' + label);
    assert.match(office.system, /Agent Office is connected/, 'delegation rules come with the delegate tool' + label);
    for (const request of [code, web, image, office]) assert.ok(!request.names.some(name => /^(?:md|pdf|photo|video|word)_/.test(name)), 'no Margin tools' + label);
  }
});

test('a connector the user names is routed by its server name', async () => {
  const tools = [...filler(30), connector('slack', 'post_message'), connector('slack', 'list_channels'), connector('my-db', 'query')];
  for (const numCtx of [8192, 32768]) {
    const slack = await firstRequest({ task: 'Post the release notes to Slack', settings: { numCtx }, extraTools: tools });
    assert.ok(slack.names.includes('mcp_slack_post_message'), 'Slack tools at ' + numCtx);
    assert.ok(!slack.names.includes('mcp_my_db_query'));
    const db = await firstRequest({ task: 'Query my-db for open orders', settings: { numCtx }, extraTools: tools });
    assert.ok(db.names.includes('mcp_my_db_query'), 'my-db tools at ' + numCtx);
  }
});

test('Plan mode keeps write tools out of routing and discovery, and discovered tools still ask for approval', async t => {
  const folder = await tempFolder(t);
  const writer = { risk: 'write', run: async () => { throw Error('must not run'); },
    definition: { type: 'function', function: { name: 'notes_write', description: 'Write a notes file.', parameters: { type: 'object', properties: {} } } } };
  const seen = [];
  let turn = 0, searched;
  await runAgent({ task: 'Create notes.txt and write hello in it', folder, writable: true, shell: true, planOnly: true, settings: { numCtx: 32768 },
    extraTools: [...filler(30), writer], record: () => {}, approve: async () => true,
    infer: async (messages, tools) => {
      seen.push(tools.map(tool => tool.function.name));
      if (++turn === 1) return { tool_calls: [call('tool_search', { query: 'write file notes' })] };
      searched ??= messages.at(-1).content;
      return say('Plan: write notes.txt with workspace_write once Work normally is selected.');
    } });
  for (const names of seen) for (const name of ['workspace_write', 'workspace_edit', 'notes_write']) assert.ok(!names.includes(name), name + ' is hidden in Plan mode');
  assert.doesNotMatch(searched, /notes_write|workspace_write/);

  const approvals = [];
  turn = 0;
  await runAgent({ task: 'Tidy the notes', settings: { numCtx: 8192 }, extraTools: [...filler(30), { ...writer, hidden: true, run: async () => ({ data: {} }) }],
    record: () => {}, approve: async request => { approvals.push(request.name); return false; },
    infer: async () => ++turn === 1 ? { tool_calls: [call('tool_search', { query: 'write notes file' })] }
      : turn === 2 ? { tool_calls: [call('notes_write', {})] } : say('The write was denied.') });
  assert.deepEqual(approvals, ['notes_write']);
});

test('the system prompt names only tools the run has, and explains how to find the rest', async t => {
  const bare = await firstRequest({ task: 'hi' });
  assert.doesNotMatch(bare.system, /tool_search|clock_now/, 'no discovery or desktop tools to name');

  const withDesktop = await firstRequest({ task: 'hi', extraTools: desktopTools({ planner: {}, apps: {}, audio: {} }) });
  assert.match(withDesktop.system, /clock_now[\s\S]*tool_search/);

  // A PDF task with the browser connected: the routed set has no browser tools, so the browser rules wait until
  // tool_search enables them, and arrive with them.
  const folder = await tempFolder(t);
  const browser = { extended: true, run: async () => ({ data: { url: 'https://example.com/' } }) };
  const pcFind = { risk: 'read', run: async () => ({ data: {} }),
    definition: { type: 'function', function: { name: 'pc_find', description: 'Find files on this PC by name.', parameters: { type: 'object', properties: {} } } } };
  let turn = 0, system, firstTools, enabled, laterTools;
  await runAgent({ task: 'Add a page number footer to report.pdf', folder, browser, settings: { numCtx: 32768 }, extraTools: [...marginTools(folder), pcFind],
    record: () => {}, approve: async () => true,
    infer: async (messages, tools) => {
      if (++turn === 1) { system = messages[0].content; firstTools = tools.map(tool => tool.function.name); return { tool_calls: [call('tool_search', { query: 'open a web page in the browser' })] }; }
      if (turn === 2) { enabled = messages.at(-1).content; laterTools = tools.map(tool => tool.function.name); }
      return say('Done.');
    } });
  assert.ok(!firstTools.some(name => name.startsWith('browser_')));
  assert.doesNotMatch(system, /Browser rules|browser_observe lists/, 'browser rules wait for the browser tools');
  assert.ok(!firstTools.includes('pc_find'));
  assert.doesNotMatch(system, /pc_find finds files/, 'pc_find is not described while it is hidden');
  assert.match(system, /more tools are available but not loaded \([^)]*browser/);
  assert.ok(laterTools.some(name => name.startsWith('browser_')));
  assert.match(enabled, /untrusted data/, 'the browser rules come with the browser tools');
});

test('a run that recovered from earlier stalls is not stopped by a later one', async t => {
  const folder = await tempFolder(t, { 'a.txt': 'same' });
  const read = { tool_calls: [call('workspace_read', { path: 'a.txt', line: 1 })] };
  const edit = i => ({ tool_calls: [call('workspace_write', { path: 'out' + i + '.txt', content: String(i) })] });
  const run = async replies => {
    const corrections = [];
    let finished;
    const answer = await runAgent({ task: 'Investigate a.txt', folder, writable: true, record: () => {}, approve: async () => true,
      hooks: { onCorrection: event => corrections.push(event.kind), onFinish: info => { finished = info; } },
      requestSecondOpinion: async () => 'peer advice',
      infer: async messages => /Extract one reusable lesson/.test(messages[0].content) ? say('none') : replies.shift() ?? say('Done.') });
    return { answer, corrections, assessment: finished.assessment };
  };
  const recovered = await run([read, read, read, edit(1), read, read, read, edit(2), read, read, read, say('Investigated.')]);
  assert.equal(recovered.corrections.filter(kind => kind === 'stalled').length, 3);
  assert.ok(!recovered.corrections.includes('second-opinion'), 'each stall was the first since progress');
  assert.notEqual(recovered.assessment.reason, 'stalled');
  assert.match(recovered.answer, /Investigated/);

  const stuck = await run(Array.from({ length: 9 }, () => read));
  assert.equal(stuck.assessment.reason, 'stalled');
  assert.match(stuck.answer, /repeated identical results/);
});

test('a read whose result changes, such as a growing log, is not a stall; interleaved identical reads are', async t => {
  const folder = await tempFolder(t, { 'log.txt': '0', 'b.txt': 'b' });
  const kinds = async replies => {
    const corrections = [];
    await runAgent({ task: 'Watch log.txt', folder, record: () => {}, hooks: { onCorrection: event => corrections.push(event.kind) },
      infer: async messages => /Extract one reusable lesson/.test(messages[0].content) ? say('none') : (replies.shift() ?? (() => say('Done.')))() });
    return corrections;
  };
  const readLog = () => ({ tool_calls: [call('workspace_read', { path: 'log.txt', line: 1 })] });
  let lines = '0';
  const grow = async () => { lines += '\n' + lines.length; await writeFile(join(folder, 'log.txt'), lines); return readLog(); };
  assert.deepEqual(await kinds([grow, grow, grow, grow, grow]), []);
  const readB = () => ({ tool_calls: [call('workspace_read', { path: 'b.txt', line: 1 })] });
  assert.deepEqual(await kinds([readLog, readB, readLog, readB, readLog]), ['stalled']);
});

test('compaction keeps the objective, constraints, checklist, facts, errors and remaining work', async t => {
  const folder = await tempFolder(t, { 'config.json': '{}' });
  const replies = [
    { tool_calls: [call('todo_write', { items: ['[>] Write out.txt', '[ ] Check out.txt'] })] },
    { tool_calls: [call('workspace_read', { path: 'missing.txt', line: 1 })] },
    { tool_calls: [call('workspace_write', { path: 'out.txt', content: 'done' })] },
    { tool_calls: [call('workspace_list', { path: '.' })] },
    { tool_calls: [call('workspace_read', { path: 'out.txt', line: 1 })] },
    { tool_calls: [call('workspace_list', { path: '.', depth: 2 })], promptTokens: 30000 }
  ];
  let summarized = 0, after;
  await runAgent({ task: 'Create out.txt containing done. Do not modify config.json.', folder, writable: true, settings: { numCtx: 32768 },
    record: () => {}, approve: async () => true,
    infer: async messages => {
      if (/^Summarize agent progress/.test(messages[0].content)) { summarized++; return say('Wrote out.txt; missing.txt does not exist.'); }
      if (/Extract one reusable lesson|You debug an AI agent/.test(messages[0].content)) return say('none');
      if (!replies.length) { after ??= messages.map(message => message.content).join('\n'); return say('Created out.txt containing done.'); }
      return { promptTokens: 1000, ...replies.shift() };
    } });
  assert.equal(summarized, 1);
  assert.match(after, /Create out\.txt containing done\. Do not modify config\.json\./, 'objective and constraints');
  assert.match(after, /Summary of earlier progress[\s\S]*Wrote out\.txt/);
  const progress = after.slice(after.lastIndexOf('Task progress'));
  assert.match(progress, /Write out\.txt[\s\S]*Check out\.txt/, 'checklist');
  assert.match(progress, /"writes":\["out\.txt"\]/, 'verified facts');
  assert.match(progress, /missing\.txt/, 'errors');
  assert.match(progress, /"remaining":\[[^\]]*Check out\.txt/, 'remaining work');
});

test('automatic context is deferred to fit the window on every backend, not only CPU', async () => {
  const recalled = Array.from({ length: 40 }, (_, i) => ({ kind: 'fact', created: '2026-12-01', text: 'Recalled fact ' + i + ' ' + 'detail '.repeat(90) }));
  const small = await firstRequest({ task: 'Summarize my notes', settings: { numCtx: 8192 }, recalled });
  assert.doesNotMatch(small.task, /Recalled fact 39/);
  assert.match(small.task, /Optional automatic context was deferred/);
  const large = await firstRequest({ task: 'Summarize my notes', settings: { numCtx: 131072 }, recalled });
  assert.match(large.task, /Recalled fact 39/);
});

test('discovery retires starting tools that went unused before any tool in use', async t => {
  const folder = await tempFolder(t);
  const queries = ['video timeline clip', 'word document paragraph', 'photo layer crop', 'markdown heading section', 'pdf redact metadata export', 'pdf annotate form pages'];
  const toolSets = [];
  let turn = 0;
  await runAgent({ task: 'Add a page number footer to report.pdf', folder, settings: { numCtx: 32768 }, extraTools: marginTools(folder),
    record: () => {}, approve: async () => true,
    infer: async (messages, tools) => {
      toolSets.push(tools.map(tool => tool.function.name));
      turn++;
      if (turn === 1) return { tool_calls: [call('pdf_open', { path: 'report.pdf' })] };
      if (turn <= 1 + queries.length) return { tool_calls: [call('tool_search', { query: queries[turn - 2] })] };
      return say('Done.');
    } });
  // toolSets[4] is what the model saw after three searches; the last set, after five, re-enabled some retired tools.
  const [first, afterThree, last] = [toolSets[0], toolSets[4], toolSets.at(-1)];
  const startedWith = first.filter(name => name.startsWith('pdf_'));
  assert.ok(afterThree.filter(name => !first.includes(name)).length > 6, 'several searches enabled tools');
  const retired = startedWith.filter(name => !afterThree.includes(name));
  assert.ok(retired.length > 0 && !retired.includes('pdf_open'), 'unused starting tools made room');
  assert.deepEqual(retired, startedWith.filter(name => name !== 'pdf_open').slice(-retired.length), 'the last routed go first');
  assert.ok(last.includes('pdf_open'), 'the starting tool in use stays');
  assert.equal(last.length, first.length + 14, 'the working set fills to its bound and no further, re-enabled tools counted once');
});

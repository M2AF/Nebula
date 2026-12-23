// Local-model hardening from the Gemini review: thinking loops, speed, flash attention, parallel reads, forgiving
// edits and keeping secrets out of the workspace tools, the search index and training exports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextChoices, defaultSettings, normalizeSettings, streamChat } from './ollama.mjs';
import { OllamaService } from './ollama-runtime.mjs';
import { runAgent } from './agent.mjs';
import { matchEdit, runWorkspace } from './workspace-tools.mjs';
import { TranscriptStore } from './learning.mjs';

test('custom context sizes survive saved settings and reach Ollama unchanged', async t => {
  const settings = normalizeSettings(JSON.parse(JSON.stringify({ numCtx: 45000 })));
  assert.equal(settings.numCtx, 45000);
  for (const numCtx of [...contextChoices, 8193, 131071]) assert.equal(normalizeSettings({ numCtx }).numCtx, numCtx);
  for (const numCtx of [0, 8191, 131073, -1, 45000.5, '45000', null, Infinity, NaN]) {
    assert.equal(normalizeSettings({ numCtx }).numCtx, defaultSettings.numCtx);
  }
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let request;
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body);
    return new Response(JSON.stringify({ message: { content: 'OK' }, done: true }) + '\n');
  };
  await streamChat({ messages: [{ role: 'user', content: 'Hello' }], settings });
  assert.equal(request.options.num_ctx, 45000);
});

const call = (name, args) => ({ function: { name, arguments: args } });

async function tempFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-local-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** A fake Ollama streaming the given chunks, then a final chunk with timings. */
function fakeOllama(t, chunks, final = {}) {
  const real = globalThis.fetch;
  let aborted = false;
  globalThis.fetch = async (_url, init) => {
    init.signal.addEventListener('abort', () => { aborted = true; });
    let sent = 0;
    const lines = [...chunks.map(message => ({ message, done: false })), { message: {}, done: true, ...final }];
    const body = new ReadableStream({
      pull(controller) {
        if (init.signal.aborted || sent >= lines.length) { controller.close(); return; }
        controller.enqueue(new TextEncoder().encode(JSON.stringify(lines[sent++]) + '\n'));
      }
    });
    return new Response(body, { status: 200 });
  };
  t.after(() => { globalThis.fetch = real; });
  return () => aborted;
}

const settings = { model: 'x', numCtx: 4096, numPredict: 8192, think: true };

test('a model looping inside its thinking is stopped before it burns the token budget', async t => {
  const thoughts = ['Let me think about the folder layout first. ', ...Array.from({ length: 400 }, () => 'I should check the config file again. Maybe it is wrong.\n')];
  const aborted = fakeOllama(t, thoughts.map(thinking => ({ thinking })));
  const reply = await streamChat({ messages: [], settings });
  assert.equal(reply.doneReason, 'repetition');
  assert.equal(reply.thinking, 'Let me think about the folder layout first.');
  assert.ok(aborted(), 'the stream is closed, so Ollama stops generating');
});

test('Ollama\'s timings come back, for tokens per second and prompt reading time', async t => {
  fakeOllama(t, [{ content: 'Hi' }], { eval_count: 84, eval_duration: 2e9, prompt_eval_count: 900, prompt_eval_duration: 1.5e9 });
  const reply = await streamChat({ messages: [], settings });
  assert.equal(reply.outputTokens, 84);
  assert.equal(reply.outputSeconds, 2);
  assert.equal(reply.promptSeconds, 1.5);
});

test('the Ollama the app starts gets flash attention and an 8-bit KV cache, unless the user set their own', async () => {
  const started = [];
  const make = () => {
    let up = false;
    return new OllamaService({
      isUp: async () => up,
      spawnProcess: (_file, _args, options) => { started.push(options.env); up = true; return { pid: 1, exitCode: null, once() {} }; },
      sleep: async () => {}
    });
  };
  const saved = { fa: process.env.OLLAMA_FLASH_ATTENTION, kv: process.env.OLLAMA_KV_CACHE_TYPE };
  try {
    delete process.env.OLLAMA_FLASH_ATTENTION;
    delete process.env.OLLAMA_KV_CACHE_TYPE;
    await make().start({ executable: 'ollama.exe', autoStart: true });
    assert.equal(started[0].OLLAMA_FLASH_ATTENTION, '1');
    assert.equal(started[0].OLLAMA_KV_CACHE_TYPE, 'q8_0');
    await make().start({ executable: 'ollama.exe', autoStart: true, longContext: false });
    assert.equal(started[1].OLLAMA_FLASH_ATTENTION, undefined, 'the setting turns it off');
    process.env.OLLAMA_KV_CACHE_TYPE = 'f16';
    await make().start({ executable: 'ollama.exe', autoStart: true });
    assert.equal(started[2].OLLAMA_KV_CACHE_TYPE, 'f16', 'a user\'s own value wins');
  } finally {
    for (const [name, value] of [['OLLAMA_FLASH_ATTENTION', saved.fa], ['OLLAMA_KV_CACHE_TYPE', saved.kv]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test('several read-only tool calls in one turn run together, and their results stay in order', async () => {
  const running = { now: 0, most: 0 };
  const slowRead = name => ({
    definition: { type: 'function', function: { name, description: 'read', parameters: { type: 'object', properties: {} } } },
    risk: 'read',
    run: async () => {
      running.most = Math.max(running.most, ++running.now);
      await new Promise(resolve => setTimeout(resolve, 40));
      running.now--;
      return { data: { from: name } };
    }
  });
  const replies = [{ tool_calls: [call('read_a', {}), call('read_b', {}), call('read_c', {})] }, { content: 'Done' }];
  const trace = [];
  const answer = await runAgent({ task: 't', extraTools: [slowRead('read_a'), slowRead('read_b'), slowRead('read_c')], record: event => trace.push(event), infer: async () => replies.shift() });
  assert.equal(answer, 'Done');
  assert.equal(running.most, 3, 'all three ran at once');
  assert.deepEqual(trace.map(event => event.result.from), ['read_a', 'read_b', 'read_c']);
});

test('a turn with a write still runs its calls one at a time', async t => {
  const folder = await tempFolder(t);
  let reading = 0;
  let overlapped = false;
  const read = {
    definition: { type: 'function', function: { name: 'read_slow', description: 'read', parameters: { type: 'object', properties: {} } } },
    risk: 'read',
    run: async () => { reading++; await new Promise(resolve => setTimeout(resolve, 30)); reading--; return { data: {} }; }
  };
  const replies = [{ tool_calls: [call('read_slow', {}), call('workspace_write', { path: 'a.txt', content: 'x' })] }, { content: 'Done' }];
  await runAgent({ task: 't', folder, writable: true, extraTools: [read], approve: async () => { if (reading) overlapped = true; return true; }, record: () => {}, infer: async () => replies.shift() });
  assert.equal(overlapped, false);
});

test('an edit copied with the wrong line endings or trailing spaces still lands, keeping the file\'s own line endings', async t => {
  const folder = await tempFolder(t);
  await writeFile(join(folder, 'app.js'), 'const a = 1;\r\nconst b = 2;   \r\nconst c = 3;\r\n');
  await runWorkspace(folder, 'workspace_edit', { path: 'app.js', old_text: 'const b = 2;\nconst c = 3;\n', new_text: 'const b = 20;\nconst c = 3;\n' });
  assert.equal(await readFile(join(folder, 'app.js'), 'utf8'), 'const a = 1;\r\nconst b = 20;\r\nconst c = 3;\r\n');
  assert.deepEqual(matchEdit('x\nx\n', 'x', 'y'), { old: 'x', new: 'y' }, 'exact text is used as it is');
  await assert.rejects(runWorkspace(folder, 'workspace_edit', { path: 'app.js', old_text: '  const a = 1;\nconst q = 9;', new_text: '' }), /line 1 of the file/);
});

test('workspace reading and search keep secrets out of the chat', async t => {
  const folder = await tempFolder(t);
  await writeFile(join(folder, '.env'), 'API_KEY=abcdefghijklmnop\n');
  await writeFile(join(folder, 'deploy.pem'), '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n');
  await writeFile(join(folder, 'key.txt'), '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n');
  await writeFile(join(folder, 'config.js'), 'export const apiKey = "sk-abcdefghijklmnopqrstuv";\nexport const name = "app";\n');
  await assert.rejects(runWorkspace(folder, 'workspace_read', { path: '.env', line: 1 }), /may hold secrets/);
  await assert.rejects(runWorkspace(folder, 'workspace_read', { path: 'key.txt', line: 1 }), /may hold secrets/, 'a private key in any file name');
  const read = await runWorkspace(folder, 'workspace_read', { path: 'config.js', line: 1 });
  assert.doesNotMatch(read.data.text, /sk-abcdef/);
  assert.match(read.data.text, /name = "app"/);
  const found = await runWorkspace(folder, 'workspace_search', { path: '.', pattern: 'abc|key' });
  assert.deepEqual([...new Set(found.data.matches.map(match => match.file))], ['config.js']);
  assert.ok(found.data.matches.every(match => !/sk-abcdef/.test(match.text)));
});

test('training data exports blank out any secret that reached a transcript', async t => {
  const folder = await tempFolder(t);
  const store = new TranscriptStore(join(folder, 'runs'));
  await store.save({ chatId: 'c', task: 'Set up', answer: 'Used token ghp_abcdefghijklmnopqrstuvwxyz123', messages: [{ role: 'user', content: 'my key is sk-abcdefghijklmnopqrstuv' }] });
  const file = join(folder, 'out.jsonl');
  await store.exportJsonl(file);
  const text = await readFile(file, 'utf8');
  assert.doesNotMatch(text, /sk-abcdef|ghp_abcdef/);
  assert.match(text, /\[redacted\]/);
  assert.doesNotThrow(() => text.trim().split('\n').map(line => JSON.parse(line)));
});

test('the Ollama address accepts what people type, and OLLAMA_HOST is used when Settings has none', async () => {
  const { normalizeOllamaUrl, setOllamaHost, ollamaHost, isLocalOllama, defaultOllamaUrl } = await import('./ollama-host.mjs');
  assert.equal(normalizeOllamaUrl('192.168.1.20'), 'http://192.168.1.20:11434');
  assert.equal(normalizeOllamaUrl('gpu-box:8080'), 'http://gpu-box:8080');
  assert.equal(normalizeOllamaUrl('https://ollama.example.test/'), 'https://ollama.example.test', 'https keeps its own port');
  assert.equal(normalizeOllamaUrl('https://ollama.example.test:8443'), 'https://ollama.example.test:8443');
  assert.equal(normalizeOllamaUrl('0.0.0.0'), 'http://127.0.0.1:11434', 'a bind-all address means this PC');
  assert.equal(normalizeOllamaUrl('ftp://x'), '');
  assert.equal(normalizeOllamaUrl('http://user:pw@host'), '', 'no passwords in the address');
  const saved = process.env.OLLAMA_HOST;
  try {
    delete process.env.OLLAMA_HOST;
    assert.equal(setOllamaHost(''), defaultOllamaUrl);
    process.env.OLLAMA_HOST = '127.0.0.1:11500';
    assert.equal(setOllamaHost(''), 'http://127.0.0.1:11500');
    assert.equal(setOllamaHost('10.0.0.5'), 'http://10.0.0.5:11434', 'Settings wins');
    assert.equal(isLocalOllama(), false);
    assert.equal(isLocalOllama('http://localhost:11434'), true);
  } finally {
    if (saved === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved;
    setOllamaHost('');
  }
  assert.equal(ollamaHost(), normalizeOllamaUrl(process.env.OLLAMA_HOST) || defaultOllamaUrl);
});

test('an Ollama on another machine is connected to, never started by the app', async () => {
  let spawned = 0;
  const service = new OllamaService({ isUp: async () => false, isLocal: () => false, spawnProcess: () => { spawned++; }, sleep: async () => {} });
  const result = await service.ensure({ executable: 'ollama.exe' });
  assert.equal(result.ok, false);
  assert.match(result.error, /not answering/);
  assert.equal(spawned, 0);
});

test('memories stay with their project, general ones apply everywhere, and Gemma can forget one with approval', async t => {
  const { setOllamaHost } = await import('./ollama-host.mjs');
  setOllamaHost('http://127.0.0.1:9'); // nothing answers there, so memory falls back to keyword scores
  t.after(() => setOllamaHost(''));
  const { MemoryStore } = await import('./memory.mjs');
  const folder = await tempFolder(t);
  const store = new MemoryStore(join(folder, 'memory.json'));
  await store.add('The shop project deploys with pnpm build', { folder: 'C:\\Code\\Shop' });
  await store.add('The blog project deploys with hugo build', { folder: 'C:\\Code\\Blog' });
  await store.add('The user prefers short answers about how a project deploys', {});
  const shop = await store.search('how does the project deploy build', { folder: 'c:/code/shop/', minScore: 0 });
  assert.ok(shop.some(item => /shop/.test(item.text)));
  assert.ok(!shop.some(item => /blog/.test(item.text)), 'another project\'s memory is left out');
  assert.ok(shop.some(item => /prefers short/.test(item.text)), 'general memories apply everywhere');
  const none = await store.search('how does the project deploy build', { minScore: 0 });
  assert.deepEqual(none.map(item => item.text), ['The user prefers short answers about how a project deploys'], 'a chat without a folder sees only general ones');
  const tools = store.agentTools('chat', 'C:\\Code\\Shop');
  await tools.find(tool => tool.definition.function.name === 'memory_save').run({ fact: 'The user likes tabs', everywhere: true });
  assert.equal(store.list().find(item => item.text === 'The user likes tabs').folder, '');
  const forget = tools.find(tool => tool.definition.function.name === 'memory_forget');
  assert.equal(forget.risk, 'write', 'forgetting asks the user first');
  const target = store.list().find(item => /blog/.test(item.text));
  assert.equal(forget.describe({ id: target.id }).detail, target.text, 'the approval card shows what will be forgotten');
  await forget.run({ id: target.id });
  assert.ok(!store.list().some(item => /blog/.test(item.text)));
  await store.update(store.list()[0].id, 'Edited text');
  assert.equal(store.list()[0].text, 'Edited text');
});

test('an edit approval reads as a diff', async () => {
  const { editPreview } = await import('./agent.mjs');
  assert.equal(editPreview('a\nb\nc', 'a\nB\nc'), '  a\n- b\n+ B\n  c');
  assert.equal(editPreview('x', 'x\ny'), '  x\n+ y');
});

test('a tool can describe its own approval card', async () => {
  const seen = [];
  const tool = {
    definition: { type: 'function', function: { name: 'risky', description: 'r', parameters: { type: 'object', properties: {} } } },
    risk: 'write', describe: () => ({ title: 'Do the risky thing', detail: 'exactly this', undoable: false }), run: async () => ({ data: {} })
  };
  const replies = [{ tool_calls: [call('risky', {})] }, { content: 'Done' }];
  await runAgent({ task: 't', extraTools: [tool], approve: async request => { seen.push(request); return true; }, record: () => {}, infer: async () => replies.shift() });
  assert.equal(seen[0].title, 'Do the risky thing');
  assert.equal(seen[0].detail, 'exactly this');
});

test('the system prompt stays byte-identical between messages; recalled memory and skills ride on the new message', async () => {
  const { buildTurnContext } = await import('./agent.mjs');
  const seen = [];
  const run = recalled => runAgent({ task: 'Fix the build', recalled, skillCatalog: [{ name: 'debug', description: 'Debug things' }], history: [{ role: 'user', content: 'Earlier' }, { role: 'assistant', content: 'Sure' }],
    record: () => {}, infer: async messages => { seen.push(messages); return { content: 'Done' }; } });
  await run([{ kind: 'fact', created: '2026-11-01', text: 'Uses pnpm.' }]);
  await run([{ kind: 'run', created: '2026-11-20', text: 'Past task: fixed CI.' }]);
  assert.equal(seen[0][0].content, seen[1][0].content, 'the system prompt is the same');
  assert.deepEqual(seen[0].slice(1, 3), seen[1].slice(1, 3), 'so is the conversation before the new message');
  assert.doesNotMatch(seen[0][0].content, /Uses pnpm|Available skills/);
  assert.match(seen[0].at(-1).content, /^Context for this message:[\s\S]*Uses pnpm[\s\S]*The user's message:\nFix the build$/);
  assert.match(seen[1].at(-1).content, /fixed CI/);
  assert.equal(buildTurnContext({}), '', 'nothing extra when nothing was chosen');
});

test('concise thinking stops a step that keeps thinking without acting, and the agent asks it to act', async t => {
  const { normalizeSettings, conciseThinkingChars } = await import('./ollama.mjs');
  fakeOllama(t, Array.from({ length: 60 }, (_, index) => ({ thinking: 'Considering option ' + index + ' for the layout in some detail. ' })));
  const reply = await streamChat({ messages: [], settings: { ...settings, thinkingEffort: 'concise' } });
  assert.equal(reply.doneReason, 'thinking-limit');
  assert.ok(reply.thinking.length > conciseThinkingChars && reply.thinking.length < conciseThinkingChars + 200);
  const seen = [];
  const replies = [{ content: '', tool_calls: [], doneReason: 'thinking-limit' }, { content: 'Done' }];
  const answer = await runAgent({ task: 't', settings: { thinkingEffort: 'concise' }, record: () => {}, infer: async messages => { seen.push(messages); return replies.shift(); } });
  assert.equal(answer, 'Done');
  assert.match(seen[1].at(-1).content, /thought for too long without acting/);
  assert.match(seen[0][0].content, /Thinking: keep it brief/, 'concise mode asks for brief thinking');
  assert.equal(normalizeSettings({ think: false }).thinkingEffort, 'off', 'the old switch carries over');
  assert.equal(normalizeSettings({ think: false }).think, false);
  assert.equal(normalizeSettings({ thinkingEffort: 'concise' }).think, true);
  assert.equal(normalizeSettings({ think: false, thinkingEffort: 'full' }).think, true, 'a chosen effort wins over the old switch');
  assert.equal(normalizeSettings({ thinkingEffort: 'huge' }).thinkingEffort, 'auto');
  assert.equal(normalizeSettings({}).thinkingEffort, 'auto', 'Auto is the default');
  assert.equal(normalizeSettings({}).think, true);
  // Settings saved before Auto existed move from Full to Auto once; Full chosen afterwards sticks.
  const migrated = normalizeSettings({ thinkingEffort: 'full' });
  assert.equal(migrated.thinkingEffort, 'auto');
  assert.equal(normalizeSettings({ ...migrated, thinkingEffort: 'full' }).thinkingEffort, 'full');
  assert.equal(normalizeSettings({ thinkingEffort: 'concise' }).thinkingEffort, 'concise', 'other older choices are kept');
  assert.equal(normalizeSettings({ thinkingEffort: 'off' }).thinkingEffort, 'off');
});

test('training data exports scrub secrets inside tool call arguments too', async t => {
  const folder = await tempFolder(t);
  const store = new TranscriptStore(join(folder, 'runs'));
  await store.save({ chatId: 'c', task: 'Deploy', answer: 'Done', messages: [
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'shell_run', arguments: { command: 'deploy --token ghp_abcdefghijklmnopqrstuvwxyz123', nested: ['sk-abcdefghijklmnopqrstuv'] } } }] }
  ] });
  const file = join(folder, 'out.jsonl');
  await store.exportJsonl(file);
  const text = await readFile(file, 'utf8');
  assert.doesNotMatch(text, /ghp_abcdef|sk-abcdef/);
  assert.equal(JSON.parse(text.trim()).messages[0].tool_calls[0].function.name, 'shell_run', 'the call itself is kept');
});

test('workspace search, listing and the search index leave out what .gitignore ignores', async t => {
  const { mkdir } = await import('node:fs/promises');
  const folder = await tempFolder(t);
  await mkdir(join(folder, 'generated'));
  await mkdir(join(folder, 'src'));
  await writeFile(join(folder, '.gitignore'), 'generated/\n*.log\n');
  await writeFile(join(folder, 'generated', 'bundle.js'), 'const needle = 1;\n');
  await writeFile(join(folder, 'debug.log'), 'needle in a log\n');
  await writeFile(join(folder, 'src', 'app.js'), 'const needle = 2;\n');
  const found = await runWorkspace(folder, 'workspace_search', { path: '.', pattern: 'needle' });
  assert.deepEqual(found.data.matches.map(match => match.file), ['src/app.js']);
  const listed = await runWorkspace(folder, 'workspace_list', { path: '.' });
  assert.deepEqual(listed.data.entries.map(entry => entry.name).sort(), ['.gitignore', 'src']);
  assert.equal(listed.data.hiddenByGitignore, 2, 'the listing says how many it left out');
  const { SemanticIndex } = await import('./semantic-index.mjs');
  const index = new SemanticIndex(join(folder, 'vectors.json'));
  const files = (await index.files(folder)).map(file => file.slice(folder.length + 1).replaceAll('\\', '/'));
  assert.deepEqual(files, ['src/app.js']);
});

test('the Agent Office tab wears the harness theme: its colours, readable text on the accent, and a dark room in light themes', async () => {
  const { officeThemeCss } = await import('./office-theme.mjs');
  const dark = officeThemeCss({ background: '#1a1024', surface: '#251733', accent: '#c084fc' });
  assert.match(dark, /^html:root \{ --bg: #1a1024; --surface: #251733;/);
  assert.match(dark, /--accent: #c084fc;/);
  assert.match(dark, /--accent-ink: #000;/, 'a light accent gets dark text');
  assert.match(dark, /color-scheme: dark;/);
  assert.doesNotMatch(dark, /\.stage/);
  const light = officeThemeCss({ background: '#fbfbfd', surface: '#f2f3f6', accent: '#2d57da' });
  assert.match(light, /--text: #15171c;/);
  assert.match(light, /--accent-ink: #fff;/);
  assert.match(light, /--warn-text: #8a5300;/, 'status colours deepen to read on a light background');
  assert.match(light, /html:root \.stage \{ --text: #eef1f5;/, 'the night-time room keeps light text on its panels');
  // A surface that would be unreadable falls back to the background, as the harness does.
  assert.match(officeThemeCss({ background: '#ffffff', surface: '#000000', accent: '#2d57da' }), /--surface: #ffffff;/);
  assert.equal(officeThemeCss({ background: 'red', surface: '#000000', accent: '#2d57da' }), '', 'unusable colours leave the office as it is');
  assert.equal(officeThemeCss(null), '');
});

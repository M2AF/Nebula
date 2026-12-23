import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UnslothClient, configureUnsloth, normalizeUnslothUrl, openAiMessages } from './unsloth.mjs';
import { activeModel, chatSettings, normalizeSettings, streamChat, installedModels, loadedModels, unloadModel } from './ollama.mjs';
import { TranscriptStore } from './learning.mjs';
import { runAgent } from './agent.mjs';
import { unslothRuntime } from './unsloth-runtime.mjs';

const settings = normalizeSettings({ inferenceBackend: 'unsloth', unslothModel: 'unsloth/test:UD-Q4_K_XL',
  unslothFastModel: 'fast', unslothReviewModel: 'review', unslothUrl: 'http://127.0.0.1:18888/v1' });
const event = data => 'data: ' + JSON.stringify(data) + '\r\n\r\n';
const chunk = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
function streamed(parts, { end = true, bytes = 7 } = {}) {
  const body = Buffer.from(parts.map(event).join('') + (end ? 'data: [DONE]\r\n\r\n' : ''));
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < body.length; i += bytes) controller.enqueue(body.subarray(i, i + bytes));
    controller.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
}
test('backend selection keeps separate model names, defaults and credentials out of workspace settings', () => {
  assert.equal(normalizeSettings().inferenceBackend, 'ollama');
  assert.equal(normalizeSettings({ unslothApiKey: 'secret' }).unslothApiKey, undefined);
  assert.equal(settings.unslothUrl, 'http://127.0.0.1:18888');
  assert.equal(activeModel(settings), settings.unslothModel);
  assert.equal(activeModel({ ...settings, useFast: true }), 'fast');
  assert.equal(activeModel({ ...settings, useCpuModel: true }), 'review');
  const route = chatSettings({ ...settings, useCpuModel: true, qualityMode: true });
  assert.equal(route.host, settings.unslothUrl);
  assert.equal(route.cpuOnly, false);
  assert.equal(route.qualityMode, true);
  assert.equal(route.model, 'review');
  assert.equal(route.swarmWorkers, settings.swarmWorkers);
  assert.equal(chatSettings({ ...settings, useCpuModel: true, qualityMode: false }).cpuOnly, true);
  assert.equal(normalizeSettings(chatSettings({ ...settings, unslothModel: 'unsloth/' + 'a'.repeat(120) })).model, 'unsloth/' + 'a'.repeat(120));
  assert.throws(() => normalizeUnslothUrl('https://key@example.com'), /credentials/);
  assert.throws(() => normalizeUnslothUrl('file:///secret'), /HTTP/);
});
test('model discovery authenticates, normalizes URLs and preserves unknown load state', async () => {
  const client = new UnslothClient({ url: settings.unslothUrl + '/v1/', key: 'test-key', fetchImpl: async (url, options) => {
    assert.equal(url, settings.unslothUrl + '/v1/models');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    assert.equal(options.redirect, 'error');
    return Response.json({ data: [{ id: 'one', loaded: true }, { id: 'two' }, { id: 'three', loaded: false }] });
  } });
  assert.deepEqual(await client.models(), [{ id: 'one', loaded: true }, { id: 'two', loaded: null }, { id: 'three', loaded: false }]);
});
test('authentication errors are useful and server errors cannot echo the API key', async () => {
  const client = new UnslothClient({ key: 'test-secret', fetchImpl: async () => Response.json({ error: { message: 'echo test-secret' } }, { status: 401 }) });
  await assert.rejects(client.models(), /API key refused/);
  client.fetch = async () => Response.json({ error: { message: 'echo test-secret' } }, { status: 500 });
  await assert.rejects(client.models(), error => !error.message.includes('test-secret') && error.message.includes('[redacted]'));
});
test('SSE streams split UTF-8, reasoning, content, usage and parallel tool arguments', async () => {
  let request;
  const deltas = [];
  const client = new UnslothClient({ fetchImpl: async (url, options) => {
    request = JSON.parse(options.body);
    return streamed([
      chunk({ reasoning_content: 'Thinking…' }), chunk({ content: 'Café 🦥' }),
      chunk({ tool_calls: [{ index: 1, id: 'b', function: { name: 'two', arguments: '{"y":' } },
        { index: 0, id: 'a', function: { name: 'one', arguments: '{"x":' } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: '1}' } }, { index: 1, function: { arguments: '2}' } }] }, 'tool_calls'),
      { choices: [], usage: { prompt_tokens: 123, completion_tokens: 45 } }
    ], { bytes: 1 });
  } });
  const reply = await client.chat({ messages: [{ role: 'user', content: 'go' }], tools: [{ type: 'function', function: { name: 'one' } }],
    settings, onDelta: delta => deltas.push(delta) });
  assert.equal(reply.content, 'Café 🦥');
  assert.equal(reply.thinking, 'Thinking…');
  assert.equal(reply.promptTokens, 123);
  assert.equal(reply.outputTokens, 45);
  assert.deepEqual(reply.tool_calls.map(call => [call.id, call.function.name, call.function.arguments]), [['a', 'one', { x: 1 }], ['b', 'two', { y: 2 }]]);
  assert.equal(request.enable_tools, false);
  assert.equal(request.temperature, undefined, 'keep Unsloth author sampling defaults');
  assert.equal(request.max_tokens, settings.numPredict);
  assert.equal(request.tools[0].function.name, 'one');
  assert.equal(request.reasoning_effort, undefined, 'only models with explicit reasoning levels send reasoning_effort');
  assert.equal(deltas.length, 2);
});
test('Muse Glimmer 1.5 forwards reasoning_effort to Unsloth chat completions', async () => {
  const sent = [];
  const client = new UnslothClient({ fetchImpl: async (url, options) => {
    sent.push(JSON.parse(options.body));
    return streamed([chunk({ content: 'ok' }, 'stop')]);
  } });
  await client.chat({ messages: [{ role: 'user', content: 'hi' }], settings: { ...settings, model: 'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL', qwenReasoningEffort: 'medium' } });
  await client.chat({ messages: [{ role: 'user', content: 'hi' }], settings: { ...settings, model: 'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL', think: false } });
  assert.equal(sent[0].reasoning_effort, 'medium');
  assert.equal(sent[0].temperature, undefined);
  assert.equal(sent[1].reasoning_effort, undefined);
  assert.deepEqual(sent[1].chat_template_kwargs, { enable_thinking: false });
});
test('history preserves OpenAI IDs and synthesizes IDs for old Ollama tool transcripts, without mutation', () => {
  const messages = [{ role: 'assistant', content: '', tool_calls: [
    { id: 'original', function: { name: 'read', arguments: { path: 'a' } } },
    { function: { name: 'read', arguments: { path: 'b' } } }
  ] }, { role: 'tool', tool_name: 'read', content: 'A' }, { role: 'tool', tool_name: 'read', content: 'B' },
  { role: 'user', content: 'Look', images: ['YWJj'] }];
  const before = structuredClone(messages);
  const wire = openAiMessages(messages);
  assert.equal(wire[1].tool_call_id, 'original');
  assert.equal(wire[2].tool_call_id, wire[0].tool_calls[1].id);
  assert.equal(wire[0].tool_calls[0].function.arguments, '{"path":"a"}');
  assert.equal(wire[3].content[1].image_url.url, 'data:image/png;base64,YWJj');
  assert.deepEqual(messages, before);
});
test('malformed, truncated and non-object tool calls never reach execution', async () => {
  for (const args of ['{broken', '[]', 'null']) {
    const client = new UnslothClient({ fetchImpl: async () => streamed([chunk({ tool_calls: [{ index: 0, function: { name: 'write', arguments: args } }] }, 'tool_calls')]) });
    await assert.rejects(client.chat({ messages: [], settings }), /malformed|invalid tool/);
  }
  const client = new UnslothClient({ fetchImpl: async () => streamed([chunk({ tool_calls: [{ index: 0, function: { name: 'write', arguments: '{}' } }] }, 'length')]) });
  await assert.rejects(client.chat({ messages: [], settings }), /reply budget/);
  client.fetch = async () => streamed([chunk({ content: 'partial' })], { end: false });
  await assert.rejects(client.chat({ messages: [], settings }), /ended before completion/);
});
test('caller cancellation reaches fetch and concise/repeated thinking aborts generation', async () => {
  const controller = new AbortController(); controller.abort();
  const client = new UnslothClient({ fetchImpl: async (url, options) => { options.signal.throwIfAborted(); } });
  await assert.rejects(client.chat({ messages: [], settings, signal: controller.signal }), { name: 'AbortError' });
  let signal;
  client.fetch = async (url, options) => { signal = options.signal; return streamed([chunk({ reasoning_content: 'x'.repeat(2100) })]); };
  const reply = await client.chat({ messages: [], settings: { ...settings, thinkingEffort: 'concise' } });
  assert.equal(reply.doneReason, 'thinking-limit');
  assert.equal(signal.aborted, true);
  client.fetch = async () => streamed([chunk({ content: 'x'.repeat(400) })]);
  assert.equal((await client.chat({ messages: [], settings, repetitionStart: () => 20 })).doneReason, 'repetition');
});
test('selected host lifecycle discovers, unloads and verifies using Unsloth management routes', async t => {
  configureUnsloth({ url: settings.unslothUrl, key: 'key' });
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; configureUnsloth(); });
  let loaded = true;
  globalThis.fetch = async url => {
    if (url.endsWith('/models/unload')) { loaded = false; return Response.json({ success: true }); }
    assert.ok(url.endsWith('/v1/models') || url.endsWith('/api/inference/loaded-models'));
    return Response.json({ data: loaded ? [{ id: 'test', loaded: true }] : [] });
  };
  assert.deepEqual(await installedModels({ host: settings.unslothUrl }), new Set(['test']));
  assert.deepEqual(await loadedModels({ host: settings.unslothUrl }), [{ name: 'test', size: null, vram: null }]);
  // Nebula did not load 'test' (and this fixture has no listener whose process can be identified), so it is
  // left loaded: Nebula never unloads a model it cannot prove it loaded.
  assert.equal(await unloadModel('test', { host: settings.unslothUrl }), false);
  assert.deepEqual(await loadedModels({ host: settings.unslothUrl }), [{ name: 'test', size: null, vram: null }]);
});
test('agent completes a real tool round trip through selected Unsloth protocol with normal tool validation', async t => {
  configureUnsloth({ url: settings.unslothUrl }); unslothRuntime.invalidate();
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let requests = 0, calls = 0, resident = false;
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/api/inference/load')) { resident = true; return Response.json({ success: true }); }
    if (url.endsWith('/models/unload')) { resident = false; return Response.json({ success: true }); }
    if (url.endsWith('/api/inference/loaded-models')) return Response.json({ data: resident ? [{ id: settings.unslothModel }] : [] });
    assert.equal(url, settings.unslothUrl + '/v1/chat/completions');
    const body = JSON.parse(options.body);
    requests++;
    if (requests === 1) return streamed([chunk({ tool_calls: [{ index: 0, id: 'calc-id', function: { name: 'test_calc', arguments: '{"a":21}' } }] }, 'tool_calls')]);
    const observation = body.messages.find(message => message.role === 'tool');
    assert.equal(observation.tool_call_id, 'calc-id');
    assert.match(observation.content, /42/);
    return streamed([chunk({ content: '42' }, 'stop')]);
  };
  const answer = await runAgent({ task: 'Use test_calc to double 21 and report the result.', settings: { ...chatSettings(settings), think: false },
    record: async () => {},
    extraTools: [{ risk: 'read', definition: { type: 'function', function: { name: 'test_calc', parameters: { type: 'object', properties: { a: { type: 'number' } }, required: ['a'] } } },
      run: async ({ a }) => { calls++; return { data: { value: a * 2 } }; } }] });
  assert.match(answer, /42/);
  assert.equal(calls, 1);
  assert.equal(requests, 2);
});
test('curated training export includes only thumbs-up runs, maps tool IDs, and scrubs secrets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-unsloth-training-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new TranscriptStore(join(dir, 'runs'));
  const messages = [{ role: 'user', content: 'Help' }, { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read', arguments: { path: 'safe', token: 'ghp_abcdefghijklmnopqrstuvwxyz123' } } }] },
    { role: 'tool', tool_name: 'read', content: 'ok' }];
  const up = await store.save({ chatId: 'c', task: 'one', answer: 'Done', messages });
  await store.rate(up, 'up');
  await store.save({ chatId: 'c', task: 'unrated', answer: 'Exclude', messages });
  const bad = await store.save({ chatId: 'c', task: 'bad', answer: 'Exclude bad', messages }); await store.rate(bad, 'down');
  const file = join(dir, 'train.jsonl');
  assert.deepEqual(await store.exportJsonl(file, { includeUnrated: false, openAiFormat: true }), { runs: 1, rated: 1 });
  const lines = (await readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.doesNotMatch(await readFile(file, 'utf8'), /ghp_abcdef/);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].messages[2].tool_call_id, lines[0].messages[1].tool_calls[0].id);
  assert.equal(typeof lines[0].messages[1].tool_calls[0].function.arguments, 'string');
});

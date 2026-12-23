import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { buildSystemPrompt, runAgent } from './agent.mjs';
import { checkResponse, responseContractFor } from './self-correction.mjs';
import { activeModel, chatSettings, normalizeSettings } from './ollama.mjs';
import { MemoryStore } from './memory.mjs';
import { setOllamaHost } from './ollama-host.mjs';
import { loadRepoContext } from './repo-context.mjs';
import { isLightweightChat, checkCpuPromptBudget, cpuPromptBudget, explicitlyRequestsCpuOpinion } from './chat-context.mjs';
import { secondOpinionTool } from './dual-model.mjs';
const call = (name, args) => ({ function: { name, arguments: args } });

test('8K Qwen accepts a short peer request with desktop tools and heavy automatic context', async t => {
  const folder = await fixture(t);
  const task = 'Work out 17 × 23 + 19 yourself. Then call cpu_second_opinion and ask Qwen to solve the same calculation independently, without sharing your answer. Report both answers and whether they agree. Actually use the tool; don’t simulate Qwen’s response.';
  const settings = { useCpuModel: true, numCtx: 8192, cpuContext: 8192, numPredict: 4096, model: 'qwen4:35b-a3b-q4_K_M' };
  const extras = ['pc_find', 'office_look', 'mcp_office_delegate_task', ...Array.from({length:60},(_,i)=>'mcp_fixture_'+i)].map(name=>({risk:'read',server:'fixture',definition:{type:'function',function:{name,description:'Connected capability documentation. '.repeat(40),parameters:{type:'object',properties:{}}}},run:async()=>({data:{}})}));
  extras.push(secondOpinionTool({peer:'gemma4:12b',consult:async()=>({data:{answer:'410'}})}));
  let turns = 0;
  const answer = await runAgent({ task, folder, writable: true, shell: true, browser: { extended: true }, settings, record: async()=>{}, extraTools:extras,
    memory:'User preference: respect approvals. '.repeat(35), guidance:'Verify edits before claiming completion. '.repeat(35),
    skill:'EXPLICIT_SKILL_MUST_REMAIN', skills:[{name:'auto-skill',body:'Automatic optional skill instructions. '.repeat(170)}],
    recalled:Array.from({length:6},()=>({text:'Optional recalled context. '.repeat(20),created:'2026-12-04'})),
    repoContext:{instructions:[{file:'AGENTS.md',text:'REPO_INSTRUCTIONS_MUST_REMAIN'}]},
    infer:async(messages,tools)=>{
      checkCpuPromptBudget(messages,tools,settings);
      if (!turns) t.diagnostic('Packed CPU request: ' + JSON.stringify(cpuPromptBudget(messages, tools, settings)));
      assert.ok(messages.some(m=>m.content.includes(task)), 'current user message is unchanged');
      assert.ok(messages.some(m=>m.content.includes('EXPLICIT_SKILL_MUST_REMAIN')));
      assert.ok(messages.some(m=>m.content.includes('REPO_INSTRUCTIONS_MUST_REMAIN')));
      assert.match(messages[0].content,/User preference: respect approvals/);
      if(++turns===1) return {tool_calls:[call('second_opinion',{question:'17 × 23 + 19?'})]};
      return {content:'Both answers are 410.'};
    }});
  assert.match(answer,/410/);
});

test('the same second-opinion tool works with either peer and accepts its legacy call name', async () => {
  for (const peer of ['qwen4:35b-a3b-q4_K_M', 'gemma4:12b']) {
    let invoked = 0, turns = 0;
    const tool = secondOpinionTool({ peer, consult: async ({ question }) => { invoked++; assert.equal(question, '2 + 3?'); return { data: { model: peer, answer: '5' } }; } });
    assert.equal(tool.definition.function.name, 'second_opinion');
    const answer = await runAgent({ task: 'Explain the comparison.', settings: { numCtx: 8192 }, record: async () => {}, extraTools: [tool], infer: async (messages, tools) => {
      assert.deepEqual(tools.map(t => t.function.name), ['calculate', 'second_opinion']);
      if (++turns === 1) return { content: '', tool_calls: [call('cpu_second_opinion', { question: '2 + 3?' })] };
      assert.equal(messages.at(-1).tool_name, 'second_opinion');
      return { content: 'Both answers are 5.' };
    } });
    assert.equal(invoked, 1); assert.match(answer, /Both answers/);
  }
});

test('final answers reconcile a stale checklist without automatically completing blocked steps', async t => {
  const folder = await fixture(t);
  for (const blocked of [false, true]) {
    let turn = 0, latest;
    const answer = await runAgent({ task: 'Explain the result.', folder, record: async () => {}, settings: { think: false },
      hooks: { onTodos: items => { latest = items; } }, infer: async messages => {
        turn++;
        if (turn === 1) return { content: '', tool_calls: [call('todo_write', { items: [{ id: 'one', text: 'Compare results', status: 'in_progress' }] })] };
        if (turn === 2) return { content: blocked ? 'Blocked by missing input.' : 'Both results agree.' };
        if (turn === 3) assert.match(messages.at(-1).content, /reconcile the task checklist/);
        if (blocked) return { content: 'Blocked by missing input.' };
        if (turn === 3) return { content: '', tool_calls: [call('todo_write', { items: [{ id: 'one', text: 'Compare results', status: 'completed' }] })] };
        return { content: 'Both results agree.' };
      } });
    assert.equal(latest[0].status, blocked ? 'in_progress' : 'completed');
    assert.match(answer, blocked ? /Blocked/ : /agree/);
    assert.equal(turn, blocked ? 3 : 4, 'checklist nudge is bounded');
  }
});

test('simple greetings skip retrieval while actual tasks and follow-ups keep normal routing', () => {
  for (const text of ['Hi!', 'Hi what are you good at?', 'What can you do?', 'Thanks.']) assert.equal(isLightweightChat(text), true);
  for (const text of ['Hi, fix my app', 'What can you do with this file?', 'Continue', 'Yes', 'What are you good at? Read this file.']) assert.equal(isLightweightChat(text), false);
  assert.match(buildSystemPrompt({ model: 'qwen4:35b-a3b-q4_K_M' }), /^You are Qwen,/);
  assert.equal(explicitlyRequestsCpuOpinion('Then call `cpu_second_opinion` to check.'), true);
  assert.equal(explicitlyRequestsCpuOpinion('Ask Qwen to review this.'), true);
  assert.equal(explicitlyRequestsCpuOpinion('Ask Gemma to review this.'), true);
  assert.equal(explicitlyRequestsCpuOpinion('Use second_opinion to review this.'), true);
  assert.equal(explicitlyRequestsCpuOpinion('What does cpu_second_opinion mean?'), false);
  assert.equal(explicitlyRequestsCpuOpinion("Don't ask Qwen; answer yourself."), false);
  assert.equal(explicitlyRequestsCpuOpinion('Do not call cpu_second_opinion.'), false);
  assert.equal(explicitlyRequestsCpuOpinion('Explain "call cpu_second_opinion".'), false);
});

test('CPU context check explains oversized requests without modifying the message', () => {
  const settings = { useCpuModel: true, numCtx: 8192, numPredict: 4096 };
  checkCpuPromptBudget([{ role: 'user', content: 'Hello' }], [], settings);
  const messages = [{ role: 'user', content: 'Long material. '.repeat(3000) }];
  const original = JSON.stringify(messages);
  assert.throws(() => checkCpuPromptBudget(messages, [], settings), /message has not been truncated/);
  assert.equal(JSON.stringify(messages), original);
  checkCpuPromptBudget(messages, [], { ...settings, useCpuModel: false });
});

test('8K chat discovers tools on demand without sending every schema or bypassing approval', async () => {
  let calls = 0, denied = 0, executed = false;
  const extraTools = Array.from({ length: 60 }, (_, i) => ({ risk: 'read',
    definition: { type: 'function', function: { name: 'large_capability_' + i, description: 'Independent capability ' + i + '. ' + 'Detailed schema documentation. '.repeat(100), parameters: { type: 'object', properties: {} } } },
    run: async () => ({ data: {} }) }));
  extraTools.push({ risk: 'write', definition: { type: 'function', function: { name: 'file_update', description: 'Update a file.', parameters: { type: 'object', properties: {} } } },
    run: async () => { executed = true; return { data: {} }; } });
  const answer = await runAgent({ task: 'Explain available operations.', settings: { numCtx: 8192, think: false }, extraTools, record: async () => {},
    skill: 'Keep this selected skill instruction.',
    skillCatalog: Array.from({ length: 100 }, (_, i) => ({ name: 'catalog_skill_' + i, description: 'A relevant specialist.' })),
    approve: async () => { denied++; return false; },
    infer: async (messages, tools) => {
      calls++;
      assert.ok(JSON.stringify({ messages, tools }).length < 8192 * 3, 'first request must leave space for response/template');
      if (calls === 1) {
        assert.deepEqual(tools.map(t => t.function.name), ['calculate', 'tool_search']);
        assert.match(messages.at(-1).content, /Keep this selected skill instruction/);
        assert.doesNotMatch(messages.at(-1).content, /catalog_skill_99/);
        return { content: '', tool_calls: [call('tool_search', { query: 'file update' })] };
      }
      if (calls === 2) {
        assert.ok(tools.some(t => t.function.name === 'file_update'));
        return { content: '', tool_calls: [call('file_update', {})] };
      }
      return { content: 'The change was denied.' };
    } });
  assert.match(answer, /denied/); assert.equal(denied, 1); assert.equal(executed, false);
});
async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-healing-'));
  t.after(async () => { if (!resolve(folder).startsWith(resolve(tmpdir())) || !basename(folder).startsWith('nebula-healing-')) throw Error('Unexpected fixture'); await rm(folder, { recursive: true, force: true }); });
  return folder;
}

test('contracts validate schemas and remove only a single complete JSON fence', () => {
  const contract = { type: 'json', schema: { type: 'object', required: ['count'], properties: { count: { type: 'integer' } }, additionalProperties: false } };
  assert.equal(responseContractFor('Return only JSON object with the result.').shape, 'object');
  assert.equal(responseContractFor('Explain why "Return only JSON" can be ignored by a model.'), null);
  assert.equal(checkResponse('```json\n{"count":4}\n```', contract).answer, '{"count":4}');
  assert.equal(checkResponse('{"count":"4"}', contract).pass, false);
  assert.equal(checkResponse('Explanation\n```json\n{"count":4}\n```', contract).pass, false);
  assert.equal(checkResponse('{"count":3}\n{"count":4}', contract).pass, false);
});

test('invalid structured output is repaired with feedback, and repeated failures stop', async () => {
  let attempts = 0;
  const answer = await runAgent({ task: 'Return only JSON object with count.', settings: { maxSteps: 8 },
    infer: async messages => { attempts++; if (attempts === 2) assert.match(messages.at(-1).content, /JSON/); return { content: attempts === 1 ? 'Here is your result' : '{"count":4}' }; } });
  assert.equal(answer, '{"count":4}'); assert.equal(attempts, 2);
  let invalid = 0;
  await assert.rejects(runAgent({ task: 'Return only JSON.', settings: { maxSteps: 8 }, infer: async () => { invalid++; return { content: 'no' }; } }), /verification failed/);
  assert.equal(invalid, 3);
});

test('malformed Ollama tool-call arguments retry without executing the rejected response', async t => {
  const folder = await fixture(t); await writeFile(join(folder, 'note.txt'), 'observed');
  let n = 0;
  const trace = [];
  const answer = await runAgent({ task: 'Read note.txt.', folder, record: event => trace.push(event), infer: async messages => {
    if (++n === 1) throw Error('Ollama: invalid arguments in call to tool "workspace_read": invalid character');
    if (n === 2) { assert.match(messages.at(-1).content, /not executed/); return { tool_calls: [call('workspace_read', { path: 'note.txt', line: 1 })] }; }
    return { content: 'observed' };
  } });
  assert.equal(answer, 'observed'); assert.equal(trace.filter(e => e.type === 'tool').length, 1);
});

test('existing Node test scripts become the default verification gate; placeholders do not', async t => {
  const folder = await fixture(t);
  await writeFile(join(folder, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' }, packageManager: 'pnpm@10.0.0' }));
  const context = await loadRepoContext(folder);
  assert.equal(context.verify.source, 'package.json');
  assert.match(context.verify.command, /^pnpm(?:\.cmd)? test$/);
  await writeFile(join(folder, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
  assert.equal((await loadRepoContext(folder)).verify, null);
});

test('Gemma stalls change only this run to thinking off; Qwen retains its strategy', async () => {
  for (const model of ['gemma4:12b', 'qwen4:35b-a3b-q4_K_M']) {
    let n = 0;
    const answer = await runAgent({ task: 'Explain a concept.', settings: { model }, infer: async (_messages, _tools, options) => {
      if (++n === 1) return { content: '', doneReason: 'repetition' };
      assert.equal(options.settingsPatch.think, model.startsWith('gemma') ? false : undefined);
      return { content: 'Recovered.' };
    } });
    assert.equal(answer, 'Recovered.');
  }
});

test('verification failure consults a peer once and verifies the actual repaired file', async t => {
  const folder = await fixture(t);
  await writeFile(join(folder, 'verify.mjs'), "import{readFileSync}from'node:fs';import assert from'node:assert/strict';assert.equal(readFileSync('result.txt','utf8'),'12');");
  let peer = 0, n = 0;
  const replies = [
    { tool_calls: [call('workspace_write', { path: 'result.txt', content: 'wrong' })] },
    { content: 'Done.' }, { content: 'Done.' },
    { tool_calls: [call('workspace_write', { path: 'result.txt', content: '12' })] }, { content: 'Fixed.' }
  ];
  const answer = await runAgent({ task: 'Fix the result.', folder, writable: true, record: () => {}, approve: async () => true,
    verifyCommand: 'node verify.mjs', settings: { maxSteps: 12 }, requestSecondOpinion: async ({ feedback }) => { peer++; assert.match(feedback, /AssertionError/); return 'Write the required value and rerun the original check.'; },
    infer: async () => { n++; return replies.shift(); } });
  assert.equal(answer, 'Fixed.'); assert.equal(peer, 1); assert.equal(n, 5);
  assert.equal(await readFile(join(folder, 'result.txt'), 'utf8'), '12');
});

test('failed verification never returns an unsupported success claim or saves a lesson', async t => {
  const folder = await fixture(t);
  await writeFile(join(folder, 'verify.mjs'), "throw Error('Still broken');");
  let n = 0, lessons = 0;
  const answer = await runAgent({ task: 'Fix the file.', folder, writable: true, record: () => {}, approve: async () => true,
    verifyCommand: 'node verify.mjs', hooks: { onLesson: () => lessons++ }, infer: async () => ++n === 1
      ? { tool_calls: [call('workspace_write', { path: 'result.txt', content: 'wrong' })] } : { content: 'Everything passes!' } });
  assert.match(answer, /verification has not passed/); assert.doesNotMatch(answer, /Everything passes/); assert.equal(lessons, 0);
});

test('recovering a tool alone does not authorize automatic learning', async t => {
  const folder = await fixture(t); await writeFile(join(folder, 'real.txt'), 'found');
  const replies = [{ tool_calls: [call('workspace_read', { path: 'missing.txt', line: 1 })] },
    { tool_calls: [call('workspace_read', { path: 'real.txt', line: 1 })] }, { content: 'Found it.' }];
  let lessons = 0;
  await runAgent({ task: 'Read the file.', folder, record: () => {}, infer: async () => replies.shift(), hooks: { onLesson: () => lessons++ } });
  assert.equal(lessons, 0);
});

test('verified lessons persist model scope and do not leak across models', async t => {
  setOllamaHost('http://127.0.0.1:1');
  const folder = await fixture(t), file = join(folder, 'memory.json');
  const store = await new MemoryStore(file).load();
  await store.add('Check validation output before accepting a repair.', { kind: 'lesson', model: 'gemma4:12b', verified: true });
  await store.add('Check validation output with the original tests.', { kind: 'lesson', model: 'qwen4:35b-a3b-q4_K_M', verified: true });
  await store.add('The user likes short validation summaries.');
  const loaded = await new MemoryStore(file).load();
  const found = await loaded.search('validation', { model: 'gemma4:12b', minScore: -1, limit: 20 });
  assert.equal(found.length, 2);
  assert.ok(found.every(x => !x.text.includes('original tests')));
  assert.equal(loaded.list('lesson')[0].verified, true);
});

test('direct Qwen chat keeps CPU placement and its own context without mutating Gemma settings', () => {
  const settings = normalizeSettings({ useCpuModel: true, numCtx: 65536, cpuContext: 8192, numGpu: 999 });
  assert.equal(activeModel(settings), settings.cpuModel);
  const route = chatSettings(settings);
  assert.equal(route.numGpu, 0); assert.equal(route.numCtx, 8192); assert.equal(route.numPredict, 4096);
  assert.equal(route.host, 'http://127.0.0.1:11436');
  assert.equal(settings.numGpu, 999); assert.equal(settings.numCtx, 65536);
});

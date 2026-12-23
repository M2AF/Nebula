// The swarm: many small jobs on the Fast model at once, with the Smart model stepping aside while it runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { maxSwarmTasks, runSwarm, SwarmServer, swarmHost, swarmTool } from './swarm.mjs';
import { buildSystemPrompt, runAgent } from './agent.mjs';
import { normalizeSettings } from './ollama.mjs';

/** A fake chat that takes `ms` per job and records how many ran at once. */
function fakeChat(ms = 20, answer = messages => 'Done: ' + messages[1].content.split('\n')[0]) {
  const seen = { now: 0, most: 0, calls: [] };
  const chat = async ({ messages, settings, host }) => {
    seen.calls.push({ messages, settings, host });
    seen.most = Math.max(seen.most, ++seen.now);
    await new Promise(resolve => setTimeout(resolve, ms));
    seen.now--;
    return { content: typeof answer === 'function' ? answer(messages) : answer };
  };
  return { chat, seen };
}

test('jobs run `workers` at a time, answers come back in the jobs\' order, and a failed job does not sink the rest', async () => {
  const { chat, seen } = fakeChat();
  const tasks = Array.from({ length: 10 }, (_, index) => ({ prompt: 'Job ' + (index + 1) }));
  tasks[3] = { prompt: 'Job 4', file: 'missing.txt' };
  const progress = [];
  const results = await runSwarm({ tasks, model: 'gemma4:e4b', workers: 4, host: 'http://h', instructions: 'Answer in one line.', chat,
    readFile: async path => { if (path === 'missing.txt') throw new Error('No such file'); return 'text'; }, onProgress: done => progress.push(done) });
  assert.equal(seen.most, 4, 'never more than 4 at once');
  assert.deepEqual(results.map(result => result.job), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(results[0].answer, 'Done: Job 1');
  assert.equal(results[3].ok, false);
  assert.match(results[3].error, /No such file/);
  assert.equal(results.filter(result => result.ok).length, 9);
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const call = seen.calls[0];
  assert.match(call.messages[0].content, /one of several workers[\s\S]*Answer in one line\./, 'every worker gets the shared instructions');
  assert.equal(call.settings.think, false, 'workers answer without thinking');
  assert.equal(call.settings.model, 'gemma4:e4b');
  assert.equal(call.host, 'http://h');
});

test('a job with a file gets its text, and long answers are cut so all of them fit back in the Smart model', async () => {
  const { chat, seen } = fakeChat(1, 'x'.repeat(5000));
  const results = await runSwarm({ tasks: [{ prompt: 'Summarise this.', file: 'notes.md' }], model: 'm', workers: 8, host: 'h', chat, readFile: async () => 'The notes.' });
  assert.match(seen.calls[0].messages[1].content, /Summarise this\.\n\nFile notes\.md:\n"""\nThe notes\.\n"""/);
  assert.ok(results[0].answer.length < 4100 && results[0].answer.endsWith('[cut to fit]'));
  const many = await runSwarm({ tasks: Array.from({ length: 30 }, () => ({ prompt: 'p' })), model: 'm', workers: 8, host: 'h', chat });
  assert.ok(many.reduce((sum, result) => sum + result.answer.length, 0) <= 24000 + 30 * 20, 'thirty answers together stay within budget');
  const noFolder = await runSwarm({ tasks: [{ prompt: 'p', file: 'a.md' }], model: 'm', workers: 1, host: 'h', chat });
  assert.match(noFolder[0].error, /cannot read files/);
});

test('stopping the task stops the swarm', async () => {
  const controller = new AbortController();
  const { chat } = fakeChat(30);
  const pending = runSwarm({ tasks: Array.from({ length: 6 }, () => ({ prompt: 'p' })), model: 'm', workers: 2, host: 'h', chat, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(pending);
});

/** A fake Ollama process for SwarmServer. */
function fakeProcess() {
  const child = new EventEmitter();
  child.pid = 4321;
  child.exitCode = null;
  return child;
}

test('the swarm gets an Ollama of its own with the chosen number of slots, and it is stopped afterwards', async () => {
  let up = false;
  const spawned = [];
  const killed = [];
  const server = new SwarmServer({
    fetchImpl: async () => ({ ok: up }),
    spawnProcess: (file, args, options) => { spawned.push({ file, args, options }); setTimeout(() => { up = true; }, 5); return fakeProcess(); },
    kill: async pid => { killed.push(pid); up = false; },
    sleep: ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 5)))
  });
  assert.equal(await server.start({ executable: 'ollama.exe', workers: 8 }), swarmHost);
  assert.deepEqual(spawned[0].args, ['serve']);
  assert.equal(spawned[0].options.env.OLLAMA_HOST, '127.0.0.1:11435');
  assert.equal(spawned[0].options.env.OLLAMA_NUM_PARALLEL, '8');
  assert.equal(spawned[0].options.env.OLLAMA_MAX_LOADED_MODELS, '1');
  await server.stop();
  assert.deepEqual(killed, [4321]);
  // Something else on the port is refused rather than used.
  const busy = new SwarmServer({ fetchImpl: async () => ({ ok: true }), spawnProcess: () => assert.fail('must not start'), sleep: async () => {} });
  await assert.rejects(busy.start({ executable: 'ollama.exe', workers: 8 }), /already using port 11435/);
});

test('swarm_run frees the GPU, runs on the swarm Ollama and always stops it; with Ollama elsewhere it just sends the jobs there', async () => {
  const steps = [];
  const server = { start: async ({ workers }) => { steps.push('start ' + workers); return swarmHost; }, stop: async () => { steps.push('stop'); } };
  const base = {
    settings: () => ({ swarmWorkers: 8, fastModel: 'gemma4:e4b-it-q4_K_M' }), executable: async () => 'ollama.exe', mainHost: () => 'http://127.0.0.1:11434',
    freeGpu: async () => { steps.push('free gpu'); }, readFile: null, installed: async () => new Set(['gemma4:e4b-it-q4_K_M']), server,
    onStatus: text => steps.push(text)
  };
  const hosts = [];
  const run = async ({ tasks, host, workers }) => { hosts.push(host); return tasks.map((task, index) => ({ job: index + 1, ok: true, answer: 'a', workers })); };
  const local = swarmTool({ ...base, local: () => true, run });
  assert.equal(local.risk, 'read');
  assert.equal(local.definition.function.parameters.properties.tasks.maxItems, maxSwarmTasks);
  const result = await local.run({ tasks: [{ prompt: 'one' }, { prompt: 'two' }] });
  assert.equal(result.data.jobs, 2);
  assert.equal(result.data.workers, 8);
  assert.deepEqual(hosts, [swarmHost]);
  assert.deepEqual(steps.filter(step => !step.startsWith('Swarm:')), ['free gpu', 'start 8', 'stop']);

  steps.length = 0;
  const failing = swarmTool({ ...base, local: () => true, installed: async () => new Set(['gemma4:12b']) });
  await assert.rejects(failing.run({ tasks: [{ prompt: 'x' }] }), /Fast model gemma4:e4b-it-q4_K_M is not downloaded/);
  assert.equal(steps.at(-1), 'stop', 'the swarm Ollama is stopped even when the swarm fails');

  steps.length = 0;
  const remote = swarmTool({ ...base, local: () => false, run });
  await remote.run({ tasks: [{ prompt: 'x' }] });
  assert.equal(hosts.at(-1), 'http://127.0.0.1:11434');
  assert.deepEqual(steps.filter(step => !step.startsWith('Swarm:')), [], 'no GPU handoff and no swarm Ollama for a remote Ollama');
});

test('Gemma is told when to use the swarm, and swarm calls never run alongside each other', async () => {
  assert.match(buildSystemPrompt({ swarm: true }), /swarm_run/);
  assert.doesNotMatch(buildSystemPrompt({}), /swarm_run/);
  let running = 0;
  let overlapped = false;
  const tool = {
    definition: { type: 'function', function: { name: 'swarm_run', description: 's', parameters: { type: 'object', properties: { tasks: { type: 'array' } } } } },
    risk: 'read', run: async () => { if (running++) overlapped = true; await new Promise(resolve => setTimeout(resolve, 20)); running--; return { data: {} }; }
  };
  const call = { function: { name: 'swarm_run', arguments: { tasks: [{ prompt: 'p' }] } } };
  const replies = [{ tool_calls: [call, call] }, { content: 'Done' }];
  const seen = [];
  await runAgent({ task: 't', extraTools: [tool], record: () => {}, infer: async messages => { seen.push(messages[0].content); return replies.shift(); } });
  assert.equal(overlapped, false, 'two swarms would fight over the same Ollama');
  assert.match(seen[0], /Swarm: when a task splits/);
  assert.equal(normalizeSettings({}).swarmWorkers, 8);
  assert.equal(normalizeSettings({ swarmWorkers: 0 }).swarmWorkers, 0);
  assert.equal(normalizeSettings({ swarmWorkers: 40 }).swarmWorkers, 8);
});

test('a job\'s file can be in the open folder or anywhere on the PC by full path, read-only and never a secret file', async t => {
  const { mkdtemp, writeFile, rm, mkdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { swarmFileReader } = await import('./swarm.mjs');
  const { runWorkspace } = await import('./workspace-tools.mjs');
  const { pcRead } = await import('./pc-files.mjs');
  const root = await mkdtemp(join(tmpdir(), 'gemma-swarm-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'project');
  await mkdir(folder);
  await writeFile(join(folder, 'inside.md'), 'Inside the folder.\nSecond line.\n');
  await writeFile(join(root, 'outside.md'), 'Outside the folder.\n');
  await writeFile(join(root, '.env'), 'API_KEY=abcdefghijklmnop\n');
  await writeFile(join(root, 'long.txt'), Array.from({ length: 400 }, (_, index) => 'Line ' + index + ' ' + 'x'.repeat(90)).join('\n'));
  const deps = {
    readWorkspace: async (dir, path) => (await runWorkspace(dir, 'workspace_read', { path, line: 1 })).data,
    readPc: async path => (await pcRead({ path, line: 1, limit: 400 })).data
  };
  const read = swarmFileReader({ folder, ...deps });
  assert.equal(await read('inside.md'), 'Inside the folder.\nSecond line.\n');
  assert.equal(await read(join(root, 'outside.md')), 'Outside the folder.\n', 'a full path works outside the folder, without pc_read\'s line numbers');
  await assert.rejects(read(join(root, '.env')), /protected|secret/i);
  const long = await read(join(root, 'long.txt'));
  assert.ok(long.length < 16100 && long.endsWith('only this first part was read]'));
  const noFolder = swarmFileReader({ folder: '', ...deps });
  assert.equal(await noFolder(join(root, 'outside.md')), 'Outside the folder.\n', 'with no folder open, full paths still work');
  await assert.rejects(noFolder('outside.md'), /give the file's full path/);
});

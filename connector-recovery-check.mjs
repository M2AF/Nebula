// Exercise the production MCP client and agent in a disposable profile. The
// parent kills only its own agent process while the scripted connector holds
// a response. The connector's effect counter survives in the fixture profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { McpManager, parseMcpConfig } from './mcp.mjs';
import { runAgent } from './agent.mjs';
import { RunJournal } from './run-journal.mjs';
import { checkDir } from './check-output.mjs';

const [, , role, profile, phase] = process.argv;
const self = fileURLToPath(import.meta.url);
const read = path => readFile(path, 'utf8').catch(error => {
  if (error.code === 'ENOENT') return '';
  throw error;
});
const names = { cancel: 'cancel_task', safe: 'safe_set' };

async function scriptedServer(serverPhase) {
  const lines = createInterface({ input: process.stdin });
  const effects = join(profile, 'effects.txt');
  const schema = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
  const list = [
    { name: names.cancel, inputSchema: schema, annotations: { readOnlyHint: false, destructiveHint: true } },
    { name: names.safe, inputSchema: schema, annotations: { destructiveHint: false, idempotentHint: true } },
    { name: 'read_task', inputSchema: schema, annotations: { readOnlyHint: true } }
  ];
  for await (const line of lines) {
    const request = JSON.parse(line);
    if (request.id === undefined) continue;
    let result;
    if (request.method === 'initialize') {
      result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'recovery-fixture', version: '1' } };
    } else if (request.method === 'tools/list') result = { tools: list };
    else if (request.method === 'tools/call') {
      const { name, arguments: args } = request.params;
      if (name !== 'read_task') {
        await appendFile(join(profile, 'dispatches.txt'), name + '\n');
        if (name !== names.safe || !(await read(effects)).includes(names.safe))
          await appendFile(effects, name + '\n');
      }
      if (name !== 'read_task' && serverPhase === 'first') continue;
      const stopped = (await read(effects)).includes(names.cancel);
      result = { content: [{ type: 'text', text: JSON.stringify({ id: args.id, status: stopped ? 'cancelled' : 'running' }) }] };
    } else result = {};
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
  }
}

async function worker() {
  const [scenario, state] = phase.split(':');
  const effects = join(profile, 'effects.txt');
  const journal = new RunJournal(join(profile, 'agent-journal'));
  const old = state === 'resume' ? await journal.load('first') : null;
  const tool = 'mcp_office_' + names[scenario];
  const mcp = new McpManager({ store: { load: async () => ({}), save: async () => {} } });
  // Configuration stays identical across restart. The fake server chooses its phase
  // from whether the parent has finished the crash checkpoint in this profile.
  await mcp.init(parseMcpConfig({ office: { command: process.execPath, args: [self, 'server', profile] } }));
  try {
    const armed = mcp.agentTools();
    assert.ok(armed.some(entry => entry.definition.function.name === tool), JSON.stringify(mcp.status()));
    let sent = false, discovery = 0, result;
    await runAgent({ task: 'Apply the specified action in the scripted fixture.', writable: false,
      settings: { model: 'gemma4:12b', numCtx: 8192 },
      extraTools: armed, resumeCheckpoint: old, record: async event => { if (event.name === tool) result = event.result; },
      approve: async request => {
        if (state === 'resume') {
          assert.equal(request.alwaysAsk, true, 'a new approval card is required after restart');
          await appendFile(join(profile, 'approval.txt'), 'fresh\n');
          assert.equal((await read(effects)).trim().split('\n').length, 1);
        }
        return true;
      },
      hooks: { onEffectIntent: intent => journal.save({ runId: state, intent }) },
      infer: async (_history, offered) => {
        if (sent) return { content: 'The fixture action finished.' };
        if (!offered.some(candidate => candidate.function.name === tool)) {
          assert.ok(discovery++ < 5, 'connector tool discovery should activate the requested tool');
          return { tool_calls: [{ function: { name: 'tool_search', arguments: { query: tool } } }] };
        }
        sent = true;
        return { tool_calls: [{ function: { name: tool, arguments: { id: 'fixture-id' } } }] };
      }
    });
    assert.equal(result?.ok, true, JSON.stringify(result));
    if (state === 'resume' && scenario === 'cancel') assert.equal(result?.reconciled, true);
    await journal.remove('first');
    await journal.remove('resume');
  } finally { await mcp.closeAll(); }
}

async function fixture() {
  for (const scenario of ['cancel', 'safe']) {
    const folder = await mkdtemp(join(checkDir('connector-recovery'), 'profile-'));
    let child, closed;
    const launch = phase => {
      child = spawn(process.execPath, [self, 'worker', folder, scenario + ':' + phase], { windowsHide: true, stdio: 'inherit' });
      closed = once(child, 'exit');
      return closed;
    };
    try {
      launch('first');
      const effects = join(folder, 'effects.txt'), journal = new RunJournal(join(folder, 'agent-journal'));
      const deadline = Date.now() + 20000;
      while (!(await read(effects)).trim()) {
        if (child.exitCode !== null || Date.now() > deadline) throw Error('The connector did not record its effect.');
        await delay(40);
      }
      const row = await journal.load('first');
      assert.equal(row?.intent?.tool, 'mcp_office_' + names[scenario]);
      child.kill();
      await closed;
      await appendFile(join(folder, 'crashed.txt'), 'yes');
      assert.deepEqual(await launch('resume'), [0, null]);
      const dispatches = (await read(join(folder, 'dispatches.txt'))).trim().split('\n').length;
      assert.equal(dispatches, scenario === 'cancel' ? 1 : 2);
      assert.equal((await read(effects)).trim().split('\n').length, 1, 'exactly one observable state change');
      assert.equal(await read(join(folder, 'approval.txt')), scenario === 'cancel' ? '' : 'fresh\n');
      assert.deepEqual(await journal.listInterrupted(), []);
      console.log('PASS ' + (scenario === 'cancel' ? 'non-idempotent connector read-back prevented a duplicate effect' : 'idempotent connector retry obtained fresh approval before dispatch'));
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await closed; }
      await rm(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

if (role === 'server') {
  await scriptedServer(await read(join(profile, 'crashed.txt')) ? 'resume' : 'first');
} else if (role === 'worker') await worker();
else await fixture();

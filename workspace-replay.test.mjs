// A run interrupted after a workspace edit completed (its intent already cleared) must not apply the edit again
// when the resumed model replays it. Found by a crash sweep: "items: a" -> "items: a, b" became "items: a, b, b".
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgent } from './agent.mjs';

const call = (name, args) => ({ function: { name, arguments: args } });
const edit = ['workspace_edit', { path: 'config.txt', old_text: 'items: a', new_text: 'items: a, b' }];

async function folderWith(t, text) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-replay-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));
  await writeFile(join(folder, 'config.txt'), text);
  return folder;
}

// Runs a scripted plan and returns the last checkpoint, the tool results and the approvals it asked for.
async function run(folder, plan, resumeCheckpoint) {
  let checkpoint = null;
  const results = [], approvals = [];
  const turns = plan.map(step => ({ tool_calls: step.map(([name, args]) => call(name, args)) }));
  await runAgent({
    task: 'In config.txt, add b to the items list.', folder, writable: true, resumeCheckpoint,
    hooks: { onCheckpoint: info => { checkpoint = info; } },
    record: event => results.push([event.name, event.result]),
    approve: async request => { approvals.push(request.name); return true; },
    infer: async messages => turns[messages.filter(message => message.role === 'assistant').length] ?? { content: 'Added b to config.txt.' }
  });
  return { checkpoint, results, approvals };
}

test('a replayed edit that already landed before a restart is reported, not applied again', async t => {
  const folder = await folderWith(t, 'items: a\n');
  const first = await run(folder, [[['workspace_read', { path: 'config.txt', line: 1 }]], [edit]]);
  assert.equal(await readFile(join(folder, 'config.txt'), 'utf8'), 'items: a, b\n');
  const resumed = await run(folder, [[['workspace_read', { path: 'config.txt', line: 1 }]], [edit]], { evidence: first.checkpoint.evidence });
  assert.equal(await readFile(join(folder, 'config.txt'), 'utf8'), 'items: a, b\n', 'the edit is not applied twice');
  const replay = resumed.results.find(([name]) => name === 'workspace_edit')[1];
  assert.equal(replay.reconciled, true);
  assert.deepEqual(resumed.approvals, [], 'no approval is asked for work that is already done');
});

test('each receipt answers one replay, and a changed file is edited normally', async t => {
  const twice = await folderWith(t, 'items: a\n');
  const first = await run(twice, [[edit]]);
  // The same edit twice: the first replay matches the receipt, the second really applies.
  await run(twice, [[edit], [edit]], { evidence: first.checkpoint.evidence });
  assert.equal(await readFile(join(twice, 'config.txt'), 'utf8'), 'items: a, b, b\n');

  const changed = await folderWith(t, 'items: a\n');
  const before = await run(changed, [[edit]]);
  await writeFile(join(changed, 'config.txt'), 'items: a, c\n');
  const after = await run(changed, [[edit]], { evidence: before.checkpoint.evidence });
  assert.equal(await readFile(join(changed, 'config.txt'), 'utf8'), 'items: a, b, c\n');
  assert.notEqual(after.results.find(([name]) => name === 'workspace_edit')[1].reconciled, true);
});

test('workspace receipts stay out of the resume context and carry no file content', async t => {
  const folder = await folderWith(t, 'items: a\n');
  const first = await run(folder, [[edit]]);
  const receipts = first.checkpoint.evidence.workspaceReceipts;
  assert.equal(receipts.length, 1);
  assert.deepEqual(Object.keys(receipts[0]).sort(), ['key', 'path', 'sha256']);
  assert.ok(!JSON.stringify(receipts).includes('items'), 'receipts hold hashes, not the edit text');
  const { resumeContext } = await import('./agent-session.mjs');
  assert.ok(!resumeContext({ evidence: first.checkpoint.evidence }).includes('workspaceReceipts'));
});

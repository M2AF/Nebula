// An edit that cannot apply is reported to the model without asking the user to approve it first. Found by the
// paired workload benchmark: a model repeating a non-matching workspace_edit asked for approval on every attempt.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgent } from './agent.mjs';

const call = (name, args) => ({ function: { name, arguments: args } });

async function run(t, plan) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-precheck-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));
  await writeFile(join(folder, 'format.mjs'), 'export const label = n => "Result: " + n;\n');
  const approvals = [], results = [];
  const turns = plan.map(step => ({ tool_calls: step.map(([name, args]) => call(name, args)) }));
  await runAgent({
    task: 'Fix format.mjs.', folder, writable: true,
    record: event => { if (event.type === 'tool') results.push([event.name, event.result]); },
    approve: async request => { approvals.push(request.name); return true; },
    infer: async messages => turns[messages.filter(message => message.role === 'assistant').length] ?? { content: 'Done.' }
  });
  return { approvals, results, text: await readFile(join(folder, 'format.mjs'), 'utf8') };
}

test('an edit whose old_text is not in the file fails without an approval prompt', async t => {
  const wrong = ['workspace_edit', { path: 'format.mjs', old_text: '"Result:\\" + n', new_text: '"Result: " + n' }];
  const { approvals, results } = await run(t, [[wrong], [wrong]]);
  assert.deepEqual(approvals, [], 'nothing that cannot apply is put to the user');
  const edits = results.filter(([name]) => name === 'workspace_edit').map(([, result]) => result);
  assert.equal(edits.length, 2);
  for (const result of edits) {
    assert.equal(result.ok, false);
    assert.match(result.error, /old_text was not found/);
  }
  assert.doesNotMatch(edits[0].error, /failed repeatedly/);
  assert.match(edits[1].error, /This edit failed repeatedly\. Call workspace_read/, 'a repeated miss says how to recover');
});

test('an edit that applies still asks once, and a patch is checked hunk by hunk', async t => {
  const right = ['workspace_edit', { path: 'format.mjs', old_text: '"Result: " + n', new_text: '"Total: " + n' }];
  const applied = await run(t, [[right]]);
  assert.deepEqual(applied.approvals, ['workspace_edit']);
  assert.equal(applied.text, 'export const label = n => "Total: " + n;\n');

  const patch = ['workspace_patch', { path: 'format.mjs', edits: [{ old_text: 'label', new_text: 'name' }, { old_text: 'missing', new_text: 'x' }] }];
  const refused = await run(t, [[patch]]);
  assert.deepEqual(refused.approvals, []);
  assert.match(refused.results.find(([name]) => name === 'workspace_patch')[1].error, /Edit #2: old_text was not found/);
  assert.equal(refused.text, 'export const label = n => "Result: " + n;\n', 'a patch that cannot fully apply changes nothing');
});

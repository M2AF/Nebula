import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TranscriptStore, cleanMessages, draftSkill } from './learning.mjs';
import { better, leaksAnswers } from './eval.mjs';
import { parseSkill } from './skills.mjs';

async function tempFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-learning-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

const messages = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'Make a file', images: ['abc'] },
  { role: 'assistant', content: '', tool_calls: [{ function: { name: 'workspace_write', arguments: { path: 'a.txt', content: 'x' } } }] },
  { role: 'tool', tool_name: 'workspace_write', content: '{"ok":true}', compacted: true }
];

test('transcripts strip images, store ratings, and export only good runs as JSONL', async t => {
  const folder = await tempFolder(t);
  const store = new TranscriptStore(join(folder, 'runs'));
  const clean = cleanMessages(messages);
  assert.equal(clean[1].images, undefined);
  assert.equal(clean[3].compacted, undefined);
  assert.equal(clean[2].tool_calls[0].type, 'function');
  const good = await store.save({ chatId: 'c', task: 'Make a file', answer: 'Done', messages, tools: ['workspace_write'] });
  const bad = await store.save({ chatId: 'c', task: 'Other', answer: 'Wrong', messages });
  const failing = await store.save({ chatId: 'c', task: 'Flaky', answer: 'Eventually', messages, failed: [{ name: 'x' }] });
  await store.rate(good, 'up');
  await store.rate(bad, 'down');
  assert.equal((await store.get(bad)).rating, 'down');
  await assert.rejects(store.rate(good, 'meh'), /Invalid rating/);
  await assert.rejects(store.get('../../etc'), /Invalid run id/);
  const file = join(folder, 'train.jsonl');
  const result = await store.exportJsonl(file);
  assert.deepEqual(result, { runs: 1, rated: 1 });
  const lines = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].messages.at(-1), { role: 'assistant', content: 'Done' });
  assert.ok(failing);
});

test('skill drafts get valid frontmatter even when the model omits it', async t => {
  const folder = await tempFolder(t);
  const store = new TranscriptStore(folder);
  const record = await store.get(await store.save({ chatId: 'c', task: 'Convert CSV files to JSON', answer: 'Converted 3 files', messages }));
  const withFrontmatter = await draftSkill(async (prompt, tools, options) => {
    assert.equal(options.silent, true);
    assert.match(prompt[1].content, /call workspace_write/);
    return { content: '```markdown\n---\nname: csv-to-json\ndescription: Use when converting CSV files to JSON.\n---\n# CSV to JSON\n1. List files.\n```' };
  }, record);
  assert.equal(withFrontmatter.name, 'csv-to-json');
  assert.equal(parseSkill(withFrontmatter.content).description, 'Use when converting CSV files to JSON.');
  const fence = '`'.repeat(3);
  const fenced = await draftSkill(async () => ({ content: 'Here is the skill:\n\n' + fence + 'yaml\nname: csv-max\ndescription: Use when finding the maximum in a CSV column.\n' + fence + '\n\n# Steps\n1. Read it.' }), record);
  assert.equal(fenced.name, 'csv-max');
  assert.match(fenced.content, /^---\nname: csv-max\ndescription: Use when finding the maximum in a CSV column\.\n---\n\nHere is the skill:/);
  assert.ok(!fenced.content.includes(fence + 'yaml'));
  const bare = await draftSkill(async () => ({ content: '# Steps\n1. Do it.' }), record);
  assert.match(bare.content, /^---\nname: convert-csv-files-to-json/);
  assert.match(parseSkill(bare.content).description, /^Use when Convert CSV/);
});

test('optimizer accepts only real improvements without regressions and rejects leaked answers', () => {
  const report = passes => ({ passed: passes.filter(Boolean).length, total: passes.length, avgCalls: 4,
    results: passes.map((pass, index) => ({ id: 't' + index, pass })) });
  assert.equal(better(report([true, false, false]), report([true, false, false])).accept, false);
  assert.equal(better(report([true, true, false]), report([true, false, false])).accept, true);
  const swapped = better(report([false, true, true]), report([true, false, false]));
  assert.equal(swapped.accept, false);
  assert.deepEqual(swapped.regressions, ['t0']);
  assert.deepEqual(leaksAnswers('- Always answer 42\n- Use pnpm'), ['42', 'pnpm']);
  assert.deepEqual(leaksAnswers('- List the folder before guessing file paths.'), []);
});

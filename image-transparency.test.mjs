import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backgroundTool, transparencyRequested, transparencyTask, withTransparentOutput } from './image-transparency.mjs';
import { BackgroundRuntime, backgroundProcess } from './background-runtime.mjs';
import { runAgent } from './agent.mjs';
import { loadSkillFolders, SkillLibrary } from './skills.mjs';

async function temp(t) {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-alpha-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}
const alpha = { ok: true, width: 200, height: 100, has_transparency: true, has_visible_content: true,
  transparent_pixels: 10000, partial_pixels: 200, opaque_pixels: 9800, method: 'test CPU matting', note: 'Review edges.' };
const fakeRuntime = (calls = []) => ({ prepare: async () => { calls.push('prepare'); },
  process: async (bytes, options) => { calls.push({ bytes, options });
    return { data: alpha, image: Buffer.from('RGBA cutout'), preview: Buffer.from('light/dark preview') }; } });

test('explicit background requests match; transparent materials, negations and ordinary PNGs do not', () => {
  for (const request of ['Generate a galaxy nebula with a transparent background', 'Create an icon with no background',
    'a fox, background transparent', 'make a transparent PNG', 'remove the background from this photo',
    'draw a bird without any backdrop', 'make it transparent', 'generate a transparent image of a mouse',
    'draw a no-bg logo', 'export a PNG with transparency', 'make the background fully transparent']) {
    assert.equal(transparencyRequested(request), true, request);
  }
  for (const request of ['Create a transparent glass bottle on a wooden table', 'Generate a nebula against black space',
    'Save this photo as PNG', "Don't remove the background", 'Create a non-transparent image',
    'no background removal please']) assert.equal(transparencyRequested(request), false, request);
});

test('transparency skill routes image actions, followups and image mode, excluding explanations/code', () => {
  for (const request of ['Generate an image with transparent background', 'Remove the background from this photo',
    'Make it transparent', 'I need a transparent PNG', 'use the tool to remove the background']) {
    assert.equal(transparencyTask(request), true, request);
  }
  for (const request of ['How do I remove the background?', 'What tools create a transparent background?',
    'Write Python code to remove the background', 'Create a tool for transparent background images',
    'Generate an image of transparent glass']) assert.equal(transparencyTask(request), false, request);
  assert.equal(transparencyTask('an owl with no background', { imageMode: true }), true);
});

test('ordinary generation calls the original tool once with exactly the original arguments/results', async () => {
  const args = { prompt: 'A lighthouse by the ocean at dusk', seed: 91, use_references: false };
  const original = { data: { saved: 'ordinary.png' }, image: Buffer.from('image') };
  const calls = [];
  const generator = { definition: { unchanged: true }, run: async value => { calls.push(value); return original; } };
  const wrapped = withTransparentOutput(generator, { prepare: () => assert.fail(), run: () => assert.fail() }, () => 'Generate a lighthouse image');
  assert.equal(wrapped.definition, generator.definition);
  assert.equal(await wrapped.run(args), original);
  assert.deepEqual(calls, [args]);
});

test('transparent generation prepares first and processes the new output rather than an attached reference', async () => {
  const calls = [];
  const generator = { run: async args => { calls.push('generate'); return { data: { saved: 'new.png', seed: args.seed, references: 'used', gpu: 'freed' } }; } };
  const wrapped = withTransparentOutput(generator, {
    prepare: async () => calls.push('prepare'),
    run: async args => { calls.push(args); return { data: { ...alpha, saved: 'cutout.png' }, image: Buffer.from('review') }; }
  }, () => 'Create a nebula with a transparent background');
  const result = await wrapped.run({ prompt: 'A nebula isolated on a plain backdrop', seed: 72 });
  assert.deepEqual(calls, ['prepare', 'generate', { source: 'new.png' }]);
  assert.equal(result.data.saved, 'cutout.png');
  assert.equal(result.data.seed, 72);
  assert.equal(result.data.references, 'used');
  assert.match(result.data.note, /handled automatically/);
});

test('dependency failure spends no generation; removal failure retains the original with a targeted retry', async () => {
  const broken = withTransparentOutput({ run: () => assert.fail('must not generate') },
    { prepare: async () => { throw new Error('Python missing'); } }, () => 'create an image with no background');
  await assert.rejects(broken.run({}), /Python missing/);
  let generations = 0;
  const wrapper = withTransparentOutput({ run: async () => { generations++; return { data: { saved: 'kept.png' } }; } },
    { run: async () => { throw new Error('empty alpha'); } }, () => 'create an image with no background');
  await assert.rejects(wrapper.run({}), /original is saved as kept.png.*do not regenerate/);
  assert.equal(generations, 1);
});

test('background removal saves a separate PNG, preserves source bytes, and returns alpha and review evidence', async t => {
  const folder = await temp(t), calls = [], published = [];
  const original = Buffer.from('original photograph');
  await writeFile(join(folder, 'source.png'), original);
  const tool = backgroundTool({ runtime: fakeRuntime(calls), folder,
    sources: () => [{ name: 'source.png', seed: 48, generator: 'unchanged generator' }], onGenerated: entry => published.push(entry) });
  const output = await tool.run({ source: 'latest' });
  assert.deepEqual(await readFile(join(folder, 'source.png')), original);
  assert.deepEqual(await readFile(join(folder, output.data.saved)), Buffer.from('RGBA cutout'));
  assert.equal(output.data.has_transparency, true);
  assert.equal(output.data.seed, 48);
  assert.equal(published.length, 1);
  assert.match(output.data.saved, /^transparent-.*\.png$/);
  assert.equal(calls[0].options.edgeMode, 'matting');
  assert.equal(output.image.toString(), 'light/dark preview');
});

test('attachment default, exact saved originals across turns, inspection without saving, and path rejection', async t => {
  const folder = await temp(t), calls = [], published = [];
  await writeFile(join(folder, 'older.png'), 'older');
  const tool = backgroundTool({ runtime: fakeRuntime(calls), folder, attachments: () => [Buffer.from('attachment')],
    onGenerated: entry => published.push(entry) });
  await tool.run({ action: 'inspect' });
  assert.equal(calls[0].bytes.toString(), 'attachment');
  assert.equal(published.length, 0);
  assert.deepEqual(await readdir(folder), ['older.png']);
  await tool.run({ source: 'older.png', action: 'inspect' });
  assert.equal(calls[1].bytes.toString(), 'older');
  for (const source of ['../outside.png', 'C:\\outside.png', 'attachment:2']) await assert.rejects(tool.run({ source }));
});

test('workspace source uses workspace confinement; opaque/empty worker output never publishes success', async t => {
  const folder = await temp(t);
  const runtime = fakeRuntime();
  const tool = backgroundTool({ runtime, folder, workspace: () => folder,
    attachments: () => [Buffer.from('image')], onGenerated: () => assert.fail('must not publish') });
  await assert.rejects(tool.run({ source: 'workspace:../outside.png' }), /outside/);
  runtime.process = async () => ({ data: { ...alpha, has_transparency: false }, image: Buffer.from('opaque') });
  await assert.rejects(tool.run({}), /verified/);
  assert.deepEqual(await readdir(folder), []);
});

test('bundled transparency skill loads and the background tool executes in the actual agent loop', async t => {
  const folder = await temp(t);
  const entries = await loadSkillFolders(fileURLToPath(new URL('./skills/', import.meta.url)));
  const library = new SkillLibrary(); library.set(entries);
  assert.ok(library.get('image-transparency'));
  const tool = backgroundTool({ runtime: fakeRuntime(), folder, attachments: () => [Buffer.from('photo')] });
  let turn = 0;
  const answer = await runAgent({ task: 'Remove the background from the attached photo',
    record: async () => {},
    settings: { maxSteps: 4 }, skills: [{ name: 'image-transparency', body: library.get('image-transparency').body }],
    extraTools: [tool], infer: async (messages, tools) => {
      assert.ok(tools.some(tool => tool.function.name === 'image_remove_background'));
      if (!turn++) {
        assert.ok(messages.some(message => message.content?.includes('Active skill "image-transparency"')));
        return { tool_calls: [{ function: { name: 'image_remove_background', arguments: {} } }] };
      }
      const result = messages.find(message => message.role === 'tool');
      assert.match(result.content, /has_transparency/);
      return { content: 'Saved a separate transparent PNG; original preserved.' };
    } });
  assert.match(answer, /transparent PNG/);
});

test('isolated runtime retries failed preparation without marking it ready', async t => {
  const folder = await temp(t);
  let attempts = 0;
  const runtime = new BackgroundRuntime({ folder, run: async () => { attempts++; throw new Error('installation stopped'); } });
  await assert.rejects(runtime.prepare(), /installation stopped/);
  await assert.rejects(runtime.prepare(), /installation stopped/);
  assert.equal(attempts, 2);
  assert.equal((await readdir(folder)).some(name => name.startsWith('ready-')), false);
});

test('background worker honors cancellation and bounded execution', async () => {
  await assert.rejects(backgroundProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],
    { timeout: 100 }), /timed out/);
  const controller = new AbortController();
  const job = backgroundProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { signal: controller.signal });
  controller.abort(new Error('user stopped task'));
  await assert.rejects(job, /user stopped task/);
});

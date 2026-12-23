import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LayerRuntime, cutoutTool, layerSetFiles, layerTools, removalPrompt } from './image-layers.mjs';

const png = Buffer.from('89504e470d0a1a0a', 'hex');

function fakeComfy(calls) {
  return { status: async () => ({ ok: true }), hasModels: async () => true, free: async () => calls.push('free'),
    uploadImage: async (bytes, name) => { calls.push('upload'); return name; },
    generate: async workflow => { calls.push('generate:' + workflow[4].inputs.text); return { image: png, seconds: 1 }; } };
}

// A worker stand-in: writes the files each action would, returns its JSON.
function fakeRuntime(jobs, { hiddenBy = ['cat'] } = {}) {
  return { prepare: async () => {}, job: async job => {
    jobs.push(job);
    if (job.action === 'decompose') {
      for (const f of ['reference.png', 'hole.png', 'layer-01-sofa.png', 'layer-02-cat.png', 'mask-01.png', 'mask-02.png']) await writeFile(join(job.out_dir, f), png);
      return { ok: true, width: 1200, height: 800, generator_width: 1248, generator_height: 832, missing: [], models: ['d', 's'],
        layers: [{ label: 'sofa', file: 'layer-01-sofa.png', mask: 'mask-01.png', box: [1, 2, 3, 4], x: 200, y: 300, width: 700, height: 350, z: 1, hidden_by: hiddenBy },
                 { label: 'cat', file: 'layer-02-cat.png', mask: 'mask-02.png', box: [5, 6, 7, 8], x: 750, y: 560, width: 240, height: 200, z: 2, hidden_by: [] }] };
    }
    if (job.output) await writeFile(job.output, png);
    if (job.reference) await writeFile(job.reference, png);
    if (job.action === 'complete') return { ok: true, x: 200, y: 300, width: 700, height: 352, added_fraction: 0.03, alignment: {} };
    if (job.action === 'composite') return { ok: true, width: 1200, height: 800, generator_width: 1248, generator_height: 832 };
    if (job.action === 'edit-prep') return { ok: true, crop: [0, 0, 10, 10], generator_width: 1024, generator_height: 1024 };
    if (job.action === 'recolor') return { ok: true, pixels_exact_color: 99 };
    return { ok: true, alignment: { scale: 1 } };
  } };
}

async function setup(options) {
  const folder = await mkdtemp(join(tmpdir(), 'layers-test-'));
  const jobs = [], calls = [], published = [], opened = [];
  const tools = layerTools({ runtime: fakeRuntime(jobs, options), folder,
    comfy: { settings: () => ({ comfyUrl: 'http://127.0.0.1:8188', freeGpuForImages: true }), client: fakeComfy(calls), freeGpu: async () => calls.push('freeGpu') },
    attachments: () => [png], sources: () => [], workspace: () => '', onGenerated: entry => published.push(entry),
    photoshoot: { open: async (dir, manifest) => opened.push(layerSetFiles(dir, manifest)) } });
  return { folder, jobs, calls, published, opened, tools: Object.fromEntries(tools.map(t => [t.definition.function.name, t])) };
}

test('removal prompts name every object and ask to keep the rest', () => {
  assert.match(removalPrompt(['cat']), /remove the cat completely, including its shadows/);
  assert.match(removalPrompt(['sofa', 'cat', 'plant']), /remove the sofa, the cat and the plant completely, including their shadows/);
  assert.match(removalPrompt(['cat']), /Keep everything else in image 1 exactly the same/);
});

test('split: masks, one repaint for the background, one per hidden object, manifest, Photoshoot and a shown overview', async () => {
  const t = await setup();
  try {
    const result = await t.tools.image_layers_split.run({ objects: [{ name: 'sofa' }, { name: 'cat' }] });
    assert.match(result.data.set, /^layers-[a-f0-9]{8}$/);
    assert.deepEqual(t.jobs.map(j => j.action), ['decompose', 'plate', 'front', 'complete', 'sheet']);
    assert.equal(t.calls.filter(c => c.startsWith('generate:')).length, 2);
    assert.match(t.calls.find(c => c.startsWith('generate:')), /remove the sofa and the cat/);
    assert.deepEqual(t.calls.filter(c => c === 'freeGpu' || c === 'free'), ['freeGpu', 'free'], 'Gemma steps aside once; GPU freed once');
    const manifest = JSON.parse(await readFile(join(t.folder, result.data.set, 'manifest.json'), 'utf8'));
    assert.equal(manifest.layers[0].file, 'layer-01-sofa-complete.png');
    assert.deepEqual(manifest.layers[0].versions, ['layer-01-sofa.png', 'layer-01-sofa-complete.png']);
    assert.equal(manifest.background.mode, 'blend');
    assert.deepEqual(t.opened[0].layers.map(l => l.label), ['sofa', 'cat'], 'Photoshoot gets layers back to front');
    assert.equal(t.published.length, 1);
    assert.ok(result.image.length);
  } finally { await rm(t.folder, { recursive: true, force: true }); }
});

test('split without background or completion needs no ComfyUI', async () => {
  const t = await setup();
  try {
    await t.tools.image_layers_split.run({ objects: [{ name: 'sofa' }], background: 'none', complete_hidden: false, open_in_photoshoot: false });
    assert.equal(t.calls.length, 0);
    assert.equal(t.opened.length, 0);
  } finally { await rm(t.folder, { recursive: true, force: true }); }
});

test('edit: recolor and restyle save new versions; composite applies changes and harmonizes', async () => {
  const t = await setup({ hiddenBy: [] });
  try {
    const { data: { set } } = await t.tools.image_layers_split.run({ objects: [{ name: 'sofa' }, { name: 'cat' }], open_in_photoshoot: false });
    await assert.rejects(t.tools.image_layers_edit.run({ set, layer: 'sofa', mode: 'recolor', color: 'green' }), /#RRGGBB/);
    await assert.rejects(t.tools.image_layers_edit.run({ set, layer: 'dog', mode: 'recolor', color: '#046A38' }), /Layers: sofa, cat/);
    await assert.rejects(t.tools.image_layers_edit.run({ set: '../x', layer: 'sofa', mode: 'recolor', color: '#046A38' }), /layer set name/);
    const recolored = await t.tools.image_layers_edit.run({ set, layer: 'sofa', mode: 'recolor', color: '#046A38' });
    assert.equal(recolored.data.file, 'layer-01-sofa-v2.png');
    const restyled = await t.tools.image_layers_edit.run({ set, layer: 'Sofa', mode: 'restyle', prompt: 'gold piping' });
    assert.equal(restyled.data.file, 'layer-01-sofa-v3.png');
    assert.match(t.calls.at(-2), /change the sofa: gold piping/);
    const made = await t.tools.image_layers_composite.run({ set, changes: [{ layer: 'cat', x: 300 }, { layer: 'background', visible: false }], harmonize: 'warm light from the left' });
    assert.match(made.data.harmonized, /-harmonized\.png$/);
    const stack = t.jobs.find(j => j.action === 'composite').layers;
    assert.equal(stack.length, 2, 'hidden background left out');
    assert.equal(stack.find(l => l.file.endsWith('layer-02-cat.png')).x, 300);
    assert.ok(stack.some(l => l.file.endsWith('layer-01-sofa-v3.png')), 'latest version is used');
    const manifest = JSON.parse(await readFile(join(t.folder, set, 'manifest.json'), 'utf8'));
    assert.equal(manifest.layers[1].x, 300);
  } finally { await rm(t.folder, { recursive: true, force: true }); }
});

test('cutout: generates quietly with framing, then removes the background', async () => {
  const order = [];
  const tool = cutoutTool({
    generator: { run: async args => { order.push('generate:' + args.prompt); return { data: { saved: 'a.png' } }; } },
    remover: { prepare: async () => order.push('prepare'), run: async args => { order.push('remove:' + args.source); return { data: { note: 'ok.' } }; } },
    withoutPublishing: async work => { order.push('quiet'); return work(); } });
  const result = await tool.run({ prompt: 'a ceramic teapot.' });
  assert.equal(order[0], 'prepare');
  assert.equal(order[1], 'quiet');
  assert.match(order[2], /^generate:a ceramic teapot\. The whole object fully in frame/);
  assert.equal(order[3], 'remove:a.png');
  assert.match(result.data.note, /opaque render is kept as a\.png/);
});

test('runtime installs CPU torch from the PyTorch index, then pinned packages, once', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'layers-runtime-'));
  const commands = [];
  try {
    const runtime = new LayerRuntime({ folder, python: async () => 'base-python', run: async (command, args) => { commands.push([command, ...args].join(' ')); return '{"ok":true}'; } });
    await runtime.prepare();
    assert.match(commands[0], /^base-python -m venv/);
    assert.match(commands[1], /torch==2\.15\.0 torchvision==0\.29\.2 --index-url https:\/\/download\.pytorch\.org\/whl\/cpu/);
    assert.match(commands[2], /transformers==5\.27\.0/);
    const again = new LayerRuntime({ folder, python: async () => 'base-python', run: async (command, args) => { commands.push([command, ...args].join(' ')); return '{"ok":true}'; } });
    const count = commands.length;
    await again.prepare();
    assert.equal(commands.length, count + 1, 'only the venv check re-runs when ready');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('opening a set in Photoshoot gives up quickly when the editor does not answer, and places layers when it does', async () => {
  const { openLayerSet } = await import('./image-layers.mjs');
  const manifest = { set: 'layers-00000000', width: 10, height: 10, background: { file: 'background.png' },
    layers: [{ label: 'b', file: 'b.png', x: 3, y: 4, width: 5, height: 6, z: 2 }, { label: 'a', file: 'a.png', x: 1, y: 2, width: 3, height: 4, z: 1 }] };
  const readImage = async path => ({ name: path, type: 'image/png', bytes: new Uint8Array(1) });
  const timeouts = [];
  await assert.rejects(openLayerSet({ readImage, agent: async (op, args, timeout) => { timeouts.push(timeout); throw new Error('no reply'); } }, 'C:\set', manifest), /update it in Settings/);
  assert.deepEqual(timeouts, [20000]);
  const ops = [];
  await openLayerSet({ readImage, agent: async (op, args) => { ops.push([op, args.props?.name ?? args.action ?? (args.asLayer ? 'layer' : '')]); return {}; } }, 'C:\set', manifest);
  assert.deepEqual(ops.map(o => o.join(':')), ['state:', 'open:', 'editLayer:background', 'tab:rename', 'open:layer', 'editLayer:a', 'open:layer', 'editLayer:b']);
});

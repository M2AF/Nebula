import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ComfyClient } from './comfy.mjs';
import { assignViews, detailFaces, imageTo3dWorkflow, model3dTool, multiViewTo3dWorkflow, qualityPresets, resolvePicture, usableOriginal, viewLabel } from './model3d.mjs';
import { imageModels } from './program-installs.mjs';

const tempFolder = async t => { const dir = await mkdtemp(join(tmpdir(), 'model3d-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const linksResolve = workflow => Object.values(workflow).every(node => Object.values(node.inputs).every(value => !Array.isArray(value) || workflow[value[0]]));
const classes = workflow => Object.values(workflow).map(node => node.class_type);
const loaded = workflow => Object.values(workflow).flatMap(node => Object.entries(node.inputs))
  .filter(([key, value]) => typeof value === 'string' && value.endsWith('.safetensors')).map(([, value]) => value).sort();

test('single-picture workflows load exactly the files of the 3d-image download set', () => {
  const set = imageModels.find(model => model.id === '3d-image').files.map(file => file.name);
  const pixal = imageTo3dWorkflow({ image: 'gemma-harness/a.png', seed: 7, faces: detailFaces.low, textureSize: 2048 });
  const trellis = imageTo3dWorkflow({ image: 'gemma-harness/a.png', engine: 'trellis2' });
  assert.ok(linksResolve(pixal) && linksResolve(trellis));
  for (const name of new Set([...loaded(pixal), ...loaded(trellis)])) assert.ok(set.includes(name), name + ' is downloadable');
  assert.ok(classes(pixal).includes('Pixal3DConditioning') && classes(pixal).includes('MoGeInference') && !classes(pixal).includes('Trellis2Conditioning'));
  assert.ok(classes(trellis).includes('Trellis2Conditioning') && !classes(trellis).includes('LoadMoGeModel'));
  assert.equal(pixal[186].inputs.target_face_count, 50000);
  assert.equal(pixal[147].inputs.texture_size, 2048);
  assert.deepEqual([pixal[3].inputs.seed, pixal[18].inputs.seed, pixal[23].inputs.seed, pixal[12].inputs.seed], [21, 7, 7, 8]);
  assert.equal(classes(pixal).filter(type => type === 'SaveGLB').length, 1);
  assert.equal(pixal[120].inputs.image, 'gemma-harness/a.png');
});

test('multi-view workflow wires only the views given and needs a front view', () => {
  const set = imageModels.find(model => model.id === '3d-multiview').files.map(file => file.name);
  const workflow = multiViewTo3dWorkflow({ images: { front: 'f.png', back: 'b.png' } });
  assert.ok(linksResolve(workflow));
  for (const name of loaded(workflow)) assert.ok(set.includes(name), name + ' is downloadable');
  const conditioning = workflow[324].inputs;
  assert.ok(conditioning.front && conditioning.back && !conditioning.left && !conditioning.right);
  assert.throws(() => multiViewTo3dWorkflow({ images: { back: 'b.png' } }), /front view/);
  // Photos: the camera angle is measured from the front cut-out; renders use the fixed 20°.
  assert.deepEqual(conditioning.fov, ['242', 0]);
  assert.deepEqual(workflow[56].inputs.image, conditioning.front);
  const render = multiViewTo3dWorkflow({ images: { front: 'f.png' }, camera: 'render' });
  assert.equal(render[324].inputs.fov, 20);
  assert.ok(!classes(render).includes('LoadMoGeModel') && linksResolve(render));
});

test('max quality raises the shape grid, remesh and bakes; standard matches the template', () => {
  const standard = imageTo3dWorkflow({ image: 'a.png' });
  const max = multiViewTo3dWorkflow({ images: { front: 'f.png' }, quality: 'max' });
  const settings = workflow => [workflow[94].inputs.target_resolution, workflow[241].inputs.resolution, workflow[224].inputs.resolution, workflow[233].inputs.resolution];
  assert.deepEqual(settings(standard), [1536, 768, 2048, 1024]);
  assert.deepEqual(settings(max), [2048, 1024, 4096, 2048]);
  assert.deepEqual(settings(imageTo3dWorkflow({ image: 'a.png', quality: 'bogus' })), settings(standard));
  assert.equal(qualityPresets.max.upsample, 2048);
  assert.equal(standard[119].inputs.resolution, '32');
  assert.equal(max[119].inputs.resolution, '32');
});

test('original uploads are used only when ComfyUI can read them', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
  assert.ok(usableOriginal(png) && usableOriginal(webp) && usableOriginal(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])));
  assert.ok(!usableOriginal(Buffer.from('GIF89a......')) && !usableOriginal(Buffer.from('BM..........')) && !usableOriginal('x'));
});

test('pictures resolve to attachments or images generated in this chat only', async t => {
  const folder = await tempFolder(t);
  await writeFile(join(folder, 'made.png'), 'made');
  const sources = { attachments: () => [Buffer.from('one')], generated: () => [{ name: 'made.png' }], folder };
  assert.equal(String((await resolvePicture('image 1', sources)).bytes), 'one');
  assert.equal(String((await resolvePicture('made.png', sources)).bytes), 'made');
  await assert.rejects(resolvePicture('image 2', sources), /no attached image 2/);
  await assert.rejects(resolvePicture('..\\secret.png', sources), /neither an attached image/);
  await assert.rejects(resolvePicture('C:/Windows/win.ini', sources), /neither an attached image/);
});

function fakeComfy({ installed = true } = {}) {
  const client = new ComfyClient('http://127.0.0.1:8188');
  const calls = { uploads: [], workflows: [], freed: 0 };
  const all = imageModels.filter(model => model.id.startsWith('3d')).flatMap(model => model.files);
  client.status = async () => ({ ok: true });
  client.models = async folder => installed ? all.filter(file => file.folder === folder).map(file => file.name) : [];
  client.uploadImage = async (bytes, name) => { calls.uploads.push(name); return 'gemma-harness/' + name; };
  client.generate = async (workflow, options) => { calls.workflows.push({ workflow, options }); return { model: Buffer.from('glTF'), modelName: 'x.glb', image: Buffer.from('png'), seconds: 1.5 }; };
  client.free = async () => { calls.freed++; };
  return { client, calls };
}

test('the tool saves the .glb beside its thumbnail and copies it to the Blender project', async t => {
  const folder = await tempFolder(t);
  const project = await tempFolder(t);
  const { client, calls } = fakeComfy();
  const shown = [];
  let finished = 0;
  const tool = model3dTool({ client, folder, settings: () => ({ freeGpuForImages: true }), freeGpu: async () => true, onFinished: async () => { finished++; },
    attachments: () => [Buffer.from('jpg')], onGenerated: entry => shown.push(entry), blenderProject: () => project });
  const result = await tool.run({ image: 'image 1', detail: 'medium', seed: 3 });
  assert.equal(calls.workflows[0].options.output, '3d');
  assert.equal(calls.workflows[0].workflow[186].inputs.target_face_count, detailFaces.medium);
  assert.equal(calls.freed, 1);
  assert.equal(finished, 1);
  assert.equal(shown[0].model, result.data.saved);
  assert.match(result.data.saved, /-3d-3\.glb$/);
  assert.equal(String(await readFile(join(folder, result.data.saved))), 'glTF');
  assert.equal(String(await readFile(join(project, 'nebula-3d', result.data.saved))), 'glTF');
  assert.match(result.data.blender, /blender_import with path "nebula-3d\//);
  assert.equal(String(result.image), 'png');
});

test('side views switch to the multi-view models; missing models stop before uploading', async t => {
  const folder = await tempFolder(t);
  const { client, calls } = fakeComfy();
  const tool = model3dTool({ client, folder, settings: () => ({}), attachments: () => [Buffer.from('a'), Buffer.from('b')] });
  const result = await tool.run({ image: 'image 1', back: 'image 2', quality: 'max' });
  assert.equal(result.data.engine, 'pixal3d multi-view');
  assert.equal(result.data.quality, 'max');
  assert.equal(result.data.camera, 'photo');
  assert.equal(calls.workflows[0].workflow[94].inputs.target_resolution, 2048);
  assert.equal(calls.workflows[0].workflow[319].inputs.unet_name, 'pixal3d_multiview_int8_convrot.safetensors');
  assert.match(result.data.blender, /not connected/);

  const empty = fakeComfy({ installed: false });
  const blocked = model3dTool({ client: empty.client, folder, settings: () => ({}), attachments: () => [Buffer.from('a')] });
  await assert.rejects(blocked.run({ image: 'image 1' }), /Programs & models.*Pixal3D \+ TRELLIS\.2 \(3D\)/s);
  assert.equal(empty.calls.uploads.length, 0);
});

test('generate with output 3d downloads the saved model and its preview', async () => {
  const requests = [];
  const fetch = async (url, init = {}) => {
    requests.push(url);
    if (url.endsWith('/prompt')) return Response.json({ prompt_id: 'p1', number: 0 });
    if (url.includes('/history/')) return Response.json({ p1: { status: { completed: true }, outputs: {
      302: { images: [{ filename: 'cut.png', subfolder: '', type: 'temp' }] },
      400: { '3d': [{ filename: 'gemma-harness_00001_.glb', subfolder: '3d', type: 'output' }] } } } });
    if (url.includes('/view?')) return new Response(url.includes('.glb') ? 'glTF' : 'png');
    throw new Error('unexpected ' + url);
  };
  const client = new ComfyClient('http://127.0.0.1:8188', { fetch, WebSocket: null });
  const result = await client.generate({}, { output: '3d' });
  assert.equal(String(result.model), 'glTF');
  assert.equal(String(result.image), 'png');
  assert.equal(result.modelName, 'gemma-harness_00001_.glb');
  assert.ok(requests.some(url => url.includes('subfolder=3d')));
});

test('views can be named by file name, upload path or label, and labelled files fill empty views', async () => {
  assert.equal(viewLabel('front.png'), 'front');
  assert.equal(viewLabel('Seal_Back-view.webp'), 'back');
  assert.equal(viewLabel('rear.jpg'), 'back');
  assert.equal(viewLabel('left-right.png'), '');
  assert.equal(viewLabel('frontier.png'), '');
  const names = ['front.png', 'back.png', 'left.png', 'right.png'];
  const files = names.map(name => Buffer.from(name));
  const sources = { attachments: () => files, attachmentNames: () => names, generated: () => [], folder: '.' };
  assert.equal(String((await resolvePicture('back', sources)).bytes), 'back.png');
  assert.equal(String((await resolvePicture('left view', sources)).bytes), 'left.png');
  assert.equal(String((await resolvePicture('.nebula-uploads/fa9cb6f2/right.png', sources)).bytes), 'right.png');
  assert.equal(String((await resolvePicture('front', sources)).bytes), 'front.png');
  assert.equal((await resolvePicture('image 2', sources)).source, 'image 2 (back.png)');
  // Nothing given: every view comes from the labels. A view given explicitly keeps its picture and is not reused.
  assert.deepEqual(assignViews({}, names), { chosen: { front: 'image 1', left: 'image 3', back: 'image 2', right: 'image 4' }, labelled: ['front', 'left', 'back', 'right'] });
  assert.deepEqual(assignViews({ image: 'back.png' }, names).chosen, { front: 'back.png', left: 'image 3', back: undefined, right: 'image 4' });
  assert.deepEqual(assignViews({}, ['photo.png']).chosen.front, 'image 1');
  assert.equal(assignViews({}, ['a.png', 'b.png']).chosen.front, undefined);
});

test('a multi-view run with labelled uploads needs no view arguments', async t => {
  const folder = await tempFolder(t);
  const { client, calls } = fakeComfy();
  const names = ['back.png', 'front.png', 'right.png', 'left.png'];
  const tool = model3dTool({ client, folder, settings: () => ({}), attachments: () => names.map(name => Buffer.from(name)), attachmentNames: () => names });
  const result = await tool.run({});
  assert.equal(result.data.engine, 'pixal3d multi-view');
  assert.deepEqual(result.data.views, { front: 'image 2 (front.png)', left: 'image 4 (left.png)', back: 'image 1 (back.png)', right: 'image 3 (right.png)' });
  assert.match(result.data.labelled, /front, left, back, right/);
  assert.deepEqual(calls.uploads.map(name => name.split('-')[1]), ['front', 'left', 'back', 'right']);
});

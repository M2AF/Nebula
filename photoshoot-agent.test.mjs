import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import * as M from './native/margin-photoshoot/js/model.js';
import {createAgent, layerPatch} from './native/margin-photoshoot/js/agent.js';
import {photoshootAgentTools} from './photoshoot-agent-tools.mjs';
import {PhotoshootHost} from './photoshoot-host.mjs';

// A minimal stand-in for the editor: real model and history, no canvas.
function fakeEditor() {
  const tabs = []; let active = -1; const log = [];
  const tab = () => tabs[active] || null, doc = () => tab()?.history.present || null;
  const ed = {
    tabs, tab, doc, active: () => active, log, brush: {size: 30, opacity: 1, color: '#5e18ea'},
    switchTab: i => { active = i; }, closeTab: i => { tabs.splice(i, 1); active = tabs.length - 1; },
    commit: next => { if (next && next !== doc()) tab().history.push(next); }, select: id => tab().history.replace({...doc(), selected: id}),
    undo: () => tab().history.undo(), redo: () => tab().history.redo(), patchLayer: (d, id, patch) => M.updateLayer(d, id, patch),
    fitView() {}, setZoom() {}, setTool: t => log.push(['tool', t]), cancelCrop() {}, showPanel: (p, s) => log.push(['panel', p, s]),
    resizeTo: (w, h) => ed.commit(M.resizeCanvas(doc(), w, h, 'center')),
    createBlank: (width, height, background, name) => { tabs.push({history: new M.History(M.createDocument({name: name || 'Untitled design', width, height, background}))}); active = tabs.length - 1; },
    openFile: async (file, {asLayer}) => { log.push(['open', file.name, asLayer]); const d = M.documentFromImage({name: file.name, asset: 'a1', width: 400, height: 300}); tabs.push({history: new M.History(d)}); active = tabs.length - 1; },
    removeBackground: async id => ed.commit(M.updateLayer(doc(), id, {asset: 'cut'})),
    stroke: args => log.push(['stroke', args]), renderBytes: async (_t, o) => { log.push(['render', o]); return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]); },
    pickAt: (_t, x, y) => ({x, y, color: '#123456', alpha: 1}), textDefaults: () => ({color: '#ffffff', shadow: true}), measure: l => ({width: l.text.length * l.size * 0.5, height: l.size * 1.2}),
    colorMapFor: () => [{source: '#ff0000', target: '#ff0000', population: 0.7}, {source: '#0000ff', target: '#0000ff', population: 0.3}],
    flush() {}, settle() {}, refresh() {}, brushChanged() {}, ui: () => ({tool: 'move'}),
  };
  return ed;
}

test('layer patches accept every editor setting and refuse wrong ones', () => {
  const photo = M.imageLayer({asset: 'a', width: 10, height: 10}), text = M.textLayer({text: 'Hi'});
  assert.deepEqual(layerPatch(photo, {adjust: {contrast: 20}}), {adjust: {contrast: 20}, filter: null});
  assert.equal(layerPatch(photo, {filter: 'mono'}).adjust.grayscale, 100);
  assert.equal(layerPatch(text, {font: 'georgia'}).font, 'Georgia, serif');
  assert.throws(() => layerPatch(photo, {text: 'x'}), /cannot be set on a image layer/);
  assert.throws(() => layerPatch(photo, {adjust: {contrast: 500}}), /contrast must be a number from -100 to 100/);
  assert.throws(() => layerPatch(text, {color: 'red'}), /colour like/);
  assert.throws(() => layerPatch({...photo, locked: true}, {x: 5}), /is locked/);
  assert.deepEqual(layerPatch({...photo, locked: true}, {locked: false, x: 5}), {locked: false, x: 5});
});

test('agent commands edit the design through the editor, one undo step each', async () => {
  const ed = fakeEditor(), run = createAgent(ed);
  await assert.rejects(run('editLayer', {props: {x: 1}}), /No photo or design is open/);
  let s = await run('newDesign', {preset: 'ig-post', background: 'transparent'});
  assert.deepEqual([s.width, s.height, s.background], [1080, 1080, null]);
  s = await run('addText', {text: 'Sale', preset: 'heading', props: {color: '#ff0000', shadow: false}});
  const textId = s.added; assert.equal(s.layers[0].color, '#ff0000'); assert.equal(s.layers[0].size, 108);
  s = await run('addShape', {shape: 'ellipse', props: {fill: '#00ff00'}});
  assert.equal(s.layers[0].type, 'shape'); assert.equal(s.layerCount, 2);
  s = await run('layerAction', {layer: textId, action: 'front'}); assert.equal(s.layers[0].id, textId);
  s = await run('layerAction', {layer: textId, action: 'align', value: 'top'}); assert.equal(s.layers[0].y, 0);
  s = await run('editLayer', {layer: textId, props: {rotation: 15, opacity: 0.5}}); assert.equal(s.layers[0].rotation, 15);
  s = await run('canvas', {action: 'resize', width: 1280, height: 720}); assert.deepEqual([s.width, s.height], [1280, 720]);
  s = await run('canvas', {action: 'crop', ratio: '1:1'}); assert.deepEqual([s.width, s.height], [720, 720]);
  s = await run('canvas', {action: 'background', background: '#112233'}); assert.equal(s.background, '#112233');
  s = await run('history', {action: 'undo', steps: 2}); assert.equal(s.width, 1280); assert.equal(s.canRedo, true);
  s = await run('history', {action: 'redo'}); assert.equal(s.width, 720);
  s = await run('recolor', {scope: 'design', changes: [{from: '#ff0000', to: '#445566'}]}); assert.equal(s.layers.find(l => l.id === textId).color, '#445566');
  await assert.rejects(run('recolor', {scope: 'design', changes: [{from: '#abcdef', to: '#000000'}]}), /None of those colours/);
  s = await run('layerAction', {layer: textId, action: 'delete'}); assert.equal(s.layerCount, 1);
  await assert.rejects(run('layerAction', {action: 'spin'}), /Unknown action/);
  await assert.rejects(run('canvas', {action: 'resize', width: 99999, height: 10}), /32767/);
});

test('photo commands: open as a design, filters, background removal, paint and render', async () => {
  const ed = fakeEditor(), run = createAgent(ed);
  let s = await run('open', {files: [{name: 'beach.png', type: 'image/png', bytes: new Uint8Array([1])}]});
  const photo = s.layers[0].id; assert.equal(s.name, 'beach');
  s = await run('editLayer', {props: {filter: 'vintage'}}); assert.equal(s.layers[0].filter, 'vintage');
  s = await run('layerAction', {action: 'auto-enhance'}); assert.equal(s.layers[0].filter, null);
  s = await run('removeBackground', {layer: photo}); assert.equal(ed.tab().history.present.layers[0].asset, 'cut');
  await run('paint', {strokes: [[[1, 2], [3, 4]]], size: 12, color: '#ffffff'});
  assert.deepEqual(ed.log.find(e => e[0] === 'stroke')[1], {strokes: [[[1, 2], [3, 4]]], size: 12, color: '#ffffff', opacity: undefined, erase: false});
  await assert.rejects(run('paint', {strokes: [[[1, 'x']]]}), /numbers/);
  await assert.rejects(run('paint', {strokes: [[[1, 2]]], erase: true}), /layer to erase/);
  const r = await run('render', {format: 'image/tiff'}); assert.equal(r.name, 'beach.tiff'); assert.equal(r.bytes[0], 137);
  assert.equal((await run('pickColor', {x: 5, y: 6})).color, '#123456');
  s = await run('recolor', {layer: photo, changes: [{from: '#ee1111', to: '#00ff00'}]});
  assert.deepEqual(s.layers[0].colorChanges, [{from: '#ff0000', to: '#00ff00'}]);
  assert.equal((await run('colors', {layer: photo})).photoColors.colors.length, 2);
  s = await run('recolor', {layer: photo, reset: true}); assert.deepEqual(s.layers[0].colorChanges, []);
  assert.equal((await run('exported', {})).unsaved, false);
});

test('photo_* tools: open only from allowed folders, export as new files, ask before discarding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photo-tools-')), files = join(root, 'Files'), chat = join(root, 'chat');
  for (const dir of [files, chat]) await (await import('node:fs/promises')).mkdir(dir);
  await writeFile(join(chat, 'cat.png'), Buffer.from([1, 2])); await writeFile(join(root, 'outside.png'), Buffer.from([1]));
  const calls = [], approvals = [];
  const editor = async (op, args) => {
    calls.push([op, args]);
    if (op === 'render') return {bytes: new Uint8Array([9, 9]), name: 'Cat.png', width: 10, height: 10, tab: 'd1'};
    if (op === 'tab' && args.action === 'info') return {tab: 'd1', name: 'Cat', dirty: true};
    return {ok: op};
  };
  const host = new PhotoshootHost({folder: () => files, dialogs: {}});
  const tools = Object.fromEntries(photoshootAgentTools({editor, host, folder: chat, filesRoot: files, approve: async request => { approvals.push(request.title); return true; }}).map(t => [t.definition.function.name, t]));
  assert.ok(Object.keys(tools).length >= 17);
  assert.equal(tools.photo_new.definition.function.parameters.properties.width.maximum, M.MAX_SIDE);
  assert.equal(tools.photo_new.definition.function.parameters.properties.height.maximum, M.MAX_SIDE);
  assert.deepEqual((await tools.photo_files.run({})).data.files.map(f => f.file), ['cat.png']);
  await tools.photo_open.run({path: 'cat.png', as_layer: true});
  assert.equal(calls.at(-1)[0], 'open'); assert.equal(calls.at(-1)[1].files[0].name, 'cat.png'); assert.equal(calls.at(-1)[1].asLayer, true);
  await assert.rejects(tools.photo_open.run({path: join(root, 'outside.png')}), /outside this chat/);
  const one = await tools.photo_export.run({format: 'png'}), two = await tools.photo_export.run({format: 'png'});
  assert.deepEqual([one.data.saved, two.data.saved], ['Cat.png', 'Cat (2).png']);
  assert.deepEqual((await readdir(files)).sort(), ['Cat (2).png', 'Cat.png']);
  await assert.rejects(tools.photo_tab.run({action: 'close'}), /unsaved edits/);
  await tools.photo_tab.run({action: 'close', discard: true}); assert.equal(approvals.length, 1);
  const plan = photoshootAgentTools({editor, host, folder: chat, filesRoot: files, approve: async () => true, planOnly: true}).map(t => t.definition.function.name).sort();
  assert.deepEqual(plan, ['photo_colors', 'photo_files', 'photo_pick_color', 'photo_state', 'photo_view']);
  const view = await tools.photo_view.run({}); assert.ok(Buffer.isBuffer(view.image));
});

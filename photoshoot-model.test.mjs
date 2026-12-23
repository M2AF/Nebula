import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from './native/margin-photoshoot/js/model.js';

const photo = () => M.documentFromImage({name: 'Beach.jpg', asset: 'a1', width: 4000, height: 3000});

test('a photo opens as a canvas of its own size with one selected layer', () => {
  const d = photo();
  assert.equal(d.name, 'Beach'); assert.equal(d.width, 4000); assert.equal(d.height, 3000); assert.equal(d.background, null);
  assert.equal(d.layers.length, 1); assert.equal(d.selected, d.layers[0].id);
  assert.deepEqual(M.usedAssets(d), new Set(['a1']));
});

test('canvas sizes are bounded', () => {
  assert.throws(() => M.createDocument({width: 0, height: 10}));
  assert.throws(() => M.createDocument({width: 32768, height: 10}));
  assert.throws(() => M.createDocument({width: 20000, height: 20000}), /268 megapixels/);
  assert.ok(M.validCanvasSize(1080, 1920));
  for (const [w, h] of [[8192, 8192], [12000, 12000], [16384, 16384], [30000, 1000]]) assert.ok(M.validCanvasSize(w, h));
});

test('updates are immutable and normalised', () => {
  const d = photo(), id = d.layers[0].id;
  const next = M.updateLayer(d, id, {opacity: 3, rotation: 270, blend: 'bogus', adjust: {brightness: 500}, crop: {left: 0.7, right: 0.7}});
  assert.notEqual(next, d); assert.equal(d.layers[0].opacity, 1);
  const l = next.layers[0];
  assert.equal(l.opacity, 1); assert.equal(l.rotation, -90); assert.equal(l.blend, 'normal'); assert.equal(l.adjust.brightness, 100);
  assert.ok(l.crop.left + l.crop.right <= 0.95 + 1e-9);
});

test('history: one step per commit, replace for live previews, selection is not a change', () => {
  const d = photo(), h = new M.History(d), id = d.layers[0].id;
  assert.equal(h.dirty, false);
  h.replace({...d, selected: null}); assert.equal(h.dirty, false, 'selection only');
  const moved = M.updateLayer(h.present, id, {x: 10}); h.push(moved); assert.equal(h.dirty, true); assert.ok(h.canUndo);
  assert.equal(h.undo().layers[0].x, 0); assert.equal(h.redo().layers[0].x, 10);
  h.markSaved(); assert.equal(h.dirty, false);
  const limited = new M.History(d, 3); for (let i = 1; i <= 5; i++) limited.push(M.updateLayer(limited.present, id, {x: i}));
  assert.equal(limited.past.length, 3);
});

test('history knows which assets are still reachable', () => {
  const d = photo(), h = new M.History(d), id = d.layers[0].id;
  h.push(M.updateLayer(d, id, {asset: 'a2'}));
  assert.deepEqual(h.assets(), new Set(['a1', 'a2']));
});

test('layer order, duplicate, remove and alignment', () => {
  let d = M.createDocument({width: 1000, height: 800});
  const a = M.shapeLayer({x: 0, y: 0, width: 100, height: 100}), b = M.textLayer({text: 'Hi'});
  d = M.addLayer(M.addLayer(d, a), b); assert.deepEqual(d.layers.map(l => l.id), [a.id, b.id]); assert.equal(d.selected, b.id);
  d = M.moveLayer(d, b.id, -1); assert.deepEqual(d.layers.map(l => l.id), [b.id, a.id]);
  d = M.duplicateLayer(d, a.id); assert.equal(d.layers.length, 3); assert.equal(d.layers[2].name, 'Rectangle copy');
  d = M.alignLayer(d, a.id, 'center'); const c = M.findLayer(d, a.id); assert.equal(c.x, 450); assert.equal(c.y, 350);
  d = M.removeLayer(d, a.id); assert.equal(M.findLayer(d, a.id), null); assert.ok(d.selected);
});

test('fit and fill keep proportions and centre', () => {
  let d = M.createDocument({width: 1000, height: 1000}); const img = M.imageLayer({asset: 'x', width: 400, height: 200}); d = M.addLayer(d, img);
  const fit = M.findLayer(M.fitLayer(d, img.id, 'fit'), img.id); assert.equal(fit.width, 1000); assert.equal(fit.height, 500); assert.equal(fit.y, 250);
  const fill = M.findLayer(M.fitLayer(d, img.id, 'fill'), img.id); assert.equal(fill.height, 1000); assert.equal(fill.width, 2000); assert.equal(fill.x, -500);
});

test('rotating a single photo turns the canvas too, twice returns upside down', () => {
  let d = photo(); const id = d.layers[0].id;
  d = M.rotateQuarter(d, id, 1); assert.equal(d.width, 3000); assert.equal(d.height, 4000); assert.ok(M.coversCanvas(d, d.layers[0]));
  d = M.rotateQuarter(d, id, 1); assert.equal(d.width, 4000); assert.equal(d.layers[0].rotation, -180); assert.ok(M.coversCanvas(d, d.layers[0]));
  const multi = M.addLayer(photo(), M.textLayer({}));
  const rotated = M.rotateQuarter(multi, multi.layers[0].id, -1); assert.equal(rotated.width, 4000); assert.equal(rotated.layers[0].rotation, -90);
});

test('canvas crop shifts layers and stays inside the canvas', () => {
  const d = M.cropCanvas(photo(), {x: 100, y: 50, width: 99999, height: 1000});
  assert.equal(d.width, 3900); assert.equal(d.height, 1000); assert.equal(d.layers[0].x, -100); assert.equal(d.layers[0].y, -50);
  const square = M.cropRectForRatio(photo(), 1); assert.deepEqual(square, {x: 500, y: 0, width: 3000, height: 3000});
  const c = M.constrainCropRect(photo(), {x: 3900, y: 2900, width: -1000, height: 500}, 1); assert.ok(c.x >= 0 && c.y + c.height <= 3000 && Math.abs(c.width - c.height) < 1e-9);
});

test('resize canvas: centre or scale', () => {
  const centred = M.resizeCanvas(photo(), 1080, 1080); assert.equal(centred.layers[0].x, (1080 - 4000) / 2);
  const scaled = M.resizeCanvas(photo(), 2000, 1500, 'scale'); assert.equal(scaled.layers[0].width, 2000);
  assert.throws(() => M.resizeCanvas(photo(), 0, 10));
});

test('geometry: hit testing, local points and source mapping through flips and crop', () => {
  const layer = {...M.imageLayer({asset: 'x', width: 200, height: 100}), x: 100, y: 100};
  assert.ok(M.hitLayer(layer, {x: 150, y: 150})); assert.ok(!M.hitLayer(layer, {x: 50, y: 50}));
  const rotated = {...layer, rotation: 90}; assert.ok(M.hitLayer(rotated, {x: 200, y: 60}), 'rotated box covers above its unrotated top');
  const flipped = {...layer, flipX: true, crop: {left: 0.5, top: 0, right: 0, bottom: 0}};
  const s = M.docToSource(flipped, {x: 100, y: 100}); assert.equal(s.x, 200); assert.equal(s.y, 0); assert.equal(s.scale, 0.5);
});

test('resize handles keep aspect on corners and the opposite edge fixed', () => {
  const start = {x: 0, y: 0, width: 200, height: 100, rotation: 0};
  const corner = M.resizeFromHandle(start, 'se', 100, 0); assert.equal(corner.width, 300); assert.equal(corner.height, 150); assert.equal(corner.x, 0);
  const west = M.resizeFromHandle(start, 'w', 50, 0); assert.equal(west.width, 150); assert.equal(west.x, 50); assert.equal(west.height, 100);
  const tiny = M.resizeFromHandle(start, 'e', -500, 0); assert.equal(tiny.width, M.MIN_LAYER_SIZE);
  assert.equal(M.rotationTo({x: 0, y: 0, width: 100, height: 100}, {x: 100, y: 50}, true), 90);
});

test('image edge crop slices non-destructively, supports uncrop, flips, and image-only crop', () => {
  const d = photo(), img = d.layers[0]; // 4000x3000 at (0,0)
  // Drag west edge inward by 1000px -> left crop 0.25, width 3000, x 1000 (right edge stays 4000)
  const wCrop = M.cropFromHandle(img, 'w', 1000, 0);
  assert.equal(wCrop.x, 1000); assert.equal(wCrop.width, 3000); assert.equal(wCrop.height, 3000);
  assert.ok(Math.abs(wCrop.crop.left - 0.25) < 1e-9); assert.equal(wCrop.crop.right, 0);
  // Drag west edge back outward by 600px -> uncrops back to left 0.10, x 400, width 3600
  const croppedImg = {...img, ...wCrop};
  const uncrop = M.cropFromHandle(croppedImg, 'w', -600, 0);
  assert.equal(uncrop.x, 400); assert.equal(uncrop.width, 3600);
  assert.ok(Math.abs(uncrop.crop.left - 0.10) < 1e-9);
  // Dragging beyond 0 clamps cleanly at original edge
  const fullBack = M.cropFromHandle(croppedImg, 'w', -2000, 0);
  assert.equal(fullBack.x, 0); assert.equal(fullBack.width, 4000); assert.equal(fullBack.crop.left, 0);
  // uncroppedBox recovers original 4000x3000 at (0,0)
  const full = M.uncroppedBox(croppedImg);
  assert.ok(Math.abs(full.x) < 1e-9 && Math.abs(full.width - 4000) < 1e-9);
  // Flipped image maps west handle to crop.right
  const flipped = {...img, flipX: true};
  const fCrop = M.cropFromHandle(flipped, 'w', 1000, 0);
  assert.ok(Math.abs(fCrop.crop.right - 0.25) < 1e-9); assert.equal(fCrop.crop.left, 0);
  // cropImageLayer crops only the image layer, leaving canvas size unchanged
  const imgCroppedDoc = M.cropImageLayer(d, img.id, {x: 500, y: 250, width: 2000, height: 1500});
  assert.equal(imgCroppedDoc.width, 4000); assert.equal(imgCroppedDoc.height, 3000);
  const cl = imgCroppedDoc.layers[0];
  assert.ok(Math.abs(cl.x - 500) < 1e-9 && Math.abs(cl.y - 250) < 1e-9 && Math.abs(cl.width - 2000) < 1e-9 && Math.abs(cl.height - 1500) < 1e-9);
  assert.ok(Math.abs(cl.crop.left - 0.125) < 1e-9 && Math.abs(cl.crop.right - 0.375) < 1e-9);
  // resetImageCrop restores full bounds without changing canvas
  const resetDoc = M.resetImageCrop(imgCroppedDoc, img.id);
  assert.equal(resetDoc.layers[0].x, 0); assert.equal(resetDoc.layers[0].width, 4000);
  assert.deepEqual(resetDoc.layers[0].crop, M.DEFAULT_CROP);
});

test('adjustments become canvas filters; filters are complete presets', () => {
  assert.equal(M.filterString(M.DEFAULT_ADJUST), 'none');
  assert.equal(M.filterString({brightness: 20, blur: 2}, 2), 'brightness(1.2) blur(4.00px)');
  assert.equal(M.warmthTint({warmth: 0}), null); assert.equal(M.warmthTint({warmth: -50}).color, '#2e8bff');
  for (const f of M.FILTERS) assert.deepEqual(Object.keys(M.filterAdjust(f.id)).sort(), Object.keys(M.DEFAULT_ADJUST).sort());
  assert.ok(M.adjustIsDefault(M.filterAdjust('original')));
});

test('export names are safe file names', () => {
  assert.equal(M.exportName('My: photo?', 'image/jpeg'), 'My- photo-.jpg');
  assert.equal(M.exportName('', 'image/webp'), 'photo.webp');
  assert.equal(M.exportName('a/b\\c', 'image/png'), 'a-b-c.png');
});

test('alpha color parsing, formatting, and designColors support #rrggbbaa', () => {
  assert.deepEqual(M.parseColor('#5e18ea'), {hex: '#5e18ea', alpha: 1});
  assert.deepEqual(M.parseColor('#5e18ea00'), {hex: '#5e18ea', alpha: 0});
  assert.ok(Math.abs(M.parseColor('#5e18ea80').alpha - 128 / 255) < 1e-6);
  assert.deepEqual(M.parseColor('none', '#ffffff'), {hex: '#ffffff', alpha: 0});
  assert.equal(M.formatHexAlpha('#5e18ea', 1), '#5e18ea');
  assert.equal(M.formatHexAlpha('#5e18ea', 0), '#5e18ea00');
  assert.equal(M.formatHexAlpha('#5e18ea', 0.5), '#5e18ea80');
  const d = M.addLayer(M.createDocument({width: 200, height: 200, background: '#ffffff80'}), M.shapeLayer({fill: '#5e18ea00', stroke: '#ffffff', strokeWidth: 4}));
  const colors = M.designColors(d).map(c => c.color);
  assert.ok(colors.includes('#5e18ea00') && colors.includes('#ffffff80'));
});

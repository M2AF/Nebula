import {validGradient} from './paint/gradient.js';
// Margin Photoshoot document model: plain JSON documents, immutable bitmap assets referenced by id, and
// snapshot undo history. Nothing here touches the DOM, so the same rules run in the editor and in node tests.
// Transform/crop helpers are ported from AfterGlow's editor geometry.
import {normalizeColorMap} from './recolor.js';

export const MIN_LAYER_SIZE = 4;
export const MAX_SIDE = 32767;
export const MAX_PIXELS = 268435456;
export const CANVAS_SIZE_MESSAGE = `Choose 1–${MAX_SIDE} pixels per side, up to ${Math.floor(MAX_PIXELS / 1e6)} megapixels. Large images also need sufficient memory.`;
export const HISTORY_LIMIT = 80;
export const DEFAULT_CROP = Object.freeze({left: 0, top: 0, right: 0, bottom: 0});
export const DEFAULT_ADJUST = Object.freeze({brightness: 0, exposure: 0, contrast: 0, saturation: 0, hue: 0, warmth: 0, blur: 0, vignette: 0, grayscale: 0});
export const BLEND_MODES = Object.freeze(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity']);
export const ADJUST_LIMITS = Object.freeze({brightness: [-100, 100], exposure: [-100, 100], contrast: [-100, 100], saturation: [-100, 100], hue: [-180, 180], warmth: [-100, 100], blur: [0, 50], vignette: [0, 100], grayscale: [0, 100]});

// One-click looks. Each is a full set of adjustments so the result is predictable whatever was set before.
export const FILTERS = Object.freeze([
  {id: 'original', name: 'Original', adjust: {}},
  {id: 'vivid', name: 'Vivid', adjust: {contrast: 12, saturation: 35}},
  {id: 'warm', name: 'Warm', adjust: {warmth: 35, saturation: 8}},
  {id: 'cool', name: 'Cool', adjust: {warmth: -30, brightness: 3}},
  {id: 'bright', name: 'Bright', adjust: {brightness: 15, contrast: -5}},
  {id: 'drama', name: 'Drama', adjust: {contrast: 40, saturation: -15, brightness: -5}},
  {id: 'fade', name: 'Fade', adjust: {contrast: -25, brightness: 8, saturation: -20}},
  {id: 'vintage', name: 'Vintage', adjust: {warmth: 45, contrast: -10, saturation: -25}},
  {id: 'mono', name: 'Mono', adjust: {grayscale: 100, contrast: 10}},
  {id: 'noir', name: 'Noir', adjust: {grayscale: 100, contrast: 45, brightness: -8}},
  {id: 'pop', name: 'Pop', adjust: {saturation: 70, contrast: 20, hue: 8}},
  {id: 'dream', name: 'Dream', adjust: {brightness: 10, saturation: 15, blur: 1, contrast: -12}},
]);
export const AUTO_ENHANCE = Object.freeze({brightness: 4, contrast: 10, saturation: 14});

// Canvas presets for the Resize tab and the start screen.
export const SIZE_PRESETS = Object.freeze([
  {id: 'ig-post', name: 'Instagram post', width: 1080, height: 1080},
  {id: 'ig-portrait', name: 'Instagram portrait', width: 1080, height: 1350},
  {id: 'story', name: 'Story / Reel', width: 1080, height: 1920},
  {id: 'yt-thumb', name: 'YouTube thumbnail', width: 1280, height: 720},
  {id: 'hd', name: 'Full HD', width: 1920, height: 1080},
  {id: 'x-post', name: 'X / Twitter post', width: 1600, height: 900},
  {id: 'fb-cover', name: 'Facebook cover', width: 1640, height: 624},
  {id: 'a4', name: 'A4 print (150 dpi)', width: 1240, height: 1754},
]);
export const CROP_RATIOS = Object.freeze([
  {id: 'free', name: 'Free', ratio: null}, {id: 'original', name: 'Original', ratio: 'original'},
  {id: '1:1', name: '1:1', ratio: 1}, {id: '4:5', name: '4:5', ratio: 4 / 5}, {id: '3:2', name: '3:2', ratio: 3 / 2},
  {id: '16:9', name: '16:9', ratio: 16 / 9}, {id: '9:16', name: '9:16', ratio: 9 / 16},
]);
export const FONTS = Object.freeze(['Inter, system-ui, sans-serif', 'Georgia, serif', '"Segoe UI", sans-serif', 'Impact, sans-serif', '"Courier New", monospace', '"Comic Sans MS", cursive', '"Brush Script MT", cursive', '"Trebuchet MS", sans-serif']);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finite = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
let counter = 0;
export function newId(prefix = 'l') { counter = (counter + 1) % 1e6; return prefix + Date.now().toString(36) + counter.toString(36) + Math.random().toString(36).slice(2, 6); }

export function normalizeAngle(value) { return ((finite(value) + 180) % 360 + 360) % 360 - 180; }

export function normalizeCrop(crop = DEFAULT_CROP, minimumVisible = 0.05) {
  const next = {left: clamp(finite(crop.left), 0, 0.95), top: clamp(finite(crop.top), 0, 0.95), right: clamp(finite(crop.right), 0, 0.95), bottom: clamp(finite(crop.bottom), 0, 0.95)};
  const max = 1 - minimumVisible;
  if (next.left + next.right > max) { const s = max / (next.left + next.right); next.left *= s; next.right *= s; }
  if (next.top + next.bottom > max) { const s = max / (next.top + next.bottom); next.top *= s; next.bottom *= s; }
  return next;
}

export function normalizeAdjust(adjust = {}) {
  const out = {};
  for (const [key, [min, max]] of Object.entries(ADJUST_LIMITS)) out[key] = clamp(finite(adjust[key]), min, max);
  return out;
}

/** Fit a source size inside a box, keeping its aspect ratio. */
export function fitSize(width, height, boxWidth, boxHeight) {
  const scale = Math.min(boxWidth / width, boxHeight / height);
  return {width: width * scale, height: height * scale};
}

/** Check a canvas size the editor can hold in memory. */
export function validCanvasSize(width, height) {
  return Number.isInteger(width) && Number.isInteger(height) && width >= 1 && height >= 1 && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS;
}

function baseLayer(type, props) {
  return {id: newId(), type, name: props.name || type, visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 100, height: 100, rotation: 0, flipX: false, flipY: false, ...props};
}
export function imageLayer({asset, width, height, name = 'Photo', x = 0, y = 0, displayWidth = width, displayHeight = height}) {
  return baseLayer('image', {name, asset, sourceWidth: width, sourceHeight: height, x, y, width: displayWidth, height: displayHeight, crop: {...DEFAULT_CROP}, adjust: {...DEFAULT_ADJUST}, filter: 'original', colorMap: []});
}
export function paintLayer({asset, width, height, name = 'Drawing'}) {
  return baseLayer('paint', {name, asset, sourceWidth: width, sourceHeight: height, width, height, crop: {...DEFAULT_CROP}, adjust: {...DEFAULT_ADJUST}, filter: 'original', colorMap: []});
}
export function textLayer({text = 'Your text', x = 0, y = 0, size = 64, font = FONTS[0], color = '#ffffff', weight = 700, italic = false, align = 'center', name, shadow = false, lineHeight = 1.2}) {
  return baseLayer('text', {name: name || text.split('\n')[0].slice(0, 32) || 'Text', text, x, y, size, font, color, weight, italic, align, shadow, lineHeight, width: 10, height: 10});
}
export function shapeLayer({shape = 'rect', x = 0, y = 0, width = 300, height = 300, fill = '#5e18ea', stroke = '#ffffff', strokeWidth = 0, radius = 0, name}) {
  return baseLayer('shape', {name: name || ({rect: 'Rectangle', ellipse: 'Circle', line: 'Line', triangle: 'Triangle', star: 'Star', polygon: 'Hexagon', arrow: 'Arrow', pill: 'Pill'}[shape] || 'Shape'), shape, x, y, width, height, fill, stroke, strokeWidth, radius});
}

export function createDocument({name = 'Untitled', width, height, background = '#ffffff'}) {
  if (!validCanvasSize(width, height)) throw Error(CANVAS_SIZE_MESSAGE);
  return {id: newId('d'), name, width, height, background, layers: [], selected: null};
}

/** A new document sized to a photo, with the photo as its only layer. */
export function documentFromImage({name, asset, width, height}) {
  const doc = createDocument({name: name.replace(/\.[^.]+$/, '') || 'Photo', width, height, background: null});
  const layer = imageLayer({asset, width, height, name: 'Photo'});
  doc.layers.push(layer); doc.selected = layer.id;
  return doc;
}

export const findLayer = (doc, id) => doc?.layers.find(layer => layer.id === id) || null;
export const selectedLayer = doc => findLayer(doc, doc?.selected);

/** Assets every layer of the document still uses, for recovery storage and cleanup. */
export function usedAssets(doc) {
  const out = new Set();
  for (const layer of doc.layers) { if (layer.asset) out.add(layer.asset); if (layer.mask) out.add(layer.mask); if (layer.textureAsset) out.add(layer.textureAsset); }
  return out;
}

export function updateLayer(doc, id, patch) {
  const layer = findLayer(doc, id); if (!layer) return doc;
  const next = {...layer, ...patch};
  for (const field of ['color','fill','stroke']) {
    if (field in patch && !(field+'Gradient' in patch)) delete next[field+'Gradient'];
  }
  if ('color' in patch && !('textureAsset' in patch)) delete next.textureAsset;
  if (patch.crop) next.crop = normalizeCrop({...layer.crop, ...patch.crop});
  if (patch.adjust) next.adjust = normalizeAdjust({...layer.adjust, ...patch.adjust});
  if ('colorMap' in patch) next.colorMap = normalizeColorMap(patch.colorMap);
  if ('rotation' in patch) next.rotation = normalizeAngle(patch.rotation);
  if ('opacity' in patch) next.opacity = clamp(finite(patch.opacity, 1), 0, 1);
  if ('blend' in patch && !BLEND_MODES.includes(patch.blend)) next.blend = 'normal';
  if ('width' in patch) next.width = Math.max(MIN_LAYER_SIZE, finite(patch.width, layer.width));
  if ('height' in patch) next.height = Math.max(MIN_LAYER_SIZE, finite(patch.height, layer.height));
  return {...doc, layers: doc.layers.map(item => (item.id === id ? next : item))};
}

export function addLayer(doc, layer, {above = doc.selected} = {}) {
  const index = doc.layers.findIndex(item => item.id === above);
  const layers = [...doc.layers]; layers.splice(index < 0 ? layers.length : index + 1, 0, layer);
  return {...doc, layers, selected: layer.id};
}
export function removeLayer(doc, id) {
  const index = doc.layers.findIndex(layer => layer.id === id); if (index < 0) return doc;
  const layers = doc.layers.filter(layer => layer.id !== id);
  return {...doc, layers, selected: layers[Math.min(index, layers.length - 1)]?.id ?? null};
}
export function duplicateLayer(doc, id) {
  const layer = findLayer(doc, id); if (!layer) return doc;
  return addLayer(doc, {...structuredClone(layer), id: newId(), name: layer.name + ' copy', x: layer.x + 24, y: layer.y + 24}, {above: id});
}
/** Move a layer up (toward the front, +1) or down (-1), or to an absolute index. */
export function moveLayer(doc, id, delta, absolute = false) {
  const index = doc.layers.findIndex(layer => layer.id === id); if (index < 0) return doc;
  const target = clamp(absolute ? delta : index + delta, 0, doc.layers.length - 1); if (target === index) return doc;
  const layers = [...doc.layers]; const [layer] = layers.splice(index, 1); layers.splice(target, 0, layer);
  return {...doc, layers};
}

/** Centre a layer on the canvas, or align one edge. */
export function alignLayer(doc, id, where) {
  const layer = findLayer(doc, id); if (!layer) return doc;
  const patch = {};
  if (where === 'left') patch.x = 0; if (where === 'right') patch.x = doc.width - layer.width;
  if (where === 'top') patch.y = 0; if (where === 'bottom') patch.y = doc.height - layer.height;
  if (where === 'center' || where === 'hcenter') patch.x = (doc.width - layer.width) / 2;
  if (where === 'center' || where === 'vcenter') patch.y = (doc.height - layer.height) / 2;
  return updateLayer(doc, id, patch);
}

/** Scale a layer to cover (fill) or fit inside the canvas, centred. */
export function fitLayer(doc, id, mode = 'fit') {
  const layer = findLayer(doc, id); if (!layer) return doc;
  // Quarter turns are kept (a photo rotated 90° still fills); other angles are straightened first.
  const angle = Math.abs(normalizeAngle(layer.rotation)), rotation = angle % 90 ? 0 : layer.rotation, turned = angle === 90;
  const visualWidth = turned ? layer.height : layer.width, visualHeight = turned ? layer.width : layer.height;
  const scale = (mode === 'fill' ? Math.max : Math.min)(doc.width / visualWidth, doc.height / visualHeight);
  const width = layer.width * scale, height = layer.height * scale;
  return updateLayer(doc, id, {width, height, x: (doc.width - width) / 2, y: (doc.height - height) / 2, rotation});
}

/** True when a layer covers the whole canvas without rotation (a background photo). */
export function coversCanvas(doc, layer, tolerance = 1) {
  const angle = Math.abs(normalizeAngle(layer.rotation)); if (angle % 90) return false;
  const turned = angle === 90, w = turned ? layer.height : layer.width, h = turned ? layer.width : layer.height;
  const x = layer.x + layer.width / 2 - w / 2, y = layer.y + layer.height / 2 - h / 2;
  return x <= tolerance && y <= tolerance && x + w >= doc.width - tolerance && y + h >= doc.height - tolerance;
}

/**
 * Rotate a layer by a quarter turn (dir +1 clockwise, -1 counter-clockwise). When it is the only layer and covers the
 * canvas (a single photo), the canvas turns with it, as people expect from "rotate photo".
 */
export function rotateQuarter(doc, id, dir) {
  const layer = findLayer(doc, id); if (!layer) return doc;
  const rotation = normalizeAngle(layer.rotation + 90 * dir);
  if (doc.layers.length === 1 && coversCanvas(doc, layer)) {
    const width = doc.height, height = doc.width, cx = width / 2, cy = height / 2;
    return {...doc, width, height, layers: [{...layer, rotation, x: cx - layer.width / 2, y: cy - layer.height / 2}]};
  }
  return updateLayer(doc, id, {rotation});
}

/** Change the canvas size. anchor 'center' keeps content centred; 'scale' scales every layer with the canvas. */
export function resizeCanvas(doc, width, height, anchor = 'center') {
  if (!validCanvasSize(width, height)) throw Error(CANVAS_SIZE_MESSAGE);
  if (anchor === 'scale') {
    const sx = width / doc.width, sy = height / doc.height;
    return {...doc, width, height, layers: doc.layers.map(layer => ({...layer, x: layer.x * sx, y: layer.y * sy, width: layer.width * sx, height: layer.height * sy, ...(layer.type === 'text' ? {size: layer.size * Math.min(sx, sy)} : {})}))};
  }
  const dx = (width - doc.width) / 2, dy = (height - doc.height) / 2;
  return {...doc, width, height, layers: doc.layers.map(layer => ({...layer, x: layer.x + dx, y: layer.y + dy}))};
}

/** Crop the canvas to a rectangle in document pixels (the Crop tool). Layers keep their pixels. */
export function cropCanvas(doc, rect) {
  const x = Math.round(clamp(finite(rect.x), 0, doc.width - 1)), y = Math.round(clamp(finite(rect.y), 0, doc.height - 1));
  const width = Math.round(clamp(finite(rect.width), 1, doc.width - x)), height = Math.round(clamp(finite(rect.height), 1, doc.height - y));
  return {...doc, width, height, layers: doc.layers.map(layer => ({...layer, x: layer.x - x, y: layer.y - y}))};
}

/** Largest rectangle of the given aspect ratio centred in the canvas. */
export function cropRectForRatio(doc, ratio) {
  if (!ratio) return {x: 0, y: 0, width: doc.width, height: doc.height};
  let width = doc.width, height = width / ratio;
  if (height > doc.height) { height = doc.height; width = height * ratio; }
  return {x: (doc.width - width) / 2, y: (doc.height - height) / 2, width, height};
}

/** Constrain a dragged crop rectangle to the canvas (and an optional aspect ratio). */
export function constrainCropRect(doc, rect, ratio) {
  let {x, y, width, height} = rect;
  if (width < 0) { x += width; width = -width; } if (height < 0) { y += height; height = -height; }
  x = clamp(x, 0, doc.width); y = clamp(y, 0, doc.height);
  width = Math.min(width, doc.width - x); height = Math.min(height, doc.height - y);
  if (ratio) { if (width / ratio <= height) height = width / ratio; else width = height * ratio; }
  return {x, y, width: Math.max(1, width), height: Math.max(1, height)};
}

// ----- Layer geometry -----

/** Corners of a layer in document space, after rotation. */
export function layerCorners(layer) {
  const cx = layer.x + layer.width / 2, cy = layer.y + layer.height / 2, r = layer.rotation * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([ux, uy]) => { const dx = ux * layer.width / 2, dy = uy * layer.height / 2; return {x: cx + dx * c - dy * s, y: cy + dx * s + dy * c}; });
}

/** A document point in the layer's unrotated local frame: (0,0) top-left, (width,height) bottom-right. */
export function toLayerLocal(layer, point) {
  const cx = layer.x + layer.width / 2, cy = layer.y + layer.height / 2, r = -layer.rotation * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  const dx = point.x - cx, dy = point.y - cy;
  return {x: dx * c - dy * s + layer.width / 2, y: dx * s + dy * c + layer.height / 2};
}

export function hitLayer(layer, point, slop = 0) {
  const local = toLayerLocal(layer, point);
  return local.x >= -slop && local.y >= -slop && local.x <= layer.width + slop && local.y <= layer.height + slop;
}

/** Topmost visible, unlocked layer under a point. */
export function layerAt(doc, point) {
  for (let i = doc.layers.length - 1; i >= 0; i--) { const layer = doc.layers[i]; if (layer.visible && hitLayer(layer, point)) return layer; }
  return null;
}

/** Map a document point to source-bitmap pixel coordinates for raster layers (image/paint), through crop and flips. */
export function docToSource(layer, point) {
  const local = toLayerLocal(layer, point), crop = layer.crop || DEFAULT_CROP;
  let u = local.x / layer.width, v = local.y / layer.height;
  if (layer.flipX) u = 1 - u; if (layer.flipY) v = 1 - v;
  const sw = layer.sourceWidth, sh = layer.sourceHeight, left = crop.left * sw, top = crop.top * sh;
  const visibleWidth = sw * (1 - crop.left - crop.right), visibleHeight = sh * (1 - crop.top - crop.bottom);
  return {x: left + u * visibleWidth, y: top + v * visibleHeight, scale: visibleWidth / layer.width};
}

/** Resize from a handle. handle is one of n, s, e, w, ne, nw, se, sw. Corners keep aspect unless free is true. */
export function resizeFromHandle(start, handle, dx, dy, {free = false} = {}) {
  // dx/dy are document-space deltas; rotate into the layer frame first.
  const r = -start.rotation * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  const lx = dx * c - dy * s, ly = dx * s + dy * c;
  let width = start.width, height = start.height, ox = 0, oy = 0; // ox/oy: shift of the local top-left
  if (handle.includes('e')) width = start.width + lx;
  if (handle.includes('w')) { width = start.width - lx; ox = lx; }
  if (handle.includes('s')) height = start.height + ly;
  if (handle.includes('n')) { height = start.height - ly; oy = ly; }
  const corner = handle.length === 2;
  if (corner && !free) {
    const ratio = start.width / start.height;
    const scale = Math.max(width / start.width, height / start.height);
    const w = Math.max(MIN_LAYER_SIZE, start.width * scale), h = Math.max(MIN_LAYER_SIZE, w / ratio);
    if (handle.includes('w')) ox = start.width - w; if (handle.includes('n')) oy = start.height - h;
    width = w; height = h;
  }
  if (width < MIN_LAYER_SIZE) { if (handle.includes('w')) ox -= MIN_LAYER_SIZE - width; width = MIN_LAYER_SIZE; }
  if (height < MIN_LAYER_SIZE) { if (handle.includes('n')) oy -= MIN_LAYER_SIZE - height; height = MIN_LAYER_SIZE; }
  // Keep the opposite edge fixed in document space: the new centre moves by the rotated offset.
  const rr = start.rotation * Math.PI / 180, cc = Math.cos(rr), ss = Math.sin(rr);
  const cxLocal = ox + width / 2 - start.width / 2, cyLocal = oy + height / 2 - start.height / 2;
  const cx = start.x + start.width / 2 + cxLocal * cc - cyLocal * ss, cy = start.y + start.height / 2 + cxLocal * ss + cyLocal * cc;
  return {x: cx - width / 2, y: cy - height / 2, width, height};
}

/** Full uncropped display box of an image layer (in document space, preserving rotation and flip). */
export function uncroppedBox(layer) {
  const c = normalizeCrop(layer.crop || DEFAULT_CROP);
  const fullW = layer.width / Math.max(0.05, 1 - c.left - c.right);
  const fullH = layer.height / Math.max(0.05, 1 - c.top - c.bottom);
  const leftFrac = layer.flipX ? c.right : c.left;
  const topFrac = layer.flipY ? c.bottom : c.top;
  const dxLocal = (0.5 - leftFrac) * fullW - layer.width / 2;
  const dyLocal = (0.5 - topFrac) * fullH - layer.height / 2;
  const r = (layer.rotation || 0) * Math.PI / 180, cc = Math.cos(r), ss = Math.sin(r);
  const cx = layer.x + layer.width / 2 + dxLocal * cc - dyLocal * ss;
  const cy = layer.y + layer.height / 2 + dxLocal * ss + dyLocal * cc;
  return {x: cx - fullW / 2, y: cy - fullH / 2, width: fullW, height: fullH, rotation: layer.rotation || 0};
}

/**
 * Canva-style direct edge crop on an image layer. handle is one of n, s, e, w.
 * Slices/reveals pixels non-destructively while keeping the uncropped pixels anchored in place on the canvas.
 */
export function cropFromHandle(start, handle, dx, dy) {
  const c = normalizeCrop(start.crop || DEFAULT_CROP);
  const r = -(start.rotation || 0) * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
  const lx = dx * cos - dy * sin, ly = dx * sin + dy * cos;
  const fullW = start.width / Math.max(0.05, 1 - c.left - c.right);
  const fullH = start.height / Math.max(0.05, 1 - c.top - c.bottom);
  const minVisW = Math.max(0.05, MIN_LAYER_SIZE / fullW);
  const minVisH = Math.max(0.05, MIN_LAYER_SIZE / fullH);
  const crop = {...c};
  let width = start.width, height = start.height, ox = 0, oy = 0;

  if (handle === 'w' || handle === 'e') {
    const sideKey = handle === 'w' ? (start.flipX ? 'right' : 'left') : (start.flipX ? 'left' : 'right');
    const oppKey = sideKey === 'left' ? 'right' : 'left';
    const delta = (handle === 'w' ? lx : -lx) / fullW;
    crop[sideKey] = clamp(c[sideKey] + delta, 0, Math.max(0, 1 - c[oppKey] - minVisW));
    width = Math.max(MIN_LAYER_SIZE, fullW * (1 - crop.left - crop.right));
    if (handle === 'w') ox = start.width - width;
  } else if (handle === 'n' || handle === 's') {
    const sideKey = handle === 'n' ? (start.flipY ? 'bottom' : 'top') : (start.flipY ? 'top' : 'bottom');
    const oppKey = sideKey === 'top' ? 'bottom' : 'top';
    const delta = (handle === 'n' ? ly : -ly) / fullH;
    crop[sideKey] = clamp(c[sideKey] + delta, 0, Math.max(0, 1 - c[oppKey] - minVisH));
    height = Math.max(MIN_LAYER_SIZE, fullH * (1 - crop.top - crop.bottom));
    if (handle === 'n') oy = start.height - height;
  }

  const rr = (start.rotation || 0) * Math.PI / 180, cc = Math.cos(rr), ss = Math.sin(rr);
  const cxLocal = ox + width / 2 - start.width / 2, cyLocal = oy + height / 2 - start.height / 2;
  const cx = start.x + start.width / 2 + cxLocal * cc - cyLocal * ss;
  const cy = start.y + start.height / 2 + cxLocal * ss + cyLocal * cc;
  return {x: cx - width / 2, y: cy - height / 2, width, height, crop: normalizeCrop(crop)};
}

/** Crop an image layer non-destructively to a document-space rectangle without resizing the canvas. */
export function cropImageLayer(doc, id, rect) {
  const layer = findLayer(doc, id);
  if (!layer || layer.type !== 'image') return doc;
  const full = uncroppedBox(layer);
  const leftPx = clamp(finite(rect.x) - full.x, 0, full.width - MIN_LAYER_SIZE);
  const topPx = clamp(finite(rect.y) - full.y, 0, full.height - MIN_LAYER_SIZE);
  const rightPx = clamp(full.x + full.width - (finite(rect.x) + finite(rect.width)), 0, full.width - leftPx - MIN_LAYER_SIZE);
  const bottomPx = clamp(full.y + full.height - (finite(rect.y) + finite(rect.height)), 0, full.height - topPx - MIN_LAYER_SIZE);
  const vLeft = leftPx / full.width, vRight = rightPx / full.width;
  const vTop = topPx / full.height, vBottom = bottomPx / full.height;
  const crop = normalizeCrop({
    left: layer.flipX ? vRight : vLeft,
    right: layer.flipX ? vLeft : vRight,
    top: layer.flipY ? vBottom : vTop,
    bottom: layer.flipY ? vTop : vBottom
  });
  const width = Math.max(MIN_LAYER_SIZE, full.width * (1 - crop.left - crop.right));
  const height = Math.max(MIN_LAYER_SIZE, full.height * (1 - crop.top - crop.bottom));
  const x = full.x + (layer.flipX ? crop.right : crop.left) * full.width;
  const y = full.y + (layer.flipY ? crop.bottom : crop.top) * full.height;
  return updateLayer(doc, id, {x, y, width, height, crop});
}

/** Restore an image layer to its full uncropped bounds without changing the canvas. */
export function resetImageCrop(doc, id) {
  const layer = findLayer(doc, id);
  if (!layer || layer.type !== 'image') return doc;
  const full = uncroppedBox(layer);
  return updateLayer(doc, id, {x: full.x, y: full.y, width: full.width, height: full.height, crop: {...DEFAULT_CROP}});
}

/** Rotation angle from the layer centre to a pointer; Shift snaps to 15°. */
export function rotationTo(layer, point, snap = false) {
  const cx = layer.x + layer.width / 2, cy = layer.y + layer.height / 2;
  let angle = Math.atan2(point.y - cy, point.x - cx) * 180 / Math.PI + 90;
  if (snap) angle = Math.round(angle / 15) * 15;
  return normalizeAngle(angle);
}

// ----- Adjustments as canvas filters -----

/** CSS/canvas filter string for a layer's adjustments. Warmth is drawn separately (see warmthTint). */
export function filterString(adjust = DEFAULT_ADJUST, scale = 1) {
  const a = normalizeAdjust(adjust), parts = [];
  const totalBright = clamp((1 + a.brightness / 100) * Math.pow(2, a.exposure / 100), 0.05, 3);
  if (a.brightness || a.exposure) parts.push(`brightness(${Number(totalBright.toFixed(3))})`);
  if (a.contrast) parts.push(`contrast(${1 + a.contrast / 100})`);
  if (a.saturation) parts.push(`saturate(${1 + a.saturation / 100})`);
  if (a.hue) parts.push(`hue-rotate(${a.hue}deg)`);
  if (a.grayscale) parts.push(`grayscale(${a.grayscale / 100})`);
  if (a.blur) parts.push(`blur(${(a.blur * scale).toFixed(2)}px)`);
  return parts.join(' ') || 'none';
}

/** Histogram-driven Auto Enhance from RGBA pixel bytes (1st–99th percentile luminance balance). */
export function computeAutoEnhance(rgba) {
  if (!rgba || rgba.length < 4) return {...AUTO_ENHANCE};
  const hist = new Uint32Array(256);
  let total = 0, sumLum = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 16) continue;
    const lum = Math.round(0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]);
    hist[lum]++;
    sumLum += lum;
    total++;
  }
  if (!total) return {...AUTO_ENHANCE};
  const mean = sumLum / total;
  let acc = 0, p1 = 0, p99 = 255;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= total * 0.01) { p1 = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= total * 0.01) { p99 = i; break; } }
  const spread = Math.max(20, p99 - p1);
  const brightness = Math.round(clamp((126 - mean) * 0.25, -24, 24));
  const contrast = Math.round(clamp((225 - spread) * 0.22, -10, 32));
  return {brightness, contrast, saturation: 12};
}
/** Warmth tint as a soft-light colour overlay clipped to the layer: amber when warm, blue when cool. */
export function warmthTint(adjust = DEFAULT_ADJUST) {
  const warmth = normalizeAdjust(adjust).warmth; if (!warmth) return null;
  return {color: warmth > 0 ? '#ff9a2e' : '#2e8bff', alpha: Math.abs(warmth) / 100 * 0.45};
}
export function filterAdjust(id) { const preset = FILTERS.find(item => item.id === id); return preset ? normalizeAdjust(preset.adjust) : null; }
export function adjustIsDefault(adjust) { const a = normalizeAdjust(adjust); return Object.values(a).every(value => value === 0); }

// ----- Design colours (Canva's "Colours in this design" and "Change all") -----

const HEX_COLOR = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Parse a CSS colour (#rgb, #rgba, #rrggbb, #rrggbbaa, rgba(), 'none', 'transparent') into {hex: '#rrggbb', alpha: 0..1}. */
export function parseColor(value, fallback = '#000000') {
  const fb = /^#[0-9a-f]{6}$/i.test(fallback || '') ? fallback.toLowerCase() : '#000000';
  if (!value || typeof value !== 'string') return {hex: fb, alpha: 0};
  const s = value.trim().toLowerCase();
  if (s === 'none' || s === 'transparent') return {hex: fb, alpha: 0};
  if (/^#[0-9a-f]{6}$/.test(s)) return {hex: s, alpha: 1};
  if (/^#[0-9a-f]{8}$/.test(s)) return {hex: s.slice(0, 7), alpha: parseInt(s.slice(7, 9), 16) / 255};
  if (/^#[0-9a-f]{3,4}$/.test(s)) {
    const hex = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    const alpha = s.length === 5 ? parseInt(s[4] + s[4], 16) / 255 : 1;
    return {hex, alpha};
  }
  const m = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d*(?:\.\d+)?))?\s*\)$/.exec(s);
  if (m) {
    const toHex = n => clamp(Math.round(Number(n)), 0, 255).toString(16).padStart(2, '0');
    return {hex: '#' + toHex(m[1]) + toHex(m[2]) + toHex(m[3]), alpha: m[4] !== undefined ? clamp(Number(m[4]), 0, 1) : 1};
  }
  return {hex: fb, alpha: 1};
}

/** Combine #rrggbb and alpha (0..1) into #rrggbb (when opaque) or #rrggbbaa (when translucent/transparent). */
export function formatHexAlpha(hex6, alpha = 1) {
  const base = parseColor(hex6, '#000000').hex;
  const byte = clamp(Math.round(finite(alpha, 1) * 255), 0, 255);
  return byte >= 255 ? base : base + byte.toString(16).padStart(2, '0');
}

// Both listing and replacement walk the same paints, including individual stops.
function mapPaints(item, keys, visit) {
  const result = {...item};
  for (const key of keys) {
    const g = item[key+'Gradient'];
    if (validGradient(g)) {
      const stops = g.stops.map(stop => ({...stop,color:visit(stop.color)}));
      result[key+'Gradient'] = {...g,stops};
      result[key] = stops[0].color;
    } else if (item[key]) result[key] = visit(item[key]);
  }
  return result;
}
function mapLayerColors(layer,visit) {
  if (layer.type === 'text') {
    const result = mapPaints(layer,['color'],visit);
    if (layer.effects) result.effects = mapPaints(layer.effects,['edge','outer','glowColor','depthColor','shadowColor'],visit);
    return result;
  }
  if (layer.type === 'shape') return mapPaints(layer,layer.strokeWidth>0 ? ['fill','stroke'] : ['fill'],visit);
  if (layer.type === 'vector') return {...layer,vector:{...layer.vector,
    paths:layer.vector.paths.map(p => mapPaints(p,['fill','stroke'],visit))}};
  return layer;
}
export function designColors(doc) {
  const counts = new Map();
  function count(color) {
    if (HEX_COLOR.test(color || '')) {
      const c = color.toLowerCase();
      counts.set(c,(counts.get(c)||0)+1);
    }
    return color;
  }
  mapPaints(doc,['background'],count);
  for (const layer of doc.layers) mapLayerColors(layer,count);
  return [...counts].sort((a,b)=>b[1]-a[1]).map(([color,uses])=>({color,uses}));
}
export function replaceDesignColor(doc, from, to) {
  if (!HEX_COLOR.test(from || '') || !HEX_COLOR.test(to || '')) return doc;
  const swap = c => typeof c === 'string' && c.toLowerCase() === from.toLowerCase() ? to : c;
  return {...mapPaints(doc,['background'],swap),layers:doc.layers.map(l=>l.locked ? l : mapLayerColors(l,swap))};
}

export class History {
  constructor(doc, limit = HISTORY_LIMIT) { this.past = []; this.future = []; this.present = doc; this.limit = limit; this.saved = doc; }
  push(doc) {
    if (doc === this.present) return doc;
    this.past.push(this.present); if (this.past.length > this.limit) this.past.shift();
    this.present = doc; this.future = []; return doc;
  }
  /** Replace the present without a new undo step (live slider/drag preview inside one gesture). */
  replace(doc) { this.present = doc; return doc; }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  undo() { if (!this.canUndo) return this.present; this.future.push(this.present); this.present = this.past.pop(); return this.present; }
  redo() { if (!this.canRedo) return this.present; this.past.push(this.present); this.present = this.future.pop(); return this.present; }
  /** Every asset id any reachable state uses: assets outside this set can be released. */
  assets() { const ids = new Set(); for (const doc of [...this.past, this.present, ...this.future]) for (const id of usedAssets(doc)) ids.add(id); return ids; }
  markSaved() { this.saved = this.present; }
  /** Changed since creation or the last export. Selecting a different layer is not a change. */
  get dirty() { const a = this.saved, b = this.present; return !a || (a !== b && !(a.layers === b.layers && a.width === b.width && a.height === b.height && a.background === b.background && a.name === b.name)); }
}

export function exportName(name, format) {
  const base = String(name || 'photo').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').replace(/\.+$/, '').trim().slice(0, 120) || 'photo';
  return base + '.' + (EXPORT_FORMATS[format]?.ext || 'png');
}

/** Export formats. converted ones are made from a lossless PNG by Nebula's local converter (Convert Anything). */
export const EXPORT_FORMATS = Object.freeze({
  'image/png': {ext: 'png', note: 'Lossless, keeps transparency.'},
  'image/jpeg': {ext: 'jpg', quality: true, note: 'Smaller files. No transparency.'},
  'image/webp': {ext: 'webp', quality: true, note: 'Small files, keeps transparency.'},
  'image/tiff': {ext: 'tiff', converted: true, note: 'Lossless, for print and archiving. Converted on this computer.'},
  'image/bmp': {ext: 'bmp', converted: true, note: 'Uncompressed bitmap. Converted on this computer.'},
  'application/pdf': {ext: 'pdf', converted: true, note: 'A one-page PDF of the design. Converted on this computer.'},
});
export function isConvertedFormat(format) { return !!EXPORT_FORMATS[format]?.converted;
}

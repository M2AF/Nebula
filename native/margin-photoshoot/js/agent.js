import {extensions} from './paint/extensions.js';
// Agent commands for Margin Photoshoot. Nebula's photo_* tools reach the editor through the host bridge and call
// these, which reuse the editor's own functions, so every agent edit behaves exactly like the same click: one undo
// step, the unsaved mark, recovery, and the same limits. Nothing here touches files; the host reads and writes them.
import * as M from './model.js';

const HEX = /^#[0-9a-f]{6}$/i;
const ALIGN = {left: 'left', right: 'right', top: 'top', bottom: 'bottom', center: 'center', 'center-horizontal': 'hcenter', 'center-vertical': 'vcenter'};
const COMMON = ['name', 'visible', 'locked', 'x', 'y', 'width', 'height', 'rotation', 'opacity', 'blend', 'flipX', 'flipY'];
const BY_TYPE = {
  image: ['adjust', 'filter', 'crop'], paint: ['adjust', 'filter', 'crop'],
  text: ['text', 'font', 'size', 'color', 'weight', 'italic', 'align', 'shadow', 'lineHeight'],
  shape: ['shape', 'fill', 'stroke', 'strokeWidth', 'radius'],
};
const SHAPES = ['rect', 'ellipse', 'triangle', 'line', 'star', 'polygon', 'arrow', 'pill'];
const round = value => (typeof value === 'number' ? Math.round(value * 100) / 100 : value);

function fail(text) { throw Error(text); }
function number(value, name, min = -1e6, max = 1e6) {
  const n = Number(value); if (!Number.isFinite(n) || n < min || n > max) fail(`${name} must be a number from ${min} to ${max}.`); return n;
}
function color(value, name) { if (!HEX.test(String(value))) fail(`${name} must be a colour like #ff8800.`); return String(value).toLowerCase(); }
function font(value) {
  const wanted = String(value).toLowerCase();
  return M.FONTS.find(f => f.toLowerCase() === wanted || f.split(',')[0].replaceAll('"', '').toLowerCase() === wanted) || fail('Unknown font. Use one of: ' + fontNames().join(', ') + '.');
}
const fontNames = () => M.FONTS.map(f => f.split(',')[0].replaceAll('"', ''));

/** What the agent sees of a layer: everything that can be set, in the editor's own units. */
export function describeLayer(layer, index) {
  const out = {id: layer.id, index, type: layer.type, name: layer.name, visible: layer.visible, locked: layer.locked};
  for (const key of ['x', 'y', 'width', 'height', 'rotation', 'opacity']) out[key] = round(layer[key]);
  Object.assign(out, {blend: layer.blend, flipX: layer.flipX, flipY: layer.flipY});
  if (layer.type === 'image' || layer.type === 'paint') Object.assign(out, {sourceWidth: layer.sourceWidth, sourceHeight: layer.sourceHeight, adjust: layer.adjust, filter: layer.filter, crop: layer.crop, colorChanges: (layer.colorMap || []).filter(e => e.source !== e.target).map(e => ({from: e.source, to: e.target}))});
  if (layer.type === 'text') Object.assign(out, {text: layer.text, font: layer.font.split(',')[0].replaceAll('"', ''), size: round(layer.size), color: layer.color, weight: layer.weight, italic: layer.italic, align: layer.align, shadow: layer.shadow, lineHeight: layer.lineHeight});
  if (layer.type === 'shape') Object.assign(out, {shape: layer.shape, fill: layer.fill, stroke: layer.stroke, strokeWidth: round(layer.strokeWidth), radius: round(layer.radius)});
  return out;
}

/** Turn agent-supplied properties into a checked layer patch. Unknown or wrong-type properties are refused. */
export function layerPatch(layer, props) {
  if (!props || typeof props !== 'object' || Array.isArray(props)) fail('props must be an object.');
  const allowed = [...COMMON, ...(BY_TYPE[layer.type] || [])], patch = {};
  for (const [key, value] of Object.entries(props)) {
    if (!allowed.includes(key)) fail(`${key} cannot be set on a ${layer.type} layer. Settable: ${allowed.join(', ')}.`);
    if (key === 'name') { const name = String(value).trim().slice(0, 80); if (!name) fail('name cannot be empty.'); patch.name = name; }
    else if (['visible', 'locked', 'flipX', 'flipY', 'italic', 'shadow'].includes(key)) { if (typeof value !== 'boolean') fail(key + ' must be true or false.'); patch[key] = value; }
    else if (key === 'x' || key === 'y') patch[key] = number(value, key);
    else if (key === 'width' || key === 'height') patch[key] = number(value, key, M.MIN_LAYER_SIZE, M.MAX_SIDE * 4);
    else if (key === 'rotation') patch.rotation = number(value, key, -3600, 3600);
    else if (key === 'opacity') patch.opacity = number(value, 'opacity (0 to 1)', 0, 1);
    else if (key === 'blend') { if (!M.BLEND_MODES.includes(value)) fail('blend must be one of: ' + M.BLEND_MODES.join(', ') + '.'); patch.blend = value; }
    else if (key === 'adjust') {
      if (!value || typeof value !== 'object') fail('adjust must be an object.');
      const adjust = {};
      for (const [name, v] of Object.entries(value)) { const limits = M.ADJUST_LIMITS[name]; if (!limits) fail(`Unknown adjustment ${name}. Use: ${Object.keys(M.ADJUST_LIMITS).join(', ')}.`); adjust[name] = number(v, name, ...limits); }
      patch.adjust = adjust; if (!('filter' in props)) patch.filter = null;
    } else if (key === 'filter') { const adjust = M.filterAdjust(value); if (!adjust) fail('Unknown filter. Use: ' + M.FILTERS.map(f => f.id).join(', ') + '.'); patch.filter = value; patch.adjust = {...adjust, ...(props.adjust ? patch.adjust || {} : {})}; }
    else if (key === 'crop') {
      if (!value || typeof value !== 'object') fail('crop must be an object with left, top, right and bottom from 0 to 0.95.');
      const crop = {}; for (const [side, v] of Object.entries(value)) { if (!['left', 'top', 'right', 'bottom'].includes(side)) fail('crop sides are left, top, right and bottom.'); crop[side] = number(v, 'crop.' + side, 0, 0.95); }
      patch.crop = crop;
    } else if (key === 'text') { const text = String(value); if (!text.trim()) fail('text cannot be empty. Delete the layer instead.'); if (text.length > 5000) fail('text is limited to 5000 characters.'); patch.text = text; }
    else if (key === 'font') patch.font = font(value);
    else if (key === 'size') patch.size = number(value, 'size', 4, 2000);
    else if (key === 'color' || key === 'stroke') patch[key] = color(value, key);
    else if (key === 'fill') patch.fill = value === 'none' ? 'none' : color(value, key);
    else if (key === 'weight') patch.weight = number(value, 'weight', 100, 900);
    else if (key === 'align') { if (!['left', 'center', 'right'].includes(value)) fail('align must be left, center or right.'); patch.align = value; }
    else if (key === 'lineHeight') patch.lineHeight = number(value, 'lineHeight', 0.6, 4);
    else if (key === 'shape') { if (!SHAPES.includes(value)) fail('shape must be one of: ' + SHAPES.join(', ') + '.'); patch.shape = value; }
    else if (key === 'strokeWidth' || key === 'radius') patch[key] = number(value, key, 0, M.MAX_SIDE);
  }
  if (layer.locked && Object.keys(patch).some(key => !['locked', 'visible', 'name'].includes(key)) && patch.locked !== false) fail(`${layer.name} is locked. Set locked to false first (or in the same call).`);
  return patch;
}

/**
 * Agent operations. `ed` is the editor's own API (see app.js). Each op returns plain data; errors are thrown as
 * sentences the model can act on.
 */
export function createAgent(ed) {
  const findTab = id => {
    if (!ed.tabs.length) fail('No photo or design is open in Photoshoot. Open one with photo_open or start one with photo_new.');
    if (!id) return ed.tab();
    const byId = ed.tabs.find(t => t.history.present.id === id);
    if (byId) return byId;
    const low = String(id).trim().toLowerCase();
    const byName = ed.tabs.filter(t => String(t.history.present.name || '').trim().toLowerCase() === low);
    if (byName.length === 1) return byName[0];
    const openList = ed.tabs.map(t => `${t.history.present.id} (${t.history.present.name || 'Untitled'})`).join(', ');
    fail('No open design has the id ' + id + '. Open designs: ' + openList + '. Omit tab to use the active design.');
  };
  // Agent edits always land in the design the user is looking at, so they can watch and undo them.
  const focus = id => { const t = findTab(id); const index = ed.tabs.indexOf(t); if (index !== ed.active()) ed.switchTab(index); ed.settle(); return t; };
  const layerOf = (t, id) => {
    const d = t.history.present, layer = id ? M.findLayer(d, id) || d.layers.find(l => l.name === id) : M.selectedLayer(d);
    return layer || fail(id ? 'No layer ' + id + ' in this design. Use photo_state to list layers.' : 'No layer is selected. Pass layer (an id from photo_state).');
  };
  const summary = t => {
    const d = t.history.present;
    return {tab: d.id, name: d.name, width: d.width, height: d.height, background: d.background, selected: d.selected, unsaved: t.history.dirty,
      canUndo: t.history.canUndo, canRedo: t.history.canRedo, active: ed.tabs.indexOf(t) === ed.active(), layerCount: d.layers.length};
  };
  const detail = t => ({...summary(t), layers: t.history.present.layers.map(describeLayer).reverse()});
  const done = (t, extra = {}) => ({...detail(t), ...extra});
  const edit = (t, next, extra) => { ed.commit(next); return done(t, extra); };

  async function textPatch(layer,props) {
    if (!extensions.fonts || layer.type!=='text') return layerPatch(layer,props);
    let patch;
    if (props && Object.hasOwn(props,'font')) {
      const {font:name,...other}=props;
      const stack=await extensions.fonts.fontStackFor(name);
      patch={...layerPatch(layer,other),font:stack||font(name)};
    } else patch=layerPatch(layer,props);
    const missing=await extensions.fonts.prepareFonts({layers:[{...layer,...patch}]});
    if (missing.length && patch.font) fail('Font unavailable: '+missing.join(', '));
    return patch;
  }
  const ops = {
    async state({tab, catalog} = {}) {
      const open = ed.tabs.map(summary);
      const current = ed.tabs.length ? detail(findTab(tab)) : null;
      const out = {open, current, ui: ed.ui()};
      if (catalog) out.catalog = {filters: M.FILTERS.map(f => ({id: f.id, name: f.name})), sizePresets: M.SIZE_PRESETS, cropRatios: M.CROP_RATIOS.map(r => r.id), fonts: extensions.fonts ? [...new Set([...fontNames(),...await extensions.fonts.fontNames()])] : fontNames(), blendModes: M.BLEND_MODES,
        adjustLimits: M.ADJUST_LIMITS, shapes: SHAPES, exportFormats: Object.keys(M.EXPORT_FORMATS), maxCanvasSide: M.MAX_SIDE};
      return out;
    },

    async open({files, asLayer, tab}) {
      if (!Array.isArray(files) || !files.length) fail('Nothing to open.');
      if (asLayer) focus(tab);
      for (const file of files) await ed.openFile(file, {asLayer: !!asLayer && !!ed.doc()});
      return done(ed.tab());
    },

    newDesign({width, height, preset, background, name}) {
      const p = preset ? M.SIZE_PRESETS.find(x => x.id === preset || x.name.toLowerCase() === String(preset).toLowerCase()) || fail('Unknown preset. Use: ' + M.SIZE_PRESETS.map(x => x.id).join(', ') + '.') : null;
      const W = Math.round(Number(width ?? p?.width)), H = Math.round(Number(height ?? p?.height));
      if (!M.validCanvasSize(W, H)) fail(M.CANVAS_SIZE_MESSAGE);
      ed.createBlank(W, H, background === null || background === 'transparent' ? null : background ? color(background, 'background') : '#ffffff', name || p?.name);
      return done(ed.tab());
    },

    tab({tab, action, name}) {
      const t = findTab(tab);
      if (action === 'switch') { focus(tab); return done(t); }
      if (action === 'rename') { const value = String(name || '').trim().slice(0, 120); if (!value) fail('Give a name.'); return edit(focus(tab), {...t.history.present, name: value}); }
      if (action === 'close') { ed.closeTab(ed.tabs.indexOf(t), {force: true}); return {closed: true, open: ed.tabs.map(summary)}; }
      if (action === 'info') return {...summary(t), dirty: t.history.dirty};
      fail('action must be switch, rename, close or info.');
    },

    async addText({tab, text, preset = 'body', x, y, props = {}}) {
      const t = focus(tab), d = t.history.present, base = Math.min(d.width, d.height);
      const sizes = {heading: [0.1, 800], subheading: [0.06, 600], body: [0.04, 400]}, [ratio, weight] = sizes[preset] || fail('preset must be heading, subheading or body.');
      const value = String(text ?? '').trim() ? String(text) : fail('Give the text to add.');
      let layer = M.textLayer({text: value, size: Math.round(base * ratio), weight, ...ed.textDefaults(d)});
      const patch = await textPatch(layer, props);
      if (t.history.present!==d || ed.tab()!==t) fail('The document changed while loading the font. Try again.');
      layer = {...layer, ...patch};
      const size = ed.measure(layer), cx = x ?? d.width / 2, cy = y ?? d.height / 2;
      Object.assign(layer, size, {x: number(cx, 'x') - size.width / 2, y: number(cy, 'y') - size.height / 2});
      if ('x' in patch) layer.x = patch.x; if ('y' in patch) layer.y = patch.y;
      return edit(t, M.addLayer(d, layer), {added: layer.id});
    },

    addShape({tab, shape = 'rect', x, y, width, height, props = {}}) {
      const t = focus(tab), d = t.history.present, base = Math.min(d.width, d.height);
      if (!SHAPES.includes(shape)) fail('shape must be one of: ' + SHAPES.join(', ') + '.');
      const w = width != null ? number(width, 'width', M.MIN_LAYER_SIZE, M.MAX_SIDE * 4) : shape === 'line' ? base * 0.5 : base * 0.35;
      const hgt = height != null ? number(height, 'height', M.MIN_LAYER_SIZE, M.MAX_SIDE * 4) : shape === 'line' ? Math.max(4, base * 0.012) : base * 0.35;
      let layer = M.shapeLayer({shape, width: w, height: hgt, x: x != null ? number(x, 'x') : (d.width - w) / 2, y: y != null ? number(y, 'y') : (d.height - hgt) / 2});
      layer = {...layer, ...layerPatch(layer, props)};
      return edit(t, M.addLayer(d, layer), {added: layer.id});
    },

    async editLayer({tab, layer, props}) {
      const t = focus(tab), target = layerOf(t, layer);
      const d=t.history.present,patch=await textPatch(target,props);
      if (t.history.present!==d || ed.tab()!==t) fail('The document changed. Try again.');
      return edit(t, ed.patchLayer(d, target.id, patch), {edited:target.id});
    },

    layerAction({tab, layer, action, value}) {
      const t = focus(tab), d = t.history.present, target = layerOf(t, layer), id = target.id;
      const mutating = !['select'].includes(action);
      if (mutating && target.locked && !['delete', 'duplicate', 'select', 'forward', 'backward', 'front', 'back', 'to-index'].includes(action)) fail(target.name + ' is locked. Unlock it with photo_layer_edit (locked: false) first.');
      const raster = target.type === 'image' || target.type === 'paint';
      switch (action) {
        case 'select': ed.select(id); return done(t);
        case 'deselect': ed.select(null); return done(t);
        case 'duplicate': return edit(t, M.duplicateLayer(d, id));
        case 'delete': return edit(t, M.removeLayer(d, id), {deleted: id});
        case 'forward': return edit(t, M.moveLayer(d, id, 1));
        case 'backward': return edit(t, M.moveLayer(d, id, -1));
        case 'front': return edit(t, M.moveLayer(d, id, d.layers.length - 1, true));
        case 'back': return edit(t, M.moveLayer(d, id, 0, true));
        case 'to-index': return edit(t, M.moveLayer(d, id, number(value, 'value (layer index, 0 is the bottom)', 0, d.layers.length - 1), true));
        case 'align': return edit(t, M.alignLayer(d, id, ALIGN[value] || fail('value must be one of: ' + Object.keys(ALIGN).join(', ') + '.')));
        case 'fit': return edit(t, M.fitLayer(d, id, 'fit'));
        case 'fill': return edit(t, M.fitLayer(d, id, 'fill'));
        case 'rotate-left': return edit(t, M.rotateQuarter(d, id, -1));
        case 'rotate-right': return edit(t, M.rotateQuarter(d, id, 1));
        case 'flip-horizontal': return edit(t, ed.patchLayer(d, id, {flipX: !target.flipX}));
        case 'flip-vertical': return edit(t, ed.patchLayer(d, id, {flipY: !target.flipY}));
        case 'auto-enhance': {
          if (!raster) fail('Auto enhance works on photo and drawing layers.');
          const a = target.adjust, e = M.AUTO_ENHANCE;
          return edit(t, ed.patchLayer(d, id, {adjust: {brightness: a.brightness + e.brightness, contrast: a.contrast + e.contrast, saturation: a.saturation + e.saturation}, filter: null}));
        }
        case 'reset': return edit(t, ed.patchLayer(d, id, raster ? {adjust: {...M.DEFAULT_ADJUST}, filter: 'original', crop: {...M.DEFAULT_CROP}, flipX: false, flipY: false, opacity: 1, blend: 'normal'} : {flipX: false, flipY: false, opacity: 1, blend: 'normal', rotation: 0}));
        default: fail('Unknown action. Use: select, deselect, duplicate, delete, forward, backward, front, back, to-index, align, fit, fill, rotate-left, rotate-right, flip-horizontal, flip-vertical, auto-enhance, reset.');
      }
    },

    canvas({tab, action, width, height, preset, mode = 'center', x, y, ratio, background}) {
      const t = focus(tab), d = t.history.present;
      if (action === 'resize') {
        const p = preset ? M.SIZE_PRESETS.find(s => s.id === preset) || fail('Unknown preset. Use: ' + M.SIZE_PRESETS.map(s => s.id).join(', ') + '.') : null;
        const W = Math.round(Number(width ?? p?.width)), H = Math.round(Number(height ?? p?.height));
        if (!M.validCanvasSize(W, H)) fail(M.CANVAS_SIZE_MESSAGE);
        if (mode === 'scale') { ed.commit(M.resizeCanvas(d, W, H, 'scale')); ed.fitView(); return done(t); }
        if (mode !== 'center') fail('mode must be center (photos that fill the canvas keep filling it, others stay centred) or scale (everything scales).');
        ed.resizeTo(W, H); return done(t);
      }
      if (action === 'crop') {
        let rect;
        if (ratio) { const r = M.CROP_RATIOS.find(c => c.id === ratio) || fail('ratio must be one of: ' + M.CROP_RATIOS.map(c => c.id).join(', ') + '.'); rect = M.cropRectForRatio(d, r.ratio === 'original' ? d.width / d.height : r.ratio); }
        else rect = {x: number(x ?? 0, 'x', 0, d.width), y: number(y ?? 0, 'y', 0, d.height), width: number(width, 'width', 1, d.width), height: number(height, 'height', 1, d.height)};
        ed.cancelCrop(); ed.commit(M.cropCanvas(d, rect)); ed.fitView(); return done(t);
      }
      if (action === 'background') return edit(t, {...d, backgroundGradient: null, background: background === null || background === 'transparent' ? null : color(background, 'background')});
      fail('action must be resize, crop or background.');
    },

    paint({tab, layer, strokes, size, color: paintColor, opacity, erase}) {
      const t = focus(tab), d = t.history.present;
      if (!Array.isArray(strokes) || !strokes.length || strokes.length > 200) fail('strokes must be a list of 1 to 200 strokes, each a list of [x, y] points in canvas pixels.');
      for (const stroke of strokes) if (!Array.isArray(stroke) || !stroke.length || stroke.length > 2000 || stroke.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite))) fail('Each stroke is a list of 1 to 2000 [x, y] points with numbers.');
      if (layer) { const target = layerOf(t, layer); if (target.type !== 'image' && target.type !== 'paint') fail('Paint on a photo or drawing layer, or leave layer out to paint on a new drawing layer.'); if (target.locked) fail(target.name + ' is locked.'); ed.select(target.id); }
      else if (erase) fail('Pass the layer to erase from.');
      else ed.select(null); // no raster layer selected: the brush makes a new drawing layer, like a click with nothing selected
      const before = t.history.present;
      ed.stroke({strokes, size: size != null ? number(size, 'size', 1, 400) : undefined, color: paintColor != null ? color(paintColor, 'color') : undefined, opacity: opacity != null ? number(opacity, 'opacity', 0.05, 1) : undefined, erase: !!erase});
      return done(t, {painted: t.history.present !== before && t.history.present !== d});
    },

    async removeBackground({tab, layer}) {
      const t = focus(tab), target = layerOf(t, layer);
      if (target.type !== 'image' && target.type !== 'paint') fail('Remove background works on photo layers.');
      if (target.locked) fail(target.name + ' is locked.');
      await ed.removeBackground(target.id);
      return done(t, {edited: target.id});
    },

    history({tab, action, steps = 1}) {
      const t = focus(tab), n = number(steps, 'steps', 1, 80);
      for (let i = 0; i < n; i++) { if (action === 'undo') { if (!t.history.canUndo) break; ed.undo(); } else if (action === 'redo') { if (!t.history.canRedo) break; ed.redo(); } else fail('action must be undo or redo.'); }
      return done(t);
    },

    async render({tab, format = 'image/png', quality = 0.92, scale = 1, preview = false, maxSide = 1024}) {
      const t = preview ? findTab(tab) : focus(tab), d = t.history.present;
      if (!M.EXPORT_FORMATS[format]) fail('format must be one of: ' + Object.keys(M.EXPORT_FORMATS).join(', ') + '.');
      const s = preview ? Math.min(1, number(maxSide, 'maxSide', 64, 2048) / Math.max(d.width, d.height)) : number(scale, 'scale', 0.05, 4);
      const bytes = await ed.renderBytes(t, {format: preview ? 'image/jpeg' : format, quality: number(quality, 'quality', 0.1, 1), scale: s, flatten: preview});
      return {bytes, name: M.exportName(d.name, format), width: Math.round(d.width * s), height: Math.round(d.height * s), transparent: !d.background, tab: d.id};
    },

    colors({tab, layer}) {
      const t = findTab(tab), d = t.history.present, target = layer ? layerOf(t, layer) : M.selectedLayer(d);
      const out = {designColors: M.designColors(d)};
      if (target && (target.type === 'image' || target.type === 'paint')) out.photoColors = {layer: target.id, colors: ed.colorMapFor(target).map(e => ({color: e.source, now: e.target, share: Math.round(e.population * 100) / 100}))};
      return out;
    },

    recolor({tab, layer, changes = [], reset = false, scope = 'layer'}) {
      const t = focus(tab);
      if (!Array.isArray(changes) || changes.length > 12) fail('changes must be a list of up to 12 {from, to} colours.');
      const pairs = changes.map(c => ({from: color(c?.from, 'from'), to: color(c?.to, 'to')}));
      if (scope === 'design') {
        if (!pairs.length) fail('Give at least one {from, to} change.');
        let next = t.history.present; for (const p of pairs) next = M.replaceDesignColor(next, p.from, p.to);
        if (next === t.history.present || JSON.stringify(next) === JSON.stringify(t.history.present)) fail('None of those colours is used by text, shapes or the background. Use photo_colors to see the design colours.');
        return edit(t, next);
      }
      if (scope !== 'layer') fail('scope must be layer or design.');
      const target = layerOf(t, layer);
      if (target.locked) fail(target.name + ' is locked.');
      if (target.type === 'text' || target.type === 'shape') {
        if (pairs.length !== 1) fail('Give one {from, to} change for a text or shape layer (from can be its current colour).');
        return edit(t, ed.patchLayer(t.history.present, target.id, target.type === 'text' ? {color: pairs[0].to} : {fill: pairs[0].to}));
      }
      if (reset) return edit(t, ed.patchLayer(t.history.present, target.id, {colorMap: []}));
      if (!pairs.length) fail('Give at least one {from, to} change, or reset true.');
      const map = ed.colorMapFor(target).map(e => ({source: e.source, target: e.target}));
      if (!map.length) fail('No colours were found in this layer.');
      const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
      for (const p of pairs) {
        const want = rgb(p.from); let best = map[0], bestDistance = Infinity;
        for (const entry of map) { const c = rgb(entry.source), dist = (c[0] - want[0]) ** 2 + (c[1] - want[1]) ** 2 + (c[2] - want[2]) ** 2; if (dist < bestDistance) { best = entry; bestDistance = dist; } }
        best.target = p.to;
      }
      return edit(t, ed.patchLayer(t.history.present, target.id, {colorMap: map}));
    },

    exported({tab}) { const t = findTab(tab); t.history.markSaved(); ed.refresh(); return summary(t); },

    pickColor({tab, x, y}) {
      const t = findTab(tab), d = t.history.present;
      return ed.pickAt(t, number(x, 'x', 0, d.width - 1), number(y, 'y', 0, d.height - 1));
    },

    ui({tool, panel, show, zoom}) {
      if (tool) { if (!['move', 'crop', 'brush', 'eraser', 'text', 'eyedropper', 'hand', 'zoom'].includes(tool)) fail('Unknown tool.'); if (!ed.doc() && !['hand', 'zoom'].includes(tool)) fail('Open a design first.'); ed.setTool(tool); }
      if (panel) { if (!['edit', 'adjust', 'filters', 'text', 'elements', 'resize', 'layers'].includes(panel)) fail('Unknown panel.'); ed.showPanel(panel, show !== false); }
      if (zoom != null) { if (zoom === 'fit') ed.fitView(); else ed.setZoom(number(zoom, 'zoom', 0.05, 32)); }
      return ed.ui();
    },

    brush({size, color: c, opacity}) {
      if (size != null) ed.brush.size = number(size, 'size', 1, 400);
      if (c != null) ed.brush.color = color(c, 'color');
      if (opacity != null) ed.brush.opacity = number(opacity, 'opacity', 0.05, 1);
      ed.brushChanged(); return {...ed.brush};
    },
  };
  return async (op, args) => { const run = ops[op]; if (!run) fail('Unknown Photoshoot command.'); ed.flush(); return run(args || {}); };
}

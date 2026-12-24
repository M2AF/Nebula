import {traceText} from './text-effects/trace.js';
import {extensions} from './paint/extensions.js';
import {elementLayer,vectorGeometry} from './paint/vector.js';
import {effectsPanel} from './text-effects/panel.js';
import {defaults as effectDefaults} from './text-effects/layout.js';
import {paintPanel} from './paint/panel.js';
import {validGradient, swatch, axis, moveHandle} from './paint/gradient.js';
// Margin Photoshoot editor: easy Canva-style panels on the left, Photoshop-style tools, layers and properties
// around a non-destructive canvas. Runs in Nebula's sandboxed frame; the host only supplies file dialogs,
// export, background removal and the theme. Opened standalone in a browser it falls back to browser file APIs.
import * as M from './model.js';
import {drawDocument, drawLayer, renderDocument, renderThumb, measureText, canvasToBlob, fontString} from './render.js';
import {loadSession, saveSession} from './store.js';
import {icon} from './icons.js';
import {createAgent} from './agent.js';
import {packProject, unpackProject, isProjectBytes, MPHOTO_EXT, MPHOTO_MIME} from './project.js';
import {detectPalette} from './recolor.js';

const $ = id => document.getElementById(id);
const els = {float: $('float-bar'), view: $('view'), viewport: $('viewport'), start: $('start'), tabs: $('tabs'), easy: $('easy'), easyBody: $('easy-body'), pro: $('pro'), props: $('props'), layers: $('layers'), options: $('options'), toast: $('toast'), textEdit: $('text-edit')};
const ctx = els.view.getContext('2d');
const measureCtx = document.createElement('canvas').getContext('2d');
const embedded = window.parent !== window;

// ----- State -----
const tabs = []; // {history, view:{zoom,x,y,fitted}}
let active = -1;
const assets = new Map(); // id -> {source, width, height, blob}
let tool = 'move', easyTab = 'edit';
const brush = {size: 30, opacity: 1, hardness: 100, color: '#5e18ea'};
let layerClipboard = null, compareHeld = false;
let cropState = null; // {rect, ratio, ratioId}
let gesture = null, liveBase = null, paint = null, editingText = null, guides = [], hoverId = null, pointer = null, spaceHeld = false;
let thumbCache = new Map();

const tab = () => tabs[active] || null;
const doc = () => tab()?.history.present || null;
const selected = () => M.selectedLayer(doc());
const isRaster = layer => !!layer && (layer.type === 'image' || layer.type === 'paint');
const sources = {get: id => (paint && paint.assetId === id ? paint.display : assets.get(id)?.source)};

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value; else if (key === 'html') el.innerHTML = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) el.append(child.nodeType ? child : document.createTextNode(String(child)));
  return el;
}
const iconButton = (name, label, onclick, attrs = {}) => h('button', {type: 'button', title: label, 'aria-label': label, html: icon(name), onclick, ...attrs});
const labelled = (name, label, onclick, attrs = {}) => { const b = h('button', {type: 'button', onclick, ...attrs, html: icon(name)}); b.append(label); return b; };

let toastTimer;
function toast(text, error = false) {
  els.toast.textContent = text; els.toast.classList.toggle('error', error); els.toast.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => els.toast.classList.remove('show'), error ? 5000 : 2600);
}
const message = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ----- Host bridge -----
const fontRequest=(action,payload={})=>request(action,{payload});
let panelCleanup=null,fontPreview=null;
async function prepareDocument(d) {
  for (const layer of d.layers) if (layer.type==='vector' && !extensions.elements?.validateVector(vectorGeometry(layer.vector))) {
    throw Error('The project contains an invalid or unavailable vector graphic.');
  }
  if (!extensions.fonts) return;
  const missing=await extensions.fonts.prepareFonts(d);
  if (missing?.length) toast('Missing fonts: '+missing.join(', ')+'. Showing fallback text.',true);
}
// A change of alphabet or weight can need another cached face. Keep the
// existing history entry, and ignore a late result after a tab switch or edit.
async function refreshFace(before,after) {
  if (!extensions.fonts || !after) return;
  const layer=M.selectedLayer(after);
  if (layer?.type!=='text') return;
  const previous=M.findLayer(before,layer.id);
  if (previous && ['text','font','weight','italic'].every(k=>previous[k]===layer[k])) return;
  try {
    const missing=await extensions.fonts.prepareFonts({layers:[layer]});
    if (doc()!==after || liveBase) return;
    if (missing?.length) {toast('Missing font: '+missing.join(', '),true);return;}
    const {width,height}=measureText(measureCtx,layer);
    if (width!==layer.width || height!==layer.height) {
      tab().history.replace(patchLayer(after,layer.id,{font:layer.font}));
      positionTextEditor();
      afterChange({structure:true});
    } else requestDraw();
  } catch (error) {if (doc()===after) toast(message(error),true);}
}
function mountFontPicker(root,layer) {
  const current=()=>root.isConnected && selected()?.id===layer.id && !selected().locked;
  const cancel=()=>{fontPreview=null;requestDraw();};
  const cleanup=extensions.fonts.mountFonts(root,{
    layer,request:fontRequest,cancel,
    preview:patch=>{
      if (!current()) return;
      fontPreview={base:doc(),next:patchSelected(patch)};
      requestDraw();
    },
    commit:patch=>{
      if (!current()) return;
      cancel();
      commit(patchSelected(patch));
    }
  });
  panelCleanup=()=>{cleanup?.();cancel();};
}
const pendingRequests = new Map(); let requestSeq = 0;
function post(data, transfer) { window.parent.postMessage({photoshoot: true, ...data}, '*', transfer); }
function request(action, payload = {}, transfer) {
  if (!embedded) return Promise.reject(Error('Unavailable outside Nebula.'));
  const id = String(++requestSeq);
  return new Promise((resolve, reject) => { pendingRequests.set(id, {resolve, reject}); post({type: 'request', id, action, ...payload}, transfer); });
}
window.addEventListener('message', event => {
  if (event.source !== window.parent || !event.data?.nebulaPhotoshoot) return;
  const data = event.data;
  if (data.type === 'reply') { const item = pendingRequests.get(data.id); if (!item) return; pendingRequests.delete(data.id); data.error ? item.reject(Error(data.error)) : item.resolve(data.value); }
  if (data.type === 'theme' && typeof data.css === 'string') { $('theme').textContent = data.css; requestDraw(); }
  if (data.type === 'expanded') { const button = $('ps-expand'); button.innerHTML = icon(data.value ? 'restore' : 'expand'); button.title = data.value ? 'Restore Photoshoot' : 'Expand Photoshoot'; button.setAttribute('aria-label', button.title); }
  if (data.type === 'standalone-drag' && data.enabled && !document.body.dataset.standaloneDrag) {
    document.body.dataset.standaloneDrag = '1';
    const hdr = document.querySelector('.ps-header');
    if (hdr) {
      let dragId = null;
      const interactive = 'button,input,select,textarea,a,[role="button"],[tabindex]';
      hdr.addEventListener('pointerdown', e => { if (e.button !== 0 || e.target.closest(interactive)) return; dragId = e.pointerId; try { hdr.setPointerCapture(dragId); } catch {} post({ type: 'window-drag', phase: 'start' }); });
      hdr.addEventListener('pointermove', e => { if (dragId !== e.pointerId) return; post({ type: 'window-drag', phase: 'move' }); });
      const endDrag = e => { if (dragId !== e.pointerId) return; try { hdr.releasePointerCapture(dragId); } catch {} dragId = null; post({ type: 'window-drag', phase: 'end' }); };
      hdr.addEventListener('pointerup', endDrag); hdr.addEventListener('pointercancel', endDrag);
      hdr.addEventListener('dblclick', e => { if (e.target.closest(interactive)) return; post({ type: 'window-drag', phase: 'toggle-maximize' }); });
    }
  }
  if (data.type === 'persist') void saveNow();
  if (data.type === 'open-project' && data.project) void openProjectBytes(data.project);
  if (data.type === 'agent' && typeof data.requestId === 'string') void (async () => {
    try { const value = await agent(data.op, data.args); post({type: 'agent-reply', requestId: data.requestId, value}, value?.bytes ? [value.bytes.buffer] : undefined); }
    catch (error) { post({type: 'agent-reply', requestId: data.requestId, error: message(error)}); }
  })();
});

// ----- Assets -----
async function assetFromBlob(blob) {
  let bitmap;
  try { bitmap = await createImageBitmap(blob, {imageOrientation: 'from-image'}); } catch { throw Error('The image could not be decoded. It may be damaged, unsupported, or too large for available memory.'); }
  if (!M.validCanvasSize(bitmap.width, bitmap.height)) { bitmap.close(); throw Error(M.CANVAS_SIZE_MESSAGE); }
  const id = M.newId('a'); assets.set(id, {source: bitmap, width: bitmap.width, height: bitmap.height, blob}); return id;
}
function assetFromCanvas(canvas) { const id = M.newId('a'); assets.set(id, {source: canvas, width: canvas.width, height: canvas.height}); return id; }
async function blobFor(id) {
  const asset = assets.get(id); if (!asset) return null;
  if (!asset.blob) {
    let canvas = asset.source;
    if (!(canvas instanceof HTMLCanvasElement)) { canvas = h('canvas', {width: asset.width, height: asset.height}); canvas.getContext('2d').drawImage(asset.source, 0, 0); }
    asset.blob = await canvasToBlob(canvas, 'image/png');
  }
  return asset.blob;
}
function releaseAssets() {
  const used = new Set(); for (const t of tabs) for (const id of t.history.assets()) used.add(id);
  for (const [id, asset] of assets) if (!used.has(id)) { asset.source.close?.(); assets.delete(id); thumbCache.delete(id); }
}

// ----- Documents and history -----
function newTab(document, {dirty = false} = {}) {
  const history = new M.History(document); if (dirty) history.saved = null;
  tabs.push({history, view: {zoom: 1, x: 0, y: 0, fitted: true}}); active = tabs.length - 1;
  fitView(); afterChange({structure: true});
}
function closeTab(index, {force = false} = {}) {
  const t = tabs[index]; if (!t) return;
  if (t.history.dirty && !force && !confirm(`Close “${t.history.present.name}” without exporting? Your edits to it will be discarded.`)) return;
  finishText(); cancelCrop();
  tabs.splice(index, 1); if (active >= tabs.length) active = tabs.length - 1; else if (index < active) active--;
  releaseAssets(); afterChange({structure: true});
}
function switchTab(index) { if (index === active || !tabs[index]) return; finishText(); cancelCrop(); active = index; if (tab().view.fitted) fitView(); afterChange({structure: true}); }

/** Push a finished change as one undo step. */
function commit(next) { if (!next || next === doc()) return; finishLive(); const before=doc(); tab().history.push(next); afterChange({structure: true}); void refreshFace(before,next); }
/** Preview a change during a drag or slider move; finishLive() turns the gesture into one undo step. */
function live(next) { if (!next) return; liveBase ??= doc(); tab().history.replace(next); requestDraw(); syncValues(); syncHeader(); }
function finishLive() {
  if (!liveBase || !tab()) { liveBase = null; return; }
  const final = doc(), base = liveBase; liveBase = null;
  if (final === base) return;
  tab().history.replace(base); tab().history.push(final); afterChange({structure: true}); void refreshFace(base,final);
}
/** Selecting is not an edit: it changes the present without an undo step or unsaved mark. */
function select(id) { if (!tab()) return; finishLive(); tab().history.replace({...doc(), selected: id}); afterChange({structure: true}); }
function undo() { if (!tab()) return; finishText(); finishLive(); cancelCrop(); tab().history.undo(); afterChange({structure: true}); }
function redo() { if (!tab()) return; finishText(); finishLive(); cancelCrop(); tab().history.redo(); afterChange({structure: true}); }

/** Patch the selected layer. Text layers keep their centre while their box follows the text. */
function patchLayer(d, id, patch) {
  const layer = M.findLayer(d, id); if (!layer) return d;
  if (layer.type === 'text' && ['text', 'size', 'font', 'weight', 'italic', 'lineHeight','effects','shadow'].some(key => key in patch)) {
    const next = {...layer, ...patch}, size = measureText(measureCtx, next), cx = layer.x + layer.width / 2, cy = layer.y + layer.height / 2;
    patch = {...patch, width: size.width, height: size.height, x: cx - size.width / 2, y: cy - size.height / 2};
    if ('text' in patch) patch.name = String(patch.text).split('\n')[0].slice(0, 32) || 'Text';
  }
  return M.updateLayer(d, id, patch);
}
const patchSelected = patch => { const layer = selected(); return layer ? patchLayer(doc(), layer.id, patch) : null; };

// ----- View -----
const dpr = () => window.devicePixelRatio || 1;
function stageSize() { return {width: els.viewport.clientWidth, height: els.viewport.clientHeight}; }
function fitView() {
  const t = tab(), d = doc(); if (!t || !d) return; const {width, height} = stageSize(); if (!width || !height) return;
  const pad = Math.min(48, width * 0.06), zoom = Math.max(0.01, Math.min((width - pad * 2) / d.width, (height - pad * 2) / d.height, 4));
  Object.assign(t.view, {zoom, x: (width - d.width * zoom) / 2, y: (height - d.height * zoom) / 2, fitted: true}); syncZoom(); requestDraw();
}
function setZoom(zoom, anchor) {
  const t = tab(); if (!t) return; const {width, height} = stageSize(); anchor ??= {x: width / 2, y: height / 2};
  zoom = Math.max(0.02, Math.min(32, zoom)); const v = t.view, docX = (anchor.x - v.x) / v.zoom, docY = (anchor.y - v.y) / v.zoom;
  Object.assign(v, {zoom, x: anchor.x - docX * zoom, y: anchor.y - docY * zoom, fitted: false}); syncZoom(); requestDraw(); positionTextEditor();
}
const ZOOM_STEPS = [0.05, 0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
function stepZoom(dir, anchor) { const z = tab()?.view.zoom || 1; const next = dir > 0 ? ZOOM_STEPS.find(s => s > z * 1.01) : [...ZOOM_STEPS].reverse().find(s => s < z / 1.01); setZoom(next ?? z, anchor); }
function syncZoom() { $('zoom-level').textContent = tab() ? Math.round(tab().view.zoom * 100) + '%' : '100%'; }
const toScreen = p => { const v = tab().view; return {x: p.x * v.zoom + v.x, y: p.y * v.zoom + v.y}; };
function toDoc(event) { const r = els.view.getBoundingClientRect(), v = tab().view; return {x: (event.clientX - r.left - v.x) / v.zoom, y: (event.clientY - r.top - v.y) / v.zoom}; }
function localPoint(event) { const r = els.view.getBoundingClientRect(); return {x: event.clientX - r.left, y: event.clientY - r.top}; }

// Scrollbars pan the same view as the hand tool and wheel; the canvas stays viewport-sized.
const panBars = {x: $('pan-x'), y: $('pan-y')};
let panBounds = null;
function syncPanBars() {
  const d = doc(), t = tab(), size = stageSize();
  if (!d || !t) { panBounds = null; for (const [axis, bar] of Object.entries(panBars)) { bar.inert = true; bar.firstElementChild.style[axis === 'x' ? 'width' : 'height'] = '1px'; } return; }
  const v = t.view, key = [d.id, d.width, d.height, v.zoom, size.width, size.height].join(':');
  if (panBounds?.key !== key) panBounds = {key};
  for (const [axis, bar] of Object.entries(panBars)) {
    const dimension = axis === 'x' ? 'width' : 'height', extent = size[dimension], image = d[dimension] * v.zoom;
    // Keep a viewport of breathing room on each side, including an image already dragged far away.
    const previous = panBounds[axis], min = Math.min(-image, v[axis], previous?.min ?? Infinity), max = Math.max(extent, v[axis], previous?.max ?? -Infinity);
    panBounds[axis] = {min, max}; bar.inert = false;
    bar.firstElementChild.style[dimension] = Math.ceil(extent + max - min) + 'px';
    const property = axis === 'x' ? 'scrollLeft' : 'scrollTop', offset = max - v[axis];
    if (Math.abs(bar[property] - offset) > 0.75) bar[property] = offset;
  }
}
for (const [axis, bar] of Object.entries(panBars)) bar.addEventListener('scroll', () => {
  const t = tab(), bounds = panBounds?.[axis]; if (!t || !bounds) return;
  const d = doc(), size = stageSize();
  if (panBounds.key !== [d.id, d.width, d.height, t.view.zoom, size.width, size.height].join(':')) { syncPanBars(); requestDraw(); return; }
  const offset = bar[axis === 'x' ? 'scrollLeft' : 'scrollTop'];
  // Ignore asynchronous scroll events from syncing/rounding the existing pan position.
  if (Math.abs(offset - (bounds.max - t.view[axis])) <= 0.75) return;
  t.view[axis] = bounds.max - offset; t.view.fitted = false;
  requestDraw(); positionTextEditor();
});

// ----- Drawing -----
let drawQueued = false;
function requestDraw() { if (!drawQueued) { drawQueued = true; requestAnimationFrame(() => { drawQueued = false; draw(); renderFloat(); }); } }
let checker;
function checkerPattern() {
  if (!checker) { const c = h('canvas', {width: 16, height: 16}), x = c.getContext('2d'); x.fillStyle = '#ffffff'; x.fillRect(0, 0, 16, 16); x.fillStyle = '#d9dce1'; x.fillRect(0, 0, 8, 8); x.fillRect(8, 8, 8, 8); checker = ctx.createPattern(c, 'repeat'); }
  return checker;
}
function draw(overlays = true) {
  syncPanBars();
  const {width, height} = stageSize(), ratio = dpr(), w = Math.round(width * ratio), hgt = Math.round(height * ratio);
  if (els.view.width !== w || els.view.height !== hgt) { els.view.width = w; els.view.height = hgt; }
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, hgt);
  const d = doc(); if (!d) return; const v = tab().view;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 22; ctx.shadowOffsetY = 4; ctx.fillStyle = checkerPattern();
  ctx.fillRect(v.x, v.y, d.width * v.zoom, d.height * v.zoom); ctx.restore();
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(ratio * v.zoom, 0, 0, ratio * v.zoom, ratio * v.x, ratio * v.y);
  const renderDoc = compareHeld ? {...d, layers: d.layers.map(l => (isRaster(l) ? {...l, adjust: M.DEFAULT_ADJUST, colorMap: []} : l))} : d;
  drawDocument(ctx, !compareHeld && fontPreview?.base===d ? fontPreview.next : renderDoc, sources, {scale: ratio * v.zoom, skip: editingText?.id});
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (overlays) { drawOverlays(d); gradientHandles(d,true); }
}

const HANDLE = 5, HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
function handlePoints(layer) {
  const [nw, ne, se, sw] = M.layerCorners(layer).map(toScreen), mid = (a, b) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});
  const n = mid(nw, ne), len = Math.hypot(ne.x - nw.x, ne.y - nw.y) || 1, up = {x: (ne.y - nw.y) / len, y: -(ne.x - nw.x) / len};
  return {nw, n, ne, e: mid(ne, se), se, s: mid(sw, se), sw, w: mid(nw, sw), rotate: {x: n.x + up.x * 26, y: n.y + up.y * 26}, corners: [nw, ne, se, sw]};
}
function strokePolygon(points, color, width = 1.5, dash) { ctx.save(); ctx.beginPath(); points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.lineWidth = width; ctx.strokeStyle = color; if (dash) ctx.setLineDash(dash); ctx.stroke(); ctx.restore(); }
function drawHandle(p, round = false) { ctx.beginPath(); round ? ctx.arc(p.x, p.y, HANDLE + 1, 0, Math.PI * 2) : ctx.rect(p.x - HANDLE, p.y - HANDLE, HANDLE * 2, HANDLE * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#5e18ea'; ctx.stroke(); }
function drawCropBar(p, angleRad) {
  ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(angleRad);
  ctx.beginPath(); ctx.roundRect(-10, -3.5, 20, 7, 3.5);
  ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#5e18ea'; ctx.stroke();
  ctx.restore();
}
function drawOverlays(d) {
  const purple = '#8f63ff';
  if (cropState) {
    const a = toScreen({x: cropState.rect.x, y: cropState.rect.y}), b = toScreen({x: cropState.rect.x + cropState.rect.width, y: cropState.rect.y + cropState.rect.height});
    const bnd = cropState.bounds || {x: 0, y: 0, width: d.width, height: d.height};
    const full = [toScreen({x: bnd.x, y: bnd.y}), toScreen({x: bnd.x + bnd.width, y: bnd.y + bnd.height})];
    ctx.save(); ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.beginPath(); ctx.rect(full[0].x, full[0].y, full[1].x - full[0].x, full[1].y - full[0].y); ctx.rect(a.x, b.y, b.x - a.x, a.y - b.y); ctx.fill('evenodd');
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y); ctx.globalAlpha = .45; ctx.lineWidth = 1; ctx.beginPath();
    for (const f of [1 / 3, 2 / 3]) { ctx.moveTo(a.x + (b.x - a.x) * f, a.y); ctx.lineTo(a.x + (b.x - a.x) * f, b.y); ctx.moveTo(a.x, a.y + (b.y - a.y) * f); ctx.lineTo(b.x, a.y + (b.y - a.y) * f); }
    ctx.stroke(); ctx.restore();
    for (const p of Object.values(cropHandles())) drawHandle(p);
    ctx.save(); ctx.font = '12px Inter, system-ui, sans-serif'; ctx.fillStyle = '#fff'; ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
    ctx.fillText(`${Math.round(cropState.rect.width)} × ${Math.round(cropState.rect.height)}`, a.x + 6, a.y + 16); ctx.restore();
    return;
  }
  const hover = hoverId && hoverId !== d.selected ? M.findLayer(d, hoverId) : null;
  if (hover && (tool === 'move' || tool === 'text')) strokePolygon(M.layerCorners(hover).map(toScreen), purple, 1);
  const layer = M.selectedLayer(d);
  if (layer && layer.visible && (tool === 'move' || tool === 'text') && !editingText) {
    if (layer.type === 'image' && gesture?.type === 'image-crop') {
      const fullCorners = M.layerCorners(M.uncroppedBox(layer)).map(toScreen);
      strokePolygon(fullCorners, 'rgba(255,255,255,.45)', 1, [4, 4]);
    }
    const hp = handlePoints(layer); strokePolygon(hp.corners, purple, 1.5);
    if (!layer.locked) {
      ctx.save(); ctx.beginPath(); ctx.moveTo(hp.n.x, hp.n.y); ctx.lineTo(hp.rotate.x, hp.rotate.y); ctx.strokeStyle = purple; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
      const rotRad = (layer.rotation || 0) * Math.PI / 180;
      for (const name of HANDLES) {
        if (layer.type === 'text' && name.length === 1) continue;
        if (layer.type === 'image') {
          if (name.length === 1) drawCropBar(hp[name], rotRad + (name === 'e' || name === 'w' ? Math.PI / 2 : 0));
          else drawHandle(hp[name], true);
        } else drawHandle(hp[name]);
      }
      drawHandle(hp.rotate, true);
      if (layer.type === 'image' && gesture?.type === 'image-crop') {
        const tl = hp.nw;
        ctx.save(); ctx.font = '12px Inter, system-ui, sans-serif'; ctx.fillStyle = '#fff'; ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
        ctx.fillText(`${Math.round(layer.width)} × ${Math.round(layer.height)}`, tl.x + 6, tl.y - 8); ctx.restore();
      }
    }
  } else if (layer && layer.visible && (tool === 'brush' || tool === 'eraser') && isRaster(layer)) strokePolygon(M.layerCorners(layer).map(toScreen), purple, 1, [4, 4]);
  if (guides.length) {
    ctx.save(); ctx.strokeStyle = '#ff3d9a'; ctx.lineWidth = 1; ctx.setLineDash([5, 4]); ctx.beginPath();
    for (const g of guides) { if (g.axis === 'x') { const p = toScreen({x: g.at, y: 0}), q = toScreen({x: g.at, y: d.height}); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); } else { const p = toScreen({x: 0, y: g.at}), q = toScreen({x: d.width, y: g.at}); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); } }
    ctx.stroke(); ctx.restore();
  }
  if (pointer && (tool === 'brush' || tool === 'eraser') && !spaceHeld) {
    const r = Math.max(1.5, brush.size / 2 * tab().view.zoom);
    ctx.save(); ctx.beginPath(); ctx.arc(pointer.x, pointer.y, r, 0, Math.PI * 2); ctx.lineWidth = 1; ctx.strokeStyle = '#000'; ctx.stroke(); ctx.beginPath(); ctx.arc(pointer.x, pointer.y, r + 1, 0, Math.PI * 2); ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.restore();
  }
}

// ----- Pointer interaction -----
function hitHandle(layer, p) {
  if (!layer || layer.locked || !layer.visible) return null; const hp = handlePoints(layer);
  if (Math.hypot(hp.rotate.x - p.x, hp.rotate.y - p.y) <= HANDLE + 4) return 'rotate';
  for (const name of HANDLES) {
    if (layer.type === 'text' && name.length === 1) continue;
    const slop = layer.type === 'image' && name.length === 1 ? HANDLE + 7 : HANDLE + 3;
    if (Math.abs(hp[name].x - p.x) <= slop && Math.abs(hp[name].y - p.y) <= slop) return name;
  }
  return null;
}
function cropHandles() {
  const r = cropState.rect, a = toScreen({x: r.x, y: r.y}), b = toScreen({x: r.x + r.width, y: r.y + r.height}), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  return {nw: a, n: {x: mx, y: a.y}, ne: {x: b.x, y: a.y}, e: {x: b.x, y: my}, se: b, s: {x: mx, y: b.y}, sw: {x: a.x, y: b.y}, w: {x: a.x, y: my}};
}
function snapMove(d, layer, x, y) {
  guides = []; const t = 6 / tab().view.zoom, w = layer.width, hgt = layer.height;
  const xTargets = [0, d.width / 2, d.width], yTargets = [0, d.height / 2, d.height];
  // Layer-to-layer smart snapping against all visible sibling layers.
  for (const other of d.layers) {
    if (other.id === layer.id || !other.visible) continue;
    xTargets.push(other.x, other.x + other.width / 2, other.x + other.width);
    yTargets.push(other.y, other.y + other.height / 2, other.y + other.height);
  }
  const xOffsets = [0, w / 2, w], yOffsets = [0, hgt / 2, hgt];
  let bestX = null;
  for (const target of xTargets) for (const offset of xOffsets) {
    const dist = Math.abs(x + offset - target);
    if (dist < t && (!bestX || dist < bestX.dist)) bestX = {dist, target, offset};
  }
  if (bestX) { x = bestX.target - bestX.offset; guides.push({axis: 'x', at: bestX.target}); }
  let bestY = null;
  for (const target of yTargets) for (const offset of yOffsets) {
    const dist = Math.abs(y + offset - target);
    if (dist < t && (!bestY || dist < bestY.dist)) bestY = {dist, target, offset};
  }
  if (bestY) { y = bestY.target - bestY.offset; guides.push({axis: 'y', at: bestY.target}); }
  return {x, y};
}

els.view.addEventListener('pointerdown', event => {
  const d = doc(); if (!d || event.button > 1) return;
  els.view.setPointerCapture(event.pointerId); finishText();
  const p = toDoc(event), screen = localPoint(event);
  if (samplePaint) {
    const fn=samplePaint;samplePaint=null;
    const pixel=pickAt(tab(),p.x,p.y);
    if (pixel.alpha) fn(pixel.color); else toast('No colour here.');
    return;
  }
  const handles=gradientHandles(d,false);
  if (handles) for (const handle of ['center','end']) {
    const pt=handles[handle];
    if (Math.hypot(pt.x-screen.x,pt.y-screen.y)<10) {
      gesture={type:'gradient',handle,...handles};
      return;
    }
  }
  if (event.button === 1 || spaceHeld || tool === 'hand') { gesture = {type: 'pan', start: screen, view: {...tab().view}}; els.viewport.classList.add('dragging'); return; }
  if (tool === 'zoom') { stepZoom(event.altKey ? -1 : 1, screen); return; }
  if (tool === 'eyedropper') { pickColor(event); return; }
  if (tool === 'crop') { startCropGesture(p, screen); return; }
  if (tool === 'brush' || tool === 'eraser') { startPaint(p); return; }
  if (tool === 'text') {
    const hit = M.layerAt(d, p);
    if (hit?.type === 'text') { select(hit.id); startTextEdit(hit.id); return; }
    addText('body', p); return;
  }
  // Move tool
  const current = M.selectedLayer(d), handle = hitHandle(current, screen);
  if (handle) {
    const type = handle === 'rotate' ? 'rotate' : (current.type === 'image' && handle.length === 1) ? 'image-crop' : 'resize';
    gesture = {type, handle, start: p, layer: {...current, ...(current.crop ? {crop: {...current.crop}} : {})}};
    return;
  }
  const hit = M.layerAt(d, p);
  if (!hit) { if (d.selected) select(null); return; }
  if (hit.id !== d.selected) select(hit.id);
  if (event.detail === 2 && hit.type === 'text') { startTextEdit(hit.id); return; }
  if (!hit.locked) gesture = {type: 'move', start: p, layer: {...hit}};
});
els.view.addEventListener('pointermove', event => {
  const d = doc(); pointer = localPoint(event);
  if (!d) return;
  if (!gesture) {
    if (tool === 'move' || tool === 'text') { const hit = M.layerAt(d, toDoc(event))?.id || null; if (hit !== hoverId) { hoverId = hit; requestDraw(); } }
    if (tool === 'brush' || tool === 'eraser') requestDraw();
    updateCursor(event); return;
  }
  const p = toDoc(event);
  if (gesture.type==='gradient') {
    const {layer,target,handle,box}=gesture;
    const pt=layer?M.toLayerLocal(layer,p):p;
    const g=moveHandle(target.g,handle,box.flipX?box.width-pt.x:pt.x,box.flipY?box.height-pt.y:pt.y,box.width,box.height);
    live(changePaint(liveBase||d,layer,target,target.item[target.key],g));
    return;
  }
  if (gesture.type === 'pan') { const v = tab().view; v.x = gesture.view.x + pointer.x - gesture.start.x; v.y = gesture.view.y + pointer.y - gesture.start.y; v.fitted = false; requestDraw(); positionTextEditor(); return; }
  if (gesture.type === 'paint') { continuePaint(p); return; }
  if (gesture.type.startsWith('crop')) { continueCropGesture(p); return; }
  const start = gesture.layer, dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
  if (gesture.type === 'move') { const snapped = event.altKey ? (guides = [], {x: start.x + dx, y: start.y + dy}) : snapMove(d, start, start.x + dx, start.y + dy); live(M.updateLayer(liveBase || d, start.id, snapped)); }
  if (gesture.type === 'image-crop') {
    live(M.updateLayer(liveBase || d, start.id, M.cropFromHandle(start, gesture.handle, dx, dy)));
  }
  if (gesture.type === 'resize') {
    const box = M.resizeFromHandle(start, gesture.handle, dx, dy, {free: event.shiftKey && start.type !== 'image'}), patch = {...box};
    if (start.type === 'text') { patch.size = Math.max(4, start.size * box.width / start.width);
      const bounds=measureText(measureCtx,{...start,size:patch.size});
      patch.x+=(box.width-bounds.width)/2; patch.y+=(box.height-bounds.height)/2;
      Object.assign(patch,bounds); }
    live(M.updateLayer(liveBase || d, start.id, patch));
  }
  if (gesture.type === 'rotate') live(M.updateLayer(liveBase || d, start.id, {rotation: M.rotationTo(start, p, event.shiftKey)}));
});
function endGesture() {
  if (!gesture) return; const type = gesture.type; gesture = null; guides = []; els.viewport.classList.remove('dragging');
  if (type === 'paint') endPaint(); else if (type.startsWith('crop')) requestDraw(); else if (type !== 'pan') finishLive(); else requestDraw();
}
els.view.addEventListener('pointerup', endGesture);
els.view.addEventListener('pointercancel', endGesture);
els.view.addEventListener('pointerleave', () => { pointer = null; if (hoverId) { hoverId = null; } requestDraw(); });
els.view.addEventListener('dblclick', event => { const d = doc(); if (!d || tool !== 'move') return; const hit = M.layerAt(d, toDoc(event)); if (hit?.type === 'text') startTextEdit(hit.id); });
function updateCursor(event) {
  if (tool !== 'move' || !doc()) { els.view.style.cursor = ''; return; }
  const handle = hitHandle(selected(), localPoint(event));
  els.view.style.cursor = handle === 'rotate' ? 'grab' : handle ? ({n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize'}[handle]) : hoverId ? 'move' : '';
}
els.view.addEventListener('wheel', event => {
  if (!tab()) return; event.preventDefault();
  if (event.ctrlKey || event.metaKey) { setZoom(tab().view.zoom * Math.exp(-event.deltaY * 0.0018), localPoint(event)); return; }
  const v = tab().view; v.x -= event.shiftKey ? event.deltaY : event.deltaX; v.y -= event.shiftKey ? 0 : event.deltaY; v.fitted = false; requestDraw(); positionTextEditor();
}, {passive: false});

// ----- Crop tool -----
function startCrop(ratioId = cropState?.ratioId || 'free', forcedMode) {
  const d = doc(); if (!d) return; const preset = M.CROP_RATIOS.find(r => r.id === ratioId) || M.CROP_RATIOS[0];
  const layer = M.selectedLayer(d);
  const canImage = layer?.type === 'image' && !layer.locked;
  const mode = forcedMode ? (forcedMode === 'image' && canImage ? 'image' : 'canvas') : (canImage ? 'image' : 'canvas');
  const bounds = mode === 'image' ? M.uncroppedBox(layer) : {x: 0, y: 0, width: d.width, height: d.height};
  const ratio = preset.ratio === 'original' ? bounds.width / bounds.height : preset.ratio;
  let rect;
  if (mode === 'image' && !ratio) {
    rect = {x: layer.x, y: layer.y, width: layer.width, height: layer.height};
  } else {
    const local = M.cropRectForRatio({width: bounds.width, height: bounds.height}, ratio);
    rect = {x: bounds.x + local.x, y: bounds.y + local.y, width: local.width, height: local.height};
  }
  cropState = {mode, layerId: mode === 'image' ? layer.id : null, bounds, ratioId: preset.id, ratio, rect};
  renderOptions(); requestDraw();
}
function cancelCrop() { if (!cropState) return; cropState = null; if (tool === 'crop') setTool('move'); requestDraw(); }
function applyCrop() {
  const d = doc(); if (!d || !cropState) return; const r = cropState.rect;
  if (cropState.mode === 'image' && cropState.layerId) {
    const id = cropState.layerId;
    cropState = null; commit(M.cropImageLayer(d, id, r)); setTool('move');
    const updated = M.findLayer(doc(), id);
    toast('Cropped image to ' + Math.round(updated?.width || r.width) + ' × ' + Math.round(updated?.height || r.height));
    return;
  }
  if (Math.round(r.width) === d.width && Math.round(r.height) === d.height && Math.round(r.x) === 0 && Math.round(r.y) === 0) { cancelCrop(); return; }
  cropState = null; commit(M.cropCanvas(d, r)); setTool('move'); fitView(); toast('Cropped canvas to ' + doc().width + ' × ' + doc().height);
}
function startCropGesture(p, screen) {
  if (!cropState) startCrop();
  const handles = cropHandles(); for (const [name, q] of Object.entries(handles)) if (Math.abs(q.x - screen.x) <= HANDLE + 4 && Math.abs(q.y - screen.y) <= HANDLE + 4) { gesture = {type: 'crop-resize', handle: name, start: p, rect: {...cropState.rect}}; return; }
  const r = cropState.rect;
  if (p.x >= r.x && p.y >= r.y && p.x <= r.x + r.width && p.y <= r.y + r.height) gesture = {type: 'crop-move', start: p, rect: {...r}};
  else gesture = {type: 'crop-new', start: p};
}
function continueCropGesture(p) {
  const d = doc(), ratio = cropState.ratio, b = cropState.bounds || {x: 0, y: 0, width: d.width, height: d.height};
  const minX = b.x, minY = b.y, maxX = b.x + b.width, maxY = b.y + b.height;
  if (gesture.type === 'crop-move') {
    const r = gesture.rect;
    cropState.rect = {...r, x: Math.max(minX, Math.min(maxX - r.width, r.x + p.x - gesture.start.x)), y: Math.max(minY, Math.min(maxY - r.height, r.y + p.y - gesture.start.y))};
  } else if (gesture.type === 'crop-new') {
    const s = gesture.start;
    const local = M.constrainCropRect({width: b.width, height: b.height}, {x: s.x - minX, y: s.y - minY, width: p.x - s.x, height: p.y - s.y}, ratio);
    cropState.rect = {x: minX + local.x, y: minY + local.y, width: local.width, height: local.height};
  } else {
    const r = gesture.rect, hd = gesture.handle; let left = r.x, top = r.y, right = r.x + r.width, bottom = r.y + r.height;
    if (hd.includes('w')) left = p.x; if (hd.includes('e')) right = p.x; if (hd.includes('n')) top = p.y; if (hd.includes('s')) bottom = p.y;
    left = Math.max(minX, Math.min(left, right - 1)); top = Math.max(minY, Math.min(top, bottom - 1)); right = Math.min(maxX, Math.max(right, left + 1)); bottom = Math.min(maxY, Math.max(bottom, top + 1));
    let next = {x: left, y: top, width: right - left, height: bottom - top};
    if (ratio) {
      if (hd === 'n' || hd === 's') next.width = next.height * ratio; else next.height = next.width / ratio;
      if (hd.includes('w')) next.x = right - next.width; if (hd.includes('n')) next.y = bottom - next.height;
      if (next.x < minX || next.y < minY || next.x + next.width > maxX || next.y + next.height > maxY) next = {...cropState.rect};
    }
    cropState.rect = next;
  }
  requestDraw();
}

// ----- Brush and eraser -----
function startPaint(p) {
  let d = doc(), layer = M.selectedLayer(d);
  const usable = isRaster(layer) && layer.visible && !layer.locked;
  if (tool === 'eraser' && !usable) { toast(layer?.locked ? 'This layer is locked.' : 'Select a photo or drawing layer to erase.'); return; }
  liveBase ??= d;
  if (!usable) {
    const canvas = h('canvas', {width: d.width, height: d.height}), asset = assetFromCanvas(canvas);
    layer = M.paintLayer({asset, width: d.width, height: d.height});
    d = M.addLayer(d, layer); tab().history.replace(d);
  }
  const source = assets.get(layer.asset).source, width = layer.sourceWidth, height = layer.sourceHeight;
  const orig = h('canvas', {width, height}); orig.getContext('2d').drawImage(source, 0, 0);
  const stroke = h('canvas', {width, height}), display = h('canvas', {width, height});
  paint = {layerId: layer.id, assetId: layer.asset, orig, stroke, display, last: null, erase: tool === 'eraser', dirty: true};
  gesture = {type: 'paint'}; continuePaint(p);
}
function continuePaint(p) {
  const layer = M.findLayer(doc(), paint.layerId); if (!layer) return;
  const q = M.docToSource(layer, p), s = paint.stroke.getContext('2d'), width = Math.max(0.5, brush.size * q.scale);
  const softness = Math.max(0, 100 - (brush.hardness ?? 100)) / 100;
  s.lineCap = s.lineJoin = 'round'; s.strokeStyle = s.fillStyle = paint.erase ? '#000' : brush.color; s.lineWidth = width * (1 - softness * 0.45);
  s.shadowColor = softness > 0 ? (paint.erase ? '#000' : brush.color) : 'transparent';
  s.shadowBlur = softness > 0 ? width * softness * 0.65 : 0;
  if (!paint.last) { s.beginPath(); s.arc(q.x, q.y, width / 2, 0, Math.PI * 2); s.fill(); }
  else { s.beginPath(); s.moveTo(paint.last.x, paint.last.y); s.lineTo(q.x, q.y); s.stroke(); }
  paint.last = q;
  const dctx = paint.display.getContext('2d'); dctx.globalCompositeOperation = 'source-over'; dctx.globalAlpha = 1; dctx.clearRect(0, 0, paint.display.width, paint.display.height);
  dctx.drawImage(paint.orig, 0, 0); dctx.globalAlpha = brush.opacity; dctx.globalCompositeOperation = paint.erase ? 'destination-out' : 'source-over'; dctx.drawImage(paint.stroke, 0, 0);
  dctx.globalAlpha = 1; dctx.globalCompositeOperation = 'source-over';
  requestDraw();
}
function endPaint() {
  if (!paint) return; const done = paint; paint = null;
  const id = assetFromCanvas(done.display);
  tab().history.replace(M.updateLayer(doc(), done.layerId, {asset: id}));
  finishLive(); releaseAssets();
}

// ----- Eyedropper -----
function pickColor(event) {
  draw(false); const r = dpr(), p = localPoint(event);
  const [red, green, blue, alpha] = ctx.getImageData(Math.round(p.x * r), Math.round(p.y * r), 1, 1).data; requestDraw();
  if (!alpha) { toast('No colour here.'); return; }
  const hex = '#' + [red, green, blue].map(v => v.toString(16).padStart(2, '0')).join('');
  brush.color = hex; const layer = selected();
  if (layer?.type === 'text') commit(patchLayer(doc(), layer.id, {color: hex})); else if (layer?.type === 'shape') commit(patchLayer(doc(), layer.id, {fill: hex}));
  renderOptions(); toast('Picked ' + hex + (layer && ['text', 'shape'].includes(layer.type) ? ' and applied it to the selected layer' : ' for the brush'));
}

// ----- Text -----
function textDefaults(d) { const light = d.background && /^#(f|e|d)/i.test(d.background); return {color: light ? '#111111' : '#ffffff', shadow: !light}; }
function addText(kind, at) {
  const d = doc(); if (!d) return; const base = Math.min(d.width, d.height);
  const presets = {heading: {text: 'Add a heading', size: Math.round(base * 0.1), weight: 800}, subheading: {text: 'Add a subheading', size: Math.round(base * 0.06), weight: 600}, body: {text: 'Add a little bit of body text', size: Math.round(base * 0.04), weight: 400}};
  const preset = presets[kind] || presets.body, layer = M.textLayer({...preset, ...textDefaults(d)});
  const size = measureText(measureCtx, layer); const center = at || {x: d.width / 2, y: d.height / 2};
  Object.assign(layer, size, {x: center.x - size.width / 2, y: center.y - size.height / 2});
  commit(M.addLayer(d, layer)); if (tool !== 'text') setTool('move'); startTextEdit(layer.id, true);
}
function startTextEdit(id, selectAll = false) {
  const layer = M.findLayer(doc(), id); if (!layer || layer.locked) return;
  editingText = {id}; liveBase ??= doc(); const ta = els.textEdit; ta.value = layer.text; ta.hidden = false; positionTextEditor(); ta.focus(); if (selectAll) ta.select(); requestDraw();
}
function positionTextEditor() {
  if (!editingText || !tab()) return; const layer = M.findLayer(doc(), editingText.id); if (!layer) return;
  const v = tab().view, ta = els.textEdit, pad = layer.size * 0.15;
  Object.assign(ta.style, {left: (layer.x * v.zoom + v.x) + 'px', top: (layer.y * v.zoom + v.y) + 'px', width: Math.max(40, layer.width * v.zoom) + 'px', height: Math.max(20, layer.height * v.zoom) + 'px',
    font: fontString(layer, layer.size * v.zoom), letterSpacing: ((layer.effects?.tracking||0)*layer.size*v.zoom/100)+'px', lineHeight: layer.lineHeight, color: layer.color, textAlign: layer.align, padding: (pad * v.zoom) + 'px', transform: `rotate(${layer.rotation}deg)`, transformOrigin: 'center'});
}
els.textEdit.addEventListener('input', () => { if (!editingText) return; live(patchLayer(doc(), editingText.id, {text: els.textEdit.value})); positionTextEditor(); });
els.textEdit.addEventListener('keydown', event => { if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) { event.preventDefault(); finishText(); } event.stopPropagation(); });
els.textEdit.addEventListener('blur', () => finishText());
function finishText() {
  if (!editingText) return; const id = editingText.id; editingText = null; els.textEdit.hidden = true;
  const layer = M.findLayer(doc(), id);
  if (layer && !layer.text.trim()) tab().history.replace(M.removeLayer(doc(), id));
  finishLive(); afterChange({structure: true});
}

// ----- Tools -----
function setTool(name) {
  if (name !== 'crop' && cropState) cropState = null;
  if (name !== 'text') finishText();
  tool = name; els.viewport.dataset.tool = name;
  for (const button of document.querySelectorAll('[data-tool]')) button.setAttribute('aria-pressed', String(button.dataset.tool === name));
  if (name === 'crop' && doc()) startCrop(); else renderOptions();
  els.view.style.cursor = ''; requestDraw(); savePrefs();
}

function renderOptions() {
  const o = els.options; o.replaceChildren();
  const hint = text => h('span', {class: 'hint'}, text);
  if (tool === 'brush' || tool === 'eraser') {
    const size = h('input', {type: 'range', min: 1, max: 400, value: brush.size, 'aria-label': 'Brush size', oninput: e => { brush.size = Number(e.target.value); sizeOut.textContent = brush.size + ' px'; requestDraw(); }, onchange: savePrefs});
    const sizeOut = h('output', {}, brush.size + ' px');
    const opacity = h('input', {type: 'range', min: 5, max: 100, value: Math.round(brush.opacity * 100), 'aria-label': 'Brush opacity', oninput: e => { brush.opacity = Number(e.target.value) / 100; opOut.textContent = Math.round(brush.opacity * 100) + '%'; }, onchange: savePrefs});
    const opOut = h('output', {}, Math.round(brush.opacity * 100) + '%');
    const hardness = h('input', {type: 'range', min: 0, max: 100, value: brush.hardness ?? 100, 'aria-label': 'Brush hardness', oninput: e => { brush.hardness = Number(e.target.value); hardOut.textContent = brush.hardness + '%'; }, onchange: savePrefs});
    const hardOut = h('output', {}, (brush.hardness ?? 100) + '%');
    o.append(h('label', {}, 'Size', size, sizeOut), h('label', {}, 'Hardness', hardness, hardOut), h('label', {}, 'Opacity', opacity, opOut));
    if (tool === 'brush') o.append(h('label', {}, 'Colour', solidButton('Brush colour',brush.color,value=>{brush.color=value;savePrefs();renderOptions();},true)));
    o.append(h('span', {class: 'grow'}), hint(tool === 'brush' ? 'Paints on the selected photo or drawing layer, or a new drawing layer. [ and ] change size.' : 'Erases from the selected photo or drawing layer.'));
  } else if (tool === 'crop') {
    const layer = selected(), canImage = layer?.type === 'image' && !layer.locked;
    if (canImage) {
      const target = h('div', {class: 'chips', role: 'group', 'aria-label': 'Crop target'}, [
        h('button', {type: 'button', 'aria-pressed': String(cropState?.mode !== 'canvas'), onclick: () => startCrop(cropState?.ratioId || 'free', 'image')}, 'Image'),
        h('button', {type: 'button', 'aria-pressed': String(cropState?.mode === 'canvas'), onclick: () => startCrop(cropState?.ratioId || 'free', 'canvas')}, 'Canvas')
      ]);
      o.append(target);
    }
    const chips = h('div', {class: 'chips', role: 'group', 'aria-label': 'Aspect ratio'}, M.CROP_RATIOS.map(r => h('button', {type: 'button', 'aria-pressed': String(cropState?.ratioId === r.id), onclick: () => startCrop(r.id, cropState?.mode)}, r.name)));
    const hasCrop = canImage && layer.crop && Object.values(layer.crop).some(v => v > 0.001);
    o.append(chips, h('span', {class: 'grow'}), ...(hasCrop ? [h('button', {type: 'button', onclick: () => { commit(M.resetImageCrop(doc(), layer.id)); startCrop('free', 'image'); toast('Crop reset'); }}, 'Reset crop')] : []), h('button', {type: 'button', onclick: cancelCrop}, 'Cancel'), labelled('check', 'Apply crop', applyCrop, {class: 'primary'}));
  } else if (tool === 'text') o.append(hint('Click the canvas to add text, or click existing text to edit it. Ctrl+Enter or Esc finishes.'));
  else if (tool === 'eyedropper') o.append(hint('Click to pick a colour. It goes to the selected text or shape, or to the brush.'));
  else if (tool === 'hand') o.append(hint('Drag to move around. Hold Space with any tool for the hand.'));
  else if (tool === 'zoom') o.append(hint('Click to zoom in, Alt-click to zoom out. Ctrl + mouse wheel zooms anywhere.'));
  else {
    const layer = selected();
    if (layer) {
      const hasCrop = layer.type === 'image' && layer.crop && Object.values(layer.crop).some(v => v > 0.001);
      o.append(
        h('span', {class: 'hint'}, layer.type === 'image' ? `${layer.name} · corners scale, side bars crop` : layer.name),
        h('span', {class: 'grow'}),
        ...(hasCrop ? [h('button', {type: 'button', onclick: () => { commit(M.resetImageCrop(doc(), layer.id)); toast('Crop reset'); }}, 'Reset crop')] : []),
        ...['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'].map(w => iconButton('align-' + w, 'Align ' + ({hcenter: 'centre', vcenter: 'middle'}[w] || w), () => commit(M.alignLayer(doc(), layer.id, w)), {class: 'icon'}))
      );
    } else o.append(hint(doc() ? 'Click a layer to select it. Drag to move, corners to scale, side bars on photos to crop, round handle to rotate.' : 'Open a photo or start a blank design.'));
  }
}

// ----- Easy panel (Canva-style) -----
let easyKey = '';
function setEasyTab(name) { easyTab = name; for (const b of document.querySelectorAll('[data-easy]')) b.setAttribute('aria-selected', String(b.dataset.easy === name)); easyKey = ''; renderEasy(); savePrefs(); }
function slider(label, bind, min, max, {kind = 'num', step = 1, suffix = ''} = {}) {
  return h('label', {class: 'slider'}, h('span', {}, label), h('output', {dataset: {out: bind, suffix}}), h('input', {type: 'range', min, max, step, dataset: {bind, kind}, 'aria-label': label}));
}
function needLayer(text = 'Select a layer on the canvas, or add something from the other tabs.') { return h('p', {class: 'hint'}, text); }
function renderEasy(force = false) {
  const d = doc(), layer = selected(), key = [easyTab, JSON.stringify([d?.backgroundGradient,layer?.colorGradient,layer?.fillGradient,layer?.strokeGradient,layer?.vector?.paths,layer?.effects,layer?.textureAsset]), d?.id, layer?.id, layer?.type, layer?.asset, layer?.locked,layer?.font,layer?.text,d?.width, d?.height, d?.background, layer?.filter, layer?.weight, layer?.italic, layer?.shadow, layer?.align, layer?.color, layer?.fill, layer?.flipX, layer && M.adjustIsDefault(layer.adjust || {}), easyTab === 'color' ? JSON.stringify([layer?.colorMap, layer?.stroke, d && M.designColors(d)]) : ''].join('|');
  if (!force && key === easyKey) { syncValues(); return; } easyKey = key;
  panelCleanup?.();panelCleanup=null;
  samplePaint = null;
  const body = els.easyBody;
  const focus = body.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
  body.replaceChildren();
  if (!d) { body.append(h('p', {class: 'hint'}, 'Open a photo or start a blank design to begin.'), labelled('image', 'Open a photo', openPhotos, {class: 'primary'})); return; }
  const builders = {color: easyColor, edit: easyEdit, adjust: easyAdjust, filters: easyFilters, text: easyText, elements: easyElements, resize: easyResize};
  builders[easyTab]?.(body, d, layer); syncValues();
  if (focus) body.querySelector('[aria-label="'+CSS.escape(focus)+'"]')?.focus({preventScroll:true});
}
function easyEdit(body, d, layer) {
  const raster = isRaster(layer), none = !layer;
  body.append(h('h3', {}, 'Quick edits'), h('div', {class: 'big-actions'},
    labelled('wand', 'Auto enhance', () => {
      const src = assets.get(layer.asset)?.source;
      let delta = M.AUTO_ENHANCE;
      if (src) {
        const c = document.createElement('canvas'); c.width = 160; c.height = Math.max(1, Math.round(160 * src.height / src.width));
        const g = c.getContext('2d', {willReadFrequently: true}); g.drawImage(src, 0, 0, c.width, c.height);
        delta = M.computeAutoEnhance(g.getImageData(0, 0, c.width, c.height).data);
      }
      const a = layer.adjust;
      commit(patchLayer(d, layer.id, {adjust: {brightness: a.brightness + delta.brightness, contrast: a.contrast + delta.contrast, saturation: a.saturation + delta.saturation}, filter: null}));
      toast('Histogram-balanced. Fine-tune it in Adjust.');
    }, {disabled: !raster, class: 'accent'}),
    labelled('cutout', 'Remove background', removeBackground, {disabled: !raster || !embedded, class: 'accent', title: embedded ? 'Remove the background on this computer' : 'Available inside Nebula'}),
    labelled('rotate-left', 'Rotate left', () => commit(M.rotateQuarter(d, layer.id, -1)), {disabled: none}),
    labelled('rotate-right', 'Rotate right', () => commit(M.rotateQuarter(d, layer.id, 1)), {disabled: none}),
    labelled('flip-h', 'Flip horizontal', () => commit(patchLayer(d, layer.id, {flipX: !layer.flipX})), {disabled: none}),
    labelled('flip-v', 'Flip vertical', () => commit(patchLayer(d, layer.id, {flipY: !layer.flipY})), {disabled: none}),
    labelled('fit', 'Fit to canvas', () => commit(M.fitLayer(d, layer.id, 'fit')), {disabled: none}),
    labelled('palette', 'Smart colour', openColor, {disabled: none}),
    labelled('fill', 'Fill canvas', () => commit(M.fitLayer(d, layer.id, 'fill')), {disabled: none}),
    labelled('crop', 'Crop', () => setTool('crop')),
    labelled('reset', 'Reset edits', () => commit(patchLayer(d, layer.id, {adjust: {...M.DEFAULT_ADJUST}, filter: 'original', crop: {...M.DEFAULT_CROP}, flipX: false, flipY: false, opacity: 1, blend: 'normal'})), {disabled: none}),
    labelled('image', 'Add a photo', () => openPhotos({asLayer: true}), {class: 'wide'})));
  body.append(h('h3', {}, 'Position'), h('div', {class: 'icon-row'},
    ...['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'].map(w => iconButton('align-' + w, 'Align ' + ({hcenter: 'centre', vcenter: 'middle'}[w] || w), () => commit(M.alignLayer(d, layer.id, w)), {disabled: none})),
    iconButton('up', 'Bring forward', () => commit(M.moveLayer(d, layer.id, 1)), {disabled: none}), iconButton('down', 'Send backward', () => commit(M.moveLayer(d, layer.id, -1)), {disabled: none}),
    iconButton('copy', 'Duplicate', () => commit(M.duplicateLayer(d, layer.id)), {disabled: none}), iconButton('trash', 'Delete', () => commit(M.removeLayer(d, layer.id)), {disabled: none})));
  if (layer) body.append(h('h3', {}, 'Transparency'), slider('Opacity', 'opacity', 0, 100, {kind: 'pct', suffix: '%'}));
  else body.append(needLayer());
}
function easyAdjust(body, d, layer) {
  if (!isRaster(layer)) { body.append(needLayer('Select a photo or drawing to adjust its light and colour.')); if (layer) body.append(slider('Opacity', 'opacity', 0, 100, {kind: 'pct', suffix: '%'})); return; }
  const src = assets.get(layer.asset)?.source;
  if (src) {
    const histCanvas = h('canvas', {width: 220, height: 56, style: 'width:100%;height:56px;border-radius:8px;background:rgba(0,0,0,.22);margin-bottom:8px;display:block;'});
    const probe = document.createElement('canvas'); probe.width = 128; probe.height = Math.max(1, Math.round(128 * src.height / src.width));
    const pg = probe.getContext('2d', {willReadFrequently: true}); pg.filter = M.filterString(layer.adjust, 0.25); pg.drawImage(src, 0, 0, probe.width, probe.height);
    const px = pg.getImageData(0, 0, probe.width, probe.height).data, bins = new Uint32Array(64); let peak = 1;
    for (let i = 0; i < px.length; i += 4) { if (px[i + 3] < 16) continue; const b = Math.min(63, Math.round((0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 4)); if (++bins[b] > peak) peak = bins[b]; }
    const hg = histCanvas.getContext('2d'); hg.fillStyle = 'rgba(139, 165, 255, 0.72)';
    for (let i = 0; i < 64; i++) { const bh = (bins[i] / peak) * 50; hg.fillRect(i * (220 / 64), 56 - bh, (220 / 64) - 0.6, bh); }
    body.append(h('h3', {}, 'Histogram'), histCanvas);
  }
  body.append(h('h3', {}, 'Light'), slider('Exposure', 'adjust.exposure', -100, 100), slider('Brightness', 'adjust.brightness', -100, 100), slider('Contrast', 'adjust.contrast', -100, 100),
    h('h3', {}, 'Colour'), slider('Saturation', 'adjust.saturation', -100, 100), slider('Warmth', 'adjust.warmth', -100, 100), slider('Tint (hue)', 'adjust.hue', -180, 180, {suffix: '°'}), slider('Black & white', 'adjust.grayscale', 0, 100, {suffix: '%'}),
    h('h3', {}, 'Effects & Detail'), slider('Vignette', 'adjust.vignette', 0, 100, {suffix: '%'}), slider('Blur', 'adjust.blur', 0, 50, {step: 0.5, suffix: ' px'}), slider('Opacity', 'opacity', 0, 100, {kind: 'pct', suffix: '%'}),
    labelled('reset', 'Reset adjustments', () => commit(patchLayer(d, layer.id, {adjust: {...M.DEFAULT_ADJUST}, filter: 'original'})), {disabled: M.adjustIsDefault(layer.adjust)}));
}
function easyFilters(body, d, layer) {
  if (!isRaster(layer)) { body.append(needLayer('Select a photo to try a filter look.')); return; }
  const source = assets.get(layer.asset)?.source; if (!source) return;
  let cache = thumbCache.get(layer.asset); if (!cache) thumbCache.set(layer.asset, cache = new Map());
  body.append(h('p', {class: 'hint'}, 'One click applies a look. Fine-tune it in Adjust.'), h('div', {class: 'filter-grid'}, M.FILTERS.map(f => {
    let thumb = cache.get(f.id); if (!thumb) cache.set(f.id, thumb = renderThumb(source, layer, M.filterAdjust(f.id), 120));
    const canvas = h('canvas', {width: thumb.width, height: thumb.height}); canvas.getContext('2d').drawImage(thumb, 0, 0);
    return h('button', {type: 'button', 'aria-pressed': String(layer.filter === f.id), dataset: {filter: f.id}, onclick: () => commit(patchLayer(doc(), layer.id, {adjust: M.filterAdjust(f.id), filter: f.id}))}, canvas, f.name);
  })));
}
const SWATCHES = ['#ffffff', '#111111', '#5e18ea', '#ff3d9a', '#ff5a1f', '#ffc800', '#20c997', '#1e90ff', '#8b5cf6', '#6b7280'];
function swatches(bind, current) { return h('div', {class: 'ps-swatches', role: 'group', 'aria-label': 'Colours'}, SWATCHES.map(color => h('button', {type: 'button', title: color, 'aria-label': color, 'aria-pressed': String(current?.toLowerCase() === color), style: `background:${color}`, onclick: () => commit(patchSelected({[bind]: color}))}))); }
let samplePaint = null;
const ink = {key:'',field:'',stop:0,redraw:()=>{renderEasy(true);requestDraw();}};
function openPaint(field) {
  ink.key=selected()?.id||doc().id;
  ink.effect=null;
  ink.field=field;
  ink.stop=0;
  openColor();
}
function paintButton(label,item,field) {
  const bg=swatch(item[field+'Gradient'])||M.parseColor(item[field]).hex;
  return h('button',{type:'button',class:'ink-target',onclick:()=>openPaint(field)},
    h('i',{style:'background:'+bg}),label);
}
function paintTargets(layer) {
  if (layer?.type==='text') return [['color','Text']];
  if (layer?.type==='shape') return [['fill','Fill'],['stroke','Outline']];
  if (layer?.type==='vector') {
    const colors=new Map();
    layer.vector.paths.forEach((path,i)=>{
      for (const key of ['fill','stroke']) if (path[key] && path[key]!=='none') {
        const id=path.slot?.[key]||path[key];
        if (!colors.has(id)) colors.set(id,[i+'.'+key,'Colour '+(colors.size+1)]);
      }
    });
    return [...colors.values()];
  }
  return [['background','Background']];
}
function paintTarget(d,layer) {
  if (layer?.type==='text' && ink.key===layer.id && ink.effect) {
    const key=ink.effect;
    return {item:{...effectDefaults,...layer.effects},field:key,key,targets:[],effect:true};
  }
  const targets=paintTargets(layer);
  const field=ink.key===(layer?.id||d.id) && targets.some(([k])=>k===ink.field)?ink.field:targets[0]?.[0];
  if (!field) return null;
  const [i,key]=field.includes('.')?field.split('.'):[null,field];
  const item=i!==null?layer.vector.paths[i]:layer||d;
  return {field,targets,item,key,g:item[key+'Gradient']};
}
function changePaint(d,layer,target,solid,g) {
  const {item,key}=target;
  if (target.effect) return patchLayer(d,layer.id,{effects:{...layer.effects,[key]:solid}});
  const patch={[key]:solid,[key+'Gradient']:g};
  if (!layer) return {...d,...patch};
  if (layer.type==='vector') {
    const id=item.slot?.[key]||item[key];
    const paths=layer.vector.paths.map(path=>{
      const next={...path,slot:{...path.slot}};
      for (const k of ['fill','stroke']) if ((path.slot?.[k]||path[k])===id) {
        next.slot[k]=id;next[k]=solid;next[k+'Gradient']=g;
      }
      return next;
    });
    return patchLayer(d,layer.id,{vector:{...layer.vector,paths}});
  }
  if (key==='stroke' && !layer.strokeWidth) patch.strokeWidth=Math.max(2,Math.round(Math.min(d.width,d.height)*.006));
  return patchLayer(d,layer.id,patch);
}
function gradientHandles(d,draw) {
  if (easyTab!=='color'||els.easy.hidden||tool!=='move'||editingText) return;
  const layer=M.selectedLayer(d);
  if (isRaster(layer)||layer?.locked) return;
  const target=paintTarget(d,layer);
  if (!validGradient(target?.g)) return;
  const box=layer||d, a=axis(target.g,box.width,box.height);
  function project(x,y) {
    if (!layer) return toScreen({x,y});
    const angle=layer.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
    const u=(x-box.width/2)*(layer.flipX?-1:1),v=(y-box.height/2)*(layer.flipY?-1:1);
    return toScreen({x:layer.x+box.width/2+u*c-v*s,y:layer.y+box.height/2+u*s+v*c});
  }
  const center=project(a.x,a.y),end=project(a.x+a.dx,a.y+a.dy);
  if (draw) {
    ctx.save();ctx.beginPath();ctx.moveTo(center.x,center.y);ctx.lineTo(end.x,end.y);
    ctx.lineWidth=3;ctx.strokeStyle='#161225';ctx.stroke();ctx.lineWidth=1;ctx.strokeStyle='white';ctx.stroke();
    for (const point of [center,end]) {
      ctx.beginPath();ctx.arc(point.x,point.y,6,0,2*Math.PI);
      ctx.fillStyle=point===center?'white':'#753cff';ctx.fill();ctx.strokeStyle='#161225';ctx.stroke();
    }
    ctx.restore();
  }
  return {layer,target,box,center,end};
}
function paintControls(body,d,layer) {
  const target=paintTarget(d,layer);
  if (!target) return;
  const {field,item,key,g,targets}=target;
  if (target.effect) body.append(h('button',{type:'button',onclick:()=>setEasyTab('text')},'Back to text effects'));
  body.append(h('h3',{},target.effect?ink.label:layer?.type==='text'?'Text colour':layer?'Element colours':'Background'));
  if (layer?.locked) {body.append(needLayer('Unlock this layer to change its colours.'));return;}
  if (targets.length>1) body.append(h('div',{class:'ink-colors'},targets.map(([id,label])=>{
    const [index,k]=id.split('.');
    const color=k?layer.vector.paths[index][k]:layer[id];
    return h('button',{type:'button','aria-pressed':String(id===field),onclick:()=>openPaint(id)},
      h('i',{style:'border-radius:50%;width:14px;height:14px;background:'+M.parseColor(color).hex}),label);
  })));
  body.append(paintPanel({h,solidOnly:target.effect,solid:item[key],fill:g,state:ink,
    change:(solid,gradient,preview)=>{
      const next=changePaint(doc(),selected(),target,solid,gradient && structuredClone(gradient));
      if (preview) live(next); else commit(next);
    },finish:finishLive,pick:fn=>{samplePaint=fn;toast('Click a colour on the canvas');},
    defaults:SWATCHES,photos:d.layers.filter(isRaster).slice(-3).flatMap(l=>photoPalette(l).map(p=>p.source)),
    design:M.designColors(d).map(c=>c.color)}));
}
function easyText(body, d, layer) {
  body.append(h('h3', {}, 'Add text'), h('div', {class: 'text-styles'},
    h('button', {type: 'button', class: 'h', onclick: () => addText('heading')}, 'Add a heading'), h('button', {type: 'button', class: 's', onclick: () => addText('subheading')}, 'Add a subheading'), h('button', {type: 'button', class: 'b', onclick: () => addText('body')}, 'Add a little bit of body text')));
  if (layer?.type !== 'text') return;
  const fontRoot=h('div',{});
  body.append(h('h3', {}, 'Selected text'),
    h('label', {class: 'field'}, h('span', {}, 'Text'), h('textarea', {dataset: {bind: 'text', kind: 'str'}, rows: 3})),
    fontRoot,
    h('label', {class: 'field'}, h('span', {}, 'Size'), h('input', {type: 'number', min: 4, max: 2000, dataset: {bind: 'size', kind: 'num'}})),
    paintButton('Colour and gradient',layer,'color'),
    swatches('color', M.parseColor(layer.color, '#ffffff').hex),
    h('div', {class: 'toggle-row'},
      iconButton('shadow', 'Shadow', () => commit(patchSelected({shadow: !layer.shadow})), {'aria-pressed': String(layer.shadow)}),
      ...['left', 'center', 'right'].map(a => iconButton('text-' + a, 'Align ' + a, () => commit(patchSelected({align: a})), {'aria-pressed': String(layer.align === a)}))));
  mountFontPicker(fontRoot,layer);
  if (layer.locked) return;
  body.append(effectsPanel({h,layer,doc:d,
    apply:(patch,preview)=>{
      if (!patch) return finishLive();
      const next=patchSelected(patch);
      if (preview) live(next); else commit(next);
    },
    editColor:(key,value,label)=>{
      Object.assign(ink,{effect:key,key:layer.id,label});
      openColor();
    },
    render:(canvas,patch)=>{
      const sample=M.textLayer({text:'Aa',font:'Georgia, serif',weight:800,size:47});
      Object.assign(sample,patch);
      Object.assign(sample,measureText(measureCtx,sample));
      const scale=Math.min(canvas.width/sample.width,canvas.height/sample.height);
      const c=canvas.getContext('2d');
      c.translate(canvas.width/2,canvas.height/2); c.scale(scale,scale);
      drawLayer(c,{...sample,x:-sample.width/2,y:-sample.height/2},sources,scale);
    }
  }));
  body.append(h('button',{type:'button',class:'ink-target',
    title:'Create a vector silhouette with the text fill. The original stays in Layers.',
    onclick:()=>{
      try {
        const source=selected(), graphic=elementLayer(doc(),traceText(source));
        for (const key of ['x','y','width','height','rotation','flipX','flipY','blend','opacity']) graphic[key]=source[key];
        graphic.name=source.name+' outline';
        Object.assign(graphic.vector.paths[0],{fill:source.color,fillGradient:source.colorGradient});
        commit(M.addLayer(M.updateLayer(doc(),source.id,{visible:false}),graphic));
        toast('Traced the letters. The original text is hidden in Layers.');
      } catch (error) {toast(message(error),true);}
    }},'Trace letters to a vector'));

}
function easyElements(body, d, layer) {
  const base=Math.min(d.width,d.height);
  const root=h('div',{});
  body.append(root);
  panelCleanup=extensions.elements.mountElements(root,{insert:spec=>{
    if (!root.isConnected) return;
    try {
      const layer=elementLayer(doc(),spec);
      commit(M.addLayer(doc(),layer));setTool('move');
    } catch (error) {toast(message(error),true);}
  }});
  if (layer?.type==='vector') {
    body.prepend(h('button',{type:'button',class:'ink-target',onclick:openColor},'Edit graphic colours'));
  }
  if (layer?.type !== 'shape') return;
  const fillParsed = M.parseColor(layer.fill, '#5e18ea');
  const isNoFill = fillParsed.alpha === 0;
  body.append(h('h3', {}, 'Selected shape'),
    paintButton('Fill',layer,'fill'),
    paintButton('Outline',layer,'stroke'),
    h('button', {type: 'button', class: 'subtle', style: 'margin-bottom:6px;', onclick: () => commit(patchSelected({fill: isNoFill ? fillParsed.hex : M.formatHexAlpha(fillParsed.hex, 0)}))}, isNoFill ? 'Restore fill' : 'No fill (transparent)'),
    swatches('fill', fillParsed.hex), slider('Outline width', 'strokeWidth', 0, Math.round(base * 0.05), {suffix: ' px'}),
    layer.shape === 'rect' ? slider('Corner rounding', 'radius', 0, Math.round(Math.min(layer.width, layer.height) / 2), {suffix: ' px'}) : null,
    slider('Opacity', 'opacity', 0, 100, {kind: 'pct', suffix: '%'}));
}
function resizeTo(width, height) {
  const d = doc(); let next = M.resizeCanvas(d, width, height, 'center');
  for (const layer of d.layers) if (M.coversCanvas(d, layer)) next = M.fitLayer(next, layer.id, 'fill');
  commit(next); fitView(); toast(`Canvas is now ${width} × ${height}`);
}
function easyResize(body, d) {
  const w = h('input', {type: 'number', min: 1, max: M.MAX_SIDE, value: d.width, 'aria-label': 'Canvas width'}), hh = h('input', {type: 'number', min: 1, max: M.MAX_SIDE, value: d.height, 'aria-label': 'Canvas height'});
  body.append(h('h3', {}, 'Crop'), labelled('crop', 'Crop the canvas', () => setTool('crop'), {class: 'primary'}),
    h('h3', {}, 'Resize for'), h('div', {class: 'preset-list'}, M.SIZE_PRESETS.map(p => h('button', {type: 'button', onclick: () => resizeTo(p.width, p.height), 'aria-pressed': String(p.width === d.width && p.height === d.height)}, p.name, h('small', {}, `${p.width} × ${p.height}`)))),
    h('h3', {}, 'Custom size'), h('div', {class: 'row'}, h('label', {class: 'field'}, h('span', {}, 'Width'), w), h('label', {class: 'field'}, h('span', {}, 'Height'), hh)),
    h('button', {type: 'button', onclick: () => { const W = Math.round(Number(w.value)), H = Math.round(Number(hh.value)); if (!M.validCanvasSize(W, H)) { toast(M.CANVAS_SIZE_MESSAGE, true); return; } resizeTo(W, H); }}, 'Resize canvas'),
    h('p', {class: 'hint'}, 'A photo that fills the canvas is scaled to fill the new size; other layers stay centred.'),
    h('h3', {}, 'Background'), h('div', {class: 'ps-swatches'},
      h('button', {type: 'button', title: 'Transparent', 'aria-label': 'Transparent', 'aria-pressed': String(!d.background), style: 'background:repeating-conic-gradient(#999 0 25%,#fff 0 50%) 0 0/8px 8px', onclick: () => commit({...doc(), background: null,backgroundGradient:null})}),
      ...SWATCHES.map(color => h('button', {type: 'button', title: color, 'aria-label': color, 'aria-pressed': String(d.background?.toLowerCase() === color), style: `background:${color}`, onclick: () => commit({...doc(), background: color,backgroundGradient:null})})),
      ),h('button',{type:'button',class:'ink-target',onclick:()=>{select(null);openPaint('background');}},'Background colour and gradient'));
}

// ----- Smart colour (Canva's colour panel; recolour ported from AfterGlow) -----
const paletteCache = new Map(); // asset id -> detected colour families of the original photo
function photoPalette(layer) {
  let palette = paletteCache.get(layer.asset); if (palette) return palette;
  const source = assets.get(layer.asset)?.source; if (!source) return [];
  const s = Math.min(1, 200 / Math.max(layer.sourceWidth, layer.sourceHeight)), w = Math.max(1, Math.round(layer.sourceWidth * s)), hh = Math.max(1, Math.round(layer.sourceHeight * s));
  const c = h('canvas', {width: w, height: hh}).getContext('2d', {willReadFrequently: true}); c.drawImage(source, 0, 0, w, hh);
  palette = detectPalette(c.getImageData(0, 0, w, hh).data, 4, 6, 2); paletteCache.set(layer.asset, palette); return palette;
}
/** The layer's colour map: every detected colour, with the target the user chose (or itself). */
function colorMapFor(layer) {
  const chosen = new Map((layer.colorMap || []).map(entry => [entry.source, entry.target]));
  return photoPalette(layer).map(entry => ({source: entry.source, target: chosen.get(entry.source) || entry.source, population: entry.population}));
}
function solidButton(label,value,onchange,opaque=false) {
  const button=h('button',{type:'button',class:'ink-solid','aria-label':label,title:label});
  button.style.background=value;
  button.onclick=()=>{
    const dialog=h('dialog',{class:'ink-dialog','aria-label':label});
    let draft=value;
    const sample=h('i');
    const state={redraw:build};
    const editor=h('div');
    function build() {
      sample.style.background=draft;
      editor.replaceChildren(paintPanel({h,solid:draft,solidOnly:true,opaque,state,
        defaults:SWATCHES,photos:[],design:M.designColors(doc()).map(c=>c.color),
        change:color=>{
          draft=opaque?M.parseColor(color).hex:color;
          sample.style.background=draft;
        },
        finish:()=>{},
        pick:choose=>{
          dialog.close();
          samplePaint=color=>{if(button.isConnected) onchange(color);};
          toast('Click a colour on the canvas');
        }}));
    }
    dialog.append(h('strong',{},sample,label),editor,h('footer',{},
      h('button',{type:'button',onclick:()=>dialog.close()},'Cancel'),
      h('button',{type:'button',class:'primary',onclick:()=>{dialog.close();if(button.isConnected) onchange(draft);}},'Apply')));
    dialog.onclose=()=>dialog.remove();
    dialog.onkeydown=e=>e.stopPropagation();
    document.body.append(dialog);build();dialog.showModal();
  };
  return button;
}
function colorRow(from, value, onchange, note = '') {
  const fromEl = h('span', {class: 'from', title: from});
  fromEl.style.setProperty('--chip-color', from || 'transparent');
  return h('div', {class: 'color-row'}, fromEl, h('span', {}, '→'),
    solidButton('New colour for '+from,value,onchange,note.endsWith('%')), note ? h('span', {class: 'share'}, note) : null);
}
function easyColor(body, d, layer) {
  if (isRaster(layer)) {
    const map = colorMapFor(layer), changed = map.some(entry => entry.source !== entry.target);
    body.append(h('h3', {}, 'Photo colours'), h('p', {class: 'hint'}, 'Pick a new colour for any colour found in this photo. Shading and highlights are kept.'),
      h('div', {class: 'color-rows'}, map.map((entry, index) => colorRow(entry.source, entry.target, value => {
        const next = map.map((item, i) => ({source: item.source, target: i === index ? value : item.target}));
        busy(true, 'Changing colours…'); requestAnimationFrame(() => { try { commit(patchLayer(doc(), layer.id, {colorMap: next})); } finally { busy(false); } });
      }, Math.round(entry.population * 100) + '%'))),
      labelled('reset', 'Reset colours', () => commit(patchLayer(d, layer.id, {colorMap: []})), {disabled: !changed}));
  } else paintControls(body,d,layer);
  const used = M.designColors(d);
  if (used.length) body.append(h('h3', {}, 'Colours in this design'), h('p', {class: 'hint'}, 'Change a colour everywhere it is used: text, shapes and background.'),
    h('div', {class: 'color-rows'}, used.map(({color, uses}) => colorRow(color, color, to => { commit(M.replaceDesignColor(doc(), color, to)); toast(`Changed ${uses} use${uses === 1 ? '' : 's'} of ${color}`); }, uses + '×'))));
}
function openColor(event) { if (tool!=='move') setTool('move'); if (event) ink.effect=null; setEasyTab('color'); if (els.easy.hidden) togglePanel(els.easy, $('toggle-easy'), true); }

// ----- Floating bar above the selection -----
let floatKey = '', floatPop = null;
function renderFloat() {
  const bar = els.float, d = doc(), layer = selected();
  const show = !!(d && layer && tool === 'move' && !cropState && !editingText && !paint && !(gesture && gesture.type !== 'pan'));
  bar.hidden = !show; if (!show) { floatPop = null; floatKey = ''; return; }
  const key = [layer.id, layer.type, layer.color, layer.fill, swatch(layer.colorGradient||layer.fillGradient), layer.locked, layer.flipX, layer.weight, layer.italic, layer.shadow, floatPop, els.easy.hidden, easyTab].join('|');
  if (key !== floatKey) {
    floatKey = key; bar.replaceChildren();
    const btn = (icn, label, onclick, attrs = {}) => iconButton(icn, label, onclick, {class: 'icon', ...attrs}), sep = () => h('span', {class: 'sep'});
    const chip = isRaster(layer) || layer.type==='vector' ? h('span', {class: 'chip rainbow'}) : h('span', {class: 'chip', style: `--chip-color:${layer.type === 'text' ? layer.color : (layer.fill === 'none' ? 'transparent' : layer.fill)}`});
    if (layer.colorGradient || layer.fillGradient) chip.style.background = swatch(layer.colorGradient || layer.fillGradient);
    const items = [h('button', {type: 'button', title: 'Colour', 'aria-label': 'Colour', 'aria-pressed': String(!els.easy.hidden && easyTab === 'color'), onclick: openColor}, chip)];
    if (isRaster(layer)) items.push(h('button', {type: 'button', onclick: () => { setEasyTab('filters'); if (els.easy.hidden) togglePanel(els.easy, $('toggle-easy'), true); }}, 'Effects'), h('button', {type: 'button', onclick: () => { setEasyTab('adjust'); if (els.easy.hidden) togglePanel(els.easy, $('toggle-easy'), true); }}, 'Adjust'));
    if (layer.type === 'text') items.push(h('button',{type:'button',onclick:()=>{
      setEasyTab('text'); if(els.easy.hidden) togglePanel(els.easy,$('toggle-easy'),true);
      els.easyBody.querySelector('.ps-fx')?.scrollIntoView({block:'nearest'});
    }},'Effects'),btn('bold', 'Bold', () => commit(patchSelected({weight: layer.weight >= 600 ? 400 : 800})), {'aria-pressed': String(layer.weight >= 600)}), btn('italic', 'Italic', () => commit(patchSelected({italic: !layer.italic})), {'aria-pressed': String(layer.italic)}), btn('shadow', 'Shadow', () => commit(patchSelected({shadow: !layer.shadow})), {'aria-pressed': String(layer.shadow)}));
    items.push(btn('checker', 'Transparency', () => { floatPop = floatPop === 'opacity' ? null : 'opacity'; renderFloat(); }, {'aria-pressed': String(floatPop === 'opacity')}), sep());
    if (layer.type !== 'text') items.push(btn('flip-h', 'Flip', () => commit(patchSelected({flipX: !layer.flipX}))));
    items.push(btn('up', 'Bring forward', () => commit(M.moveLayer(doc(), layer.id, 1))), btn('down', 'Send backward', () => commit(M.moveLayer(doc(), layer.id, -1))),
      btn('copy', 'Duplicate', () => commit(M.duplicateLayer(doc(), layer.id))), btn(layer.locked ? 'lock' : 'unlock', layer.locked ? 'Unlock' : 'Lock', () => commit(M.updateLayer(doc(), layer.id, {locked: !layer.locked})), {'aria-pressed': String(layer.locked)}),
      btn('trash', 'Delete', () => commit(M.removeLayer(doc(), layer.id))));
    bar.append(h('div', {class: 'bar'}, items));
    if (floatPop === 'opacity') bar.append(h('label', {class: 'pop'}, 'Transparency', h('input', {type: 'range', min: 0, max: 100, dataset: {bind: 'opacity', kind: 'pct'}, 'aria-label': 'Opacity'}), h('output', {dataset: {out: 'opacity', suffix: '%'}})));
    syncValues();
  }
  positionFloat();
}
function positionFloat() {
  const bar = els.float, layer = selected(); if (bar.hidden || !layer || !tab()) return;
  const pts = M.layerCorners(layer).map(toScreen), {width, height} = stageSize(), bh = bar.offsetHeight || 46, bw = bar.offsetWidth || 300;
  const top = Math.min(...pts.map(p => p.y)), bottom = Math.max(...pts.map(p => p.y)), cx = (Math.min(...pts.map(p => p.x)) + Math.max(...pts.map(p => p.x))) / 2;
  const below = top - bh - 14 < 4; bar.classList.toggle('below', below);
  const y = below ? Math.min(height - bh - 4, bottom + 14) : top - bh - 14;
  bar.style.left = Math.max(bw / 2 + 4, Math.min(width - bw / 2 - 4, cx)) + 'px'; bar.style.top = Math.max(4, y) + 'px';
}
els.float.addEventListener('input', event => { if (event.target.dataset?.bind) live(readBind(event.target)); });
els.float.addEventListener('change', event => { if (event.target.dataset?.bind) finishLive(); });

// ----- Bound inputs (shared by both panels) -----
function readBind(input) {
  const layer = selected(); if (!layer) return null; const path = input.dataset.bind, kind = input.dataset.kind || 'num';
  let value = kind === 'str' ? input.value : Number(input.value); if (kind !== 'str' && !Number.isFinite(value)) return null;
  if (kind === 'pct') value /= 100;
  const [head, tail] = path.split('.'), patch = tail ? {[head]: {[tail]: value}} : {[head]: value};
  if (head === 'adjust') patch.filter = null;
  return patchLayer(doc(), layer.id, patch);
}
function valueOf(layer, path) { const [head, tail] = path.split('.'); return tail ? layer?.[head]?.[tail] : layer?.[head]; }
function syncValues() {
  const layer = selected();
  for (const input of document.querySelectorAll('[data-bind]')) {
    if (input === document.activeElement && input.type !== 'range') continue;
    let value = valueOf(layer, input.dataset.bind); if (value === undefined) continue;
    if (input.dataset.kind === 'pct') value = Math.round(value * 100); else if (typeof value === 'number') value = Math.round(value * 100) / 100;
    if (String(input.value) !== String(value)) input.value = value;
  }
  for (const out of document.querySelectorAll('[data-out]')) { let value = valueOf(layer, out.dataset.out); if (value === undefined) continue; if (out.parentElement.querySelector('[data-kind=pct]')) value *= 100; out.textContent = Math.round(value * 10) / 10 + (out.dataset.suffix || ''); }
}
for (const root of [els.easyBody, els.props]) {
  root.addEventListener('input', event => { if (event.target.dataset?.bind) live(readBind(event.target)); });
  root.addEventListener('change', event => { if (event.target.dataset?.bind) finishLive(); });
}

// ----- Properties and layers (Photoshop-style) -----
let propsKey = '';
function renderProps() {
  const d = doc(), layer = selected(), key = [d?.id, layer?.id, layer?.type].join('|');
  if (key === propsKey) return; propsKey = key; const root = els.props; root.replaceChildren();
  if (!d) { root.append(h('p', {class: 'props-empty'}, 'No design open.')); return; }
  if (!layer) { root.append(h('p', {class: 'props-empty'}, `Canvas ${d.width} × ${d.height} px. Select a layer to see its properties.`)); return; }
  const num = (label, bind, extra = {}) => h('label', {}, label, h('input', {type: 'number', step: 'any', dataset: {bind, kind: extra.kind || 'num'}, 'aria-label': extra.aria || label, ...extra.attrs}));
  root.append(h('div', {class: 'prop-grid'}, num('X', 'x'), num('Y', 'y'), num('W', 'width', {aria: 'Width'}), num('H', 'height', {aria: 'Height'}), num('R°', 'rotation', {aria: 'Rotation'}),
    h('div', {class: 'icon-row'}, iconButton('flip-h', 'Flip horizontal', () => commit(patchSelected({flipX: !selected().flipX}))), iconButton('flip-v', 'Flip vertical', () => commit(patchSelected({flipY: !selected().flipY}))))),
    slider('Opacity', 'opacity', 0, 100, {kind: 'pct', suffix: '%'}),
    h('label', {class: 'field'}, h('span', {}, 'Blend mode'), h('select', {dataset: {bind: 'blend', kind: 'str'}}, M.BLEND_MODES.map(mode => h('option', {value: mode}, mode.replace(/(^|-)(\w)/g, (_m, dash, c) => (dash ? ' ' : '') + c.toUpperCase()))))));
  if (isRaster(layer)) root.append(h('h2', {style: 'margin-top:10px'}, 'Layer crop'), h('div', {class: 'prop-grid'}, num('L', 'crop.left', {kind: 'pct', aria: 'Crop left percent', attrs: {min: 0, max: 95}}), num('R', 'crop.right', {kind: 'pct', aria: 'Crop right percent', attrs: {min: 0, max: 95}}), num('T', 'crop.top', {kind: 'pct', aria: 'Crop top percent', attrs: {min: 0, max: 95}}), num('B', 'crop.bottom', {kind: 'pct', aria: 'Crop bottom percent', attrs: {min: 0, max: 95}})));
  syncValues();
}

function layerThumb(layer) {
  const canvas = h('canvas', {width: 30, height: 30}), c = canvas.getContext('2d');
  if (isRaster(layer)) { const source = sources.get(layer.asset); if (source) { const s = Math.min(30 / layer.sourceWidth, 30 / layer.sourceHeight), w = layer.sourceWidth * s, hh = layer.sourceHeight * s; c.drawImage(source, (30 - w) / 2, (30 - hh) / 2, w, hh); } }
  else {
    const scale=Math.min(26/layer.width,26/layer.height);
    c.translate(15,15);c.scale(scale,scale);
    drawLayer(c,{...layer,x:-layer.width/2,y:-layer.height/2,rotation:0,opacity:1,visible:true},sources,scale);
  }
  return canvas;
}
function renderLayers() {
  const d = doc(), list = els.layers; list.replaceChildren();
  for (const b of ['layer-up', 'layer-down', 'layer-dup', 'layer-del']) $(b).disabled = !selected();
  if (!d) return; list.setAttribute('role', 'listbox');
  for (const layer of [...d.layers].reverse()) {
    const name = h('span', {class: 'name'}, layer.name);
    const row = h('li', {class: 'ps-layer' + (layer.visible ? '' : ' hidden-layer'), role: 'option', 'aria-selected': String(layer.id === d.selected), draggable: 'true', tabindex: layer.id === d.selected ? '0' : '-1', dataset: {id: layer.id},
      onclick: () => { if (doc().selected !== layer.id) select(layer.id); },
      ondblclick: () => renameLayer(layer.id, name)},
    iconButton(layer.visible ? 'eye' : 'eye-off', layer.visible ? 'Hide layer' : 'Show layer', event => { event.stopPropagation(); commit(M.updateLayer(doc(), layer.id, {visible: !layer.visible})); }, {'aria-pressed': String(layer.visible)}),
    h('span', {class: 'thumb'}, layerThumb(layer)), name,
    iconButton(layer.locked ? 'lock' : 'unlock', layer.locked ? 'Unlock layer' : 'Lock layer', event => { event.stopPropagation(); commit(M.updateLayer(doc(), layer.id, {locked: !layer.locked})); }, {'aria-pressed': String(!layer.locked)}));
    list.append(row);
  }
  if (!d.layers.length) list.append(h('li', {class: 'props-empty'}, 'No layers yet.'));
}
function renameLayer(id, nameEl) {
  const layer = M.findLayer(doc(), id); if (!layer) return;
  const input = h('input', {class: 'name', value: layer.name, maxlength: 80, 'aria-label': 'Layer name'}); nameEl.replaceWith(input); input.focus(); input.select();
  let done = false; const finish = save => { if (done) return; done = true; const value = input.value.trim(); if (save && value && value !== layer.name) commit(M.updateLayer(doc(), id, {name: value})); else renderLayers(); };
  input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
  input.addEventListener('blur', () => finish(true));
}
// Drag rows to reorder. The list is top-first, the document bottom-first.
let dragId = null;
els.layers.addEventListener('dragstart', e => { const row = e.target.closest('.ps-layer'); if (!row) return; dragId = row.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); });
els.layers.addEventListener('dragover', e => { const row = e.target.closest('.ps-layer'); if (!dragId || !row) return; e.preventDefault(); const r = row.getBoundingClientRect(), before = e.clientY < r.top + r.height / 2; for (const x of els.layers.children) x.classList.remove('drop-before', 'drop-after'); row.classList.add(before ? 'drop-before' : 'drop-after'); });
els.layers.addEventListener('drop', e => {
  const row = e.target.closest('.ps-layer'); if (!dragId || !row) return; e.preventDefault(); e.stopPropagation();
  const d = doc(), target = d.layers.findIndex(l => l.id === row.dataset.id), from = d.layers.findIndex(l => l.id === dragId), r = row.getBoundingClientRect(), above = e.clientY < r.top + r.height / 2;
  let index = above ? target + 1 : target; if (from < index) index--; dragId = null; commit(M.moveLayer(d, d.layers[from].id, index, true));
});
els.layers.addEventListener('dragend', () => { dragId = null; for (const x of els.layers.children) x.classList.remove('drop-before', 'drop-after'); });
els.layers.addEventListener('keydown', e => {
  const d = doc(); if (!d) return; const index = d.layers.findIndex(l => l.id === d.selected);
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); const next = d.layers[Math.max(0, Math.min(d.layers.length - 1, index + (e.key === 'ArrowUp' ? 1 : -1)))]; if (next) { select(next.id); els.layers.querySelector(`[data-id="${next.id}"]`)?.focus(); } }
});
$('layer-up').onclick = () => selected() && commit(M.moveLayer(doc(), selected().id, 1));
$('layer-down').onclick = () => selected() && commit(M.moveLayer(doc(), selected().id, -1));
$('layer-dup').onclick = () => selected() && commit(M.duplicateLayer(doc(), selected().id));
$('layer-del').onclick = () => selected() && commit(M.removeLayer(doc(), selected().id));

// ----- Header, tabs, refresh -----
function syncHeader() {
  const t = tab(), d = doc();
  $('doc-name').textContent = d ? d.name : ''; $('dirty-dot').hidden = !t?.history.dirty;
  $('undo').disabled = !t?.history.canUndo && !liveBase; $('redo').disabled = !t?.history.canRedo; $('export').disabled = !d;
  $('save-project').disabled = !d;
  $('doc-size').textContent = d ? `${d.width} × ${d.height} px` + (selected() ? ' · ' + selected().name : '') : '';
  for (const button of els.tabs.querySelectorAll('.ps-tab')) button.querySelector('.dot')?.toggleAttribute('hidden', !tabs[Number(button.dataset.index)]?.history.dirty);
}
function renderTabs() {
  els.tabs.replaceChildren(); els.tabs.hidden = tabs.length < 2;
  tabs.forEach((t, index) => {
    const close = h('span', {class: 'close', role: 'button', tabindex: '-1', title: 'Close', 'aria-label': 'Close ' + t.history.present.name, html: icon('close', 13), onclick: e => { e.stopPropagation(); closeTab(index); }});
    els.tabs.append(h('button', {type: 'button', class: 'ps-tab', role: 'tab', 'aria-selected': String(index === active), dataset: {index}, onclick: () => switchTab(index), onauxclick: e => { if (e.button === 1) closeTab(index); }},
      h('span', {class: 'name'}, t.history.present.name), h('span', {class: 'dirty-dot dot', hidden: !t.history.dirty}), close));
  });
}
function afterChange({structure = false} = {}) {
  els.start.hidden = !!doc(); if (structure) { renderTabs(); renderLayers(); }
  renderEasy(); renderProps(); renderOptions(); syncValues(); syncHeader(); syncZoom(); requestDraw(); scheduleSave();
}

// ----- Open, drop, paste -----
function pickWithInput(multiple = true) {
  return new Promise(resolve => { const input = $('file-input'); input.multiple = multiple; input.value = ''; input.onchange = () => resolve([...input.files].map(file => ({name: file.name, blob: file}))); input.click(); });
}
async function openPhotos({asLayer = false} = {}) {
  try {
    let files;
    if (embedded) {
      const value = await request('pick'); if (!value) return;
      files = value.files.map(f => ({name: f.name, type: f.type || '', bytes: f.bytes, projectId: f.projectId, blob: new Blob([f.bytes], {type: f.type || ''})}));
    } else files = await pickWithInput();
    if (!files.length) return;
    const images = [];
    for (const file of files) {
      const isProj = file.type === MPHOTO_MIME || file.name.toLowerCase().endsWith('.' + MPHOTO_EXT);
      if (isProj) {
        const bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(await file.blob.arrayBuffer());
        await openProjectBytes({id: file.projectId || null, name: file.name, bytes});
      } else images.push(file);
    }
    if (images.length) await openFiles(images, {asLayer});
  } catch (error) { toast(message(error), true); }
}
async function openFile(file, {asLayer = false} = {}) {
  showProjectsPage(false);
  const asset = await assetFromBlob(file.blob), a = assets.get(asset);
  if (asLayer && doc()) {
    const d = doc(), size = M.fitSize(a.width, a.height, d.width * 0.8, d.height * 0.8), scale = Math.min(1, size.width / a.width), width = a.width * scale, height = a.height * scale;
    commit(M.addLayer(d, M.imageLayer({asset, width: a.width, height: a.height, name: file.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Photo', displayWidth: width, displayHeight: height, x: (d.width - width) / 2, y: (d.height - height) / 2})));
  } else newTab(M.documentFromImage({name: file.name, asset, width: a.width, height: a.height}));
  if (tool === 'crop') setTool('move');
}
async function openFiles(files, {asLayer = false} = {}) {
  for (const file of files) { try { await openFile(file, {asLayer}); } catch (error) { toast(file.name + ': ' + message(error), true); } }
}

// ----- Layered projects (.mphoto) & Projects page -----
async function saveCurrentProject({saveAs = false} = {}) {
  const d = doc(), t = tab();
  if (!d || !t) return;
  finishText(); finishLive();
  busy(true, 'Saving project…');
  try {
    const packedAssets = [];
    for (const id of M.usedAssets(d)) {
      const blob = await blobFor(id);
      if (!blob) continue;
      packedAssets.push({id, type: blob.type || 'image/png', bytes: new Uint8Array(await blob.arrayBuffer())});
    }
    // Render a small thumbnail preview for the Projects page
    let preview = null;
    try {
      const full = renderDocument(d, sources);
      const s = Math.min(1, 360 / Math.max(d.width, d.height));
      const pw = Math.max(1, Math.round(d.width * s)), ph = Math.max(1, Math.round(d.height * s));
      const thumb = h('canvas', {width: pw, height: ph}), tc = thumb.getContext('2d');
      tc.imageSmoothingQuality = 'high'; tc.drawImage(full, 0, 0, pw, ph);
      const pBlob = await canvasToBlob(thumb, 'image/png');
      preview = {type: 'image/png', bytes: new Uint8Array(await pBlob.arrayBuffer())};
    } catch {}
    const bytes = packProject({doc: d, assets: packedAssets, preview});
    if (embedded) {
      const result = await request('save-project', {projectId: t.projectId || null, name: d.name, bytes, saveAs}, [bytes.buffer]);
      if (!result) return;
      t.projectId = result.id;
      t.history.markSaved();
      toast('Saved project ' + result.name);
    } else {
      const a = h('a', {href: URL.createObjectURL(new Blob([bytes], {type: MPHOTO_MIME})), download: d.name + '.' + MPHOTO_EXT});
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      t.history.markSaved(); toast('Downloaded ' + d.name + '.' + MPHOTO_EXT);
    }
    syncHeader(); renderTabs(); scheduleSave();
  } catch (error) { toast(message(error), true); } finally { busy(false); }
}

async function openProjectBytes({id = null, name = 'Project', bytes}) {
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!isProjectBytes(raw)) { toast(name + ' is not a valid .mphoto project.', true); return; }
  busy(true, 'Opening project…');
  try {
    const unpacked = unpackProject(raw);
    await prepareDocument(unpacked.doc);
    for (const [assetId, entry] of unpacked.assets.entries()) {
      const blob = new Blob([entry.bytes], {type: entry.type || 'image/png'});
      const bitmap = await createImageBitmap(blob, {imageOrientation: 'from-image'});
      assets.set(assetId, {source: bitmap, width: bitmap.width, height: bitmap.height, blob});
    }
    const existingIdx = id ? tabs.findIndex(t => t.projectId === id) : -1;
    if (existingIdx >= 0) {
      tabs[existingIdx].history = new M.History(unpacked.doc);
      switchTab(existingIdx);
    } else {
      newTab(unpacked.doc);
      if (tab()) tab().projectId = id || null;
    }
    showProjectsPage(false);
    fitView();
    syncHeader(); renderTabs(); scheduleSave();
    toast('Opened project ' + (unpacked.doc.name || name));
  } catch (error) { toast(message(error), true); } finally { busy(false); }
}

function showProjectsPage(show) {
  const page = $('projects-page');
  const next = show === undefined ? page.hidden : Boolean(show);
  page.hidden = !next;
  $('projects-btn').setAttribute('aria-pressed', String(next));
  if (next) void renderProjectsPage();
}

async function renderProjectsPage() {
  const page = $('projects-page');
  page.replaceChildren(
    h('div', {class: 'ps-projects-head'},
      h('h1', {}, 'Projects'),
      h('span', {class: 'ps-projects-sub'}, 'Layered .mphoto projects — all layers, crops, text, shapes & transparency preserved'),
      labelled('plus', 'New design', () => { showProjectsPage(false); newDialog.showModal(); }),
      labelled('image', 'Open photo or .mphoto', () => void openPhotos()),
      doc() ? h('button', {type: 'button', class: 'primary', onclick: () => showProjectsPage(false)}, 'Back to editor') : null
    ),
    h('p', {class: 'hint'}, 'Loading projects…')
  );
  let list = [];
  if (embedded) {
    try { list = await request('list-projects') || []; } catch (error) { toast(message(error), true); }
  }
  const head = page.firstElementChild;
  page.replaceChildren(head);
  if (!list.length) {
    page.append(h('div', {class: 'ps-projects-empty'},
      h('h2', {}, 'No saved projects yet'),
      h('p', {}, 'Save any design with Save (Ctrl+S) to keep all its individual layers in a .mphoto project file.'),
      labelled('plus', 'Create a new design', () => { showProjectsPage(false); newDialog.showModal(); }, {class: 'primary'})
    ));
    return;
  }
  const grid = h('div', {class: 'ps-projects-grid', role: 'list'});
  for (const proj of list) {
    const thumb = h('div', {class: 'ps-project-thumb'}, proj.preview ? h('img', {src: proj.preview, alt: ''}) : h('span', {class: 'hint'}, `${proj.width} × ${proj.height}`));
    const when = proj.modifiedAt ? new Date(proj.modifiedAt).toLocaleDateString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : '';
    const remove = h('button', {
      type: 'button', class: 'ps-project-remove', title: 'Remove from projects list (file is kept)', 'aria-label': 'Remove ' + proj.name,
      html: icon('close', 13),
      onclick: async e => { e.stopPropagation(); await request('remove-project', {projectId: proj.id}).catch(() => {}); void renderProjectsPage(); }
    });
    const card = h('button', {
      type: 'button', class: 'ps-project-card', role: 'listitem',
      onclick: async () => {
        try {
          const loaded = await request('open-project', {projectId: proj.id});
          if (loaded) await openProjectBytes(loaded);
        } catch (error) { toast(message(error), true); }
      }
    },
      thumb,
      h('div', {class: 'ps-project-meta'},
        h('span', {class: 'ps-project-name'}, proj.name),
        h('span', {class: 'ps-project-info'},
          h('span', {}, `${proj.width} × ${proj.height}`),
          h('span', {}, '·'),
          h('span', {}, `${proj.layerCount} ${proj.layerCount === 1 ? 'layer' : 'layers'}`),
          when ? h('span', {}, '· ' + when) : null
        )
      ),
      remove
    );
    grid.append(card);
  }
  page.append(grid);
}

$('projects-btn').onclick = () => showProjectsPage();
$('start-projects').onclick = () => showProjectsPage(true);
$('save-project').onclick = () => void saveCurrentProject();
let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
els.viewport.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('drop-hint').hidden = false; $('drop-hint').firstChild.textContent = doc() ? 'Drop to add as a layer' : 'Drop to open'; });
els.viewport.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
els.viewport.addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('drop-hint').hidden = true; } });
els.viewport.addEventListener('drop', e => {
  if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; $('drop-hint').hidden = true;
  const dropped = [...e.dataTransfer.files];
  const projs = dropped.filter(f => f.name.toLowerCase().endsWith('.' + MPHOTO_EXT));
  const imgs = dropped.filter(f => !f.name.toLowerCase().endsWith('.' + MPHOTO_EXT) && (!f.type || f.type.startsWith('image/'))).map(f => ({name: f.name, blob: f}));
  if (!projs.length && !imgs.length) { toast('Drop image files or .mphoto projects.', true); return; }
  for (const f of projs) void f.arrayBuffer().then(buf => openProjectBytes({name: f.name, bytes: new Uint8Array(buf)}));
  if (imgs.length) void openFiles(imgs, {asLayer: !!doc()});
});
window.addEventListener('dragover', e => e.preventDefault()); window.addEventListener('drop', e => e.preventDefault());
window.addEventListener('paste', e => {
  if (e.target.closest?.('input,textarea,select')) return;
  const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/')).map((f, i) => ({name: f.name && f.name !== 'image.png' ? f.name : 'Pasted image' + (i ? ' ' + (i + 1) : '') + '.png', blob: f}));
  if (files.length) { e.preventDefault(); void openFiles(files, {asLayer: !!doc()}); }
});

// ----- Dialogs -----
// The frame's sandbox has no allow-forms, so dialogs close through their buttons (and Enter) rather than form submission.
for (const dialog of document.querySelectorAll('dialog')) {
  for (const button of dialog.querySelectorAll('[data-close]')) button.addEventListener('click', () => dialog.close(button.dataset.close));
  dialog.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.target.closest('button,select,textarea')) { event.preventDefault(); dialog.querySelector('.primary[data-close]')?.click(); } });
}

// ----- New design -----
function presetCard(p, onclick, compact = false) {
  const s = Math.min(56 / p.width, 40 / p.height);
  return h('button', {type: 'button', onclick, dataset: {preset: p.id}}, compact ? null : h('span', {class: 'shape', style: `width:${Math.round(p.width * s)}px;height:${Math.round(p.height * s)}px`}), h('span', {}, p.name), h('small', {}, `${p.width} × ${p.height}`));
}
function createBlank(width, height, background, name) { newTab(M.createDocument({name: name || 'Untitled design', width, height, background: background || null})); }
$('start-presets').append(...M.SIZE_PRESETS.map(p => presetCard(p, () => createBlank(p.width, p.height, '#ffffff', p.name))));
const newDialog = $('new-dialog');
$('new-presets').append(...M.SIZE_PRESETS.map(p => presetCard(p, () => { $('new-width').value = p.width; $('new-height').value = p.height; for (const b of $('new-presets').children) b.setAttribute('aria-pressed', String(b.dataset.preset === p.id)); }, true)));
$('new').onclick = () => newDialog.showModal();
newDialog.addEventListener('close', () => {
  if (newDialog.returnValue !== 'create') return; const width = Math.round(Number($('new-width').value)), height = Math.round(Number($('new-height').value));
  if (!M.validCanvasSize(width, height)) { toast(M.CANVAS_SIZE_MESSAGE, true); return; }
  const preset = M.SIZE_PRESETS.find(p => p.width === width && p.height === height); createBlank(width, height, $('new-background').value, preset?.name);
});

// ----- Export -----
const exportDialog = $('export-dialog');
function exportFormat() { return exportDialog.querySelector('input[name=format]:checked').value; }
function syncExportDialog() {
  const format = exportFormat(), d = doc(), info = M.EXPORT_FORMATS[format]; $('export-quality-row').hidden = !info.quality; $('export-quality-value').textContent = $('export-quality').value;
  const scale = Number($('export-scale').value), size = `${Math.round(d.width * scale)} × ${Math.round(d.height * scale)} px`;
  $('export-note').textContent = size + '. ' + (format === 'image/jpeg' && !d.background ? 'JPEG has no transparency: transparent areas become white.' : info.note);
}
exportDialog.addEventListener('input', syncExportDialog);
function openExport() { const d = doc(); if (!d) return; finishText(); finishLive(); $('export-more').hidden = !embedded; $('export-name').value = d.name; syncExportDialog(); exportDialog.showModal(); }
$('export').onclick = openExport;
exportDialog.addEventListener('close', () => { if (exportDialog.returnValue === 'export') void runExport(); });
async function runExport() {
  const d = doc(), t = tab(), format = exportFormat(), quality = Number($('export-quality').value) / 100, scale = Number($('export-scale').value);
  const name = M.exportName($('export-name').value || d.name, format);
  const converted = M.isConvertedFormat(format);
  if (converted && !embedded) { toast('TIFF, BMP, GIF and PDF use Nebula’s converter. Open Photoshoot in Nebula for these formats.', true); return; }
  busy(true, converted ? 'Exporting through Nebula’s converter…' : 'Exporting…');
  try {
    let canvas = renderDocument(d, sources, {background: format === 'image/jpeg' && !d.background ? '#ffffff' : undefined});
    if (scale !== 1) { const W = Math.max(1, Math.round(d.width * scale)), H = Math.max(1, Math.round(d.height * scale)); if (!M.validCanvasSize(W, H)) throw Error('That export size is too large.'); const scaled = h('canvas', {width: W, height: H}), c = scaled.getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(canvas, 0, 0, W, H); canvas = scaled; }
    // Converted formats start from a lossless PNG master; the host's converter makes the final file.
    const blob = converted ? await canvasToBlob(canvas, 'image/png') : await canvasToBlob(canvas, format, M.EXPORT_FORMATS[format].quality ? quality : undefined);
    if (embedded) {
      const bytes = new Uint8Array(await blob.arrayBuffer()), result = await request('export', {name, format, bytes}, [bytes.buffer]);
      if (!result) return; t.history.markSaved(); toast('Exported ' + (result.path || name));
    } else { const a = h('a', {href: URL.createObjectURL(blob), download: name}); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); t.history.markSaved(); toast('Downloaded ' + name); }
    syncHeader(); renderTabs(); scheduleSave();
  } catch (error) { toast(message(error), true); } finally { busy(false); }
}

// ----- Remove background (Nebula's local model) -----
let backgroundJob = false;
function busy(on, text = 'Working…', stoppable = false) { $('busy').hidden = !on; $('busy-text').textContent = text; $('busy-stop').hidden = !stoppable; }
$('busy-stop').onclick = () => { if (backgroundJob) void request('cancel-background').catch(() => {}); };
async function removeBackground() { const layer = selected(); if (!isRaster(layer) || backgroundJob) return; try { await removeBackgroundOf(layer.id); } catch (error) { toast(message(error), true); } }
/** Replace a photo layer's pixels with Nebula's local cutout. Throws with a readable message; undo restores the photo. */
async function removeBackgroundOf(layerId) {
  const layer = M.findLayer(doc(), layerId); if (!isRaster(layer)) throw Error('Select a photo layer.');
  if (!embedded) throw Error('Background removal is available inside Nebula.');
  if (backgroundJob) throw Error('Background removal is already running.');
  const t = tab(), asset = assets.get(layer.asset);
  backgroundJob = true; busy(true, 'Removing background on this computer… (first use may download its model)', true);
  try {
    const canvas = h('canvas', {width: asset.width, height: asset.height}); canvas.getContext('2d').drawImage(asset.source, 0, 0);
    const bytes = new Uint8Array(await (await canvasToBlob(canvas, 'image/png')).arrayBuffer());
    const result = await request('remove-background', {bytes}, [bytes.buffer]);
    if (!result?.bytes) throw Error('Background removal returned no image.');
    const id = await assetFromBlob(new Blob([result.bytes], {type: 'image/png'})), out = assets.get(id);
    if (!tabs.includes(t) || !M.findLayer(t.history.present, layer.id)) throw Error('The layer was closed before background removal finished.');
    const patch = {asset: id, sourceWidth: out.width, sourceHeight: out.height};
    if (t === tab()) commit(M.updateLayer(doc(), layer.id, patch)); else { t.history.push(M.updateLayer(t.history.present, layer.id, patch)); afterChange({structure: true}); }
    toast('Background removed. Undo brings it back.');
  } finally { backgroundJob = false; busy(false); }
}

// ----- Keyboard -----
const typing = target => target.closest?.('input,textarea,select,[contenteditable=true]');
window.addEventListener('keydown', event => {
  if (event.target.closest?.('.ps-pan') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
  const mod = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
  if (event.key === 'Alt') els.viewport.classList.add('alt');
  if (samplePaint && event.key==='Escape') { samplePaint=null;return; }
  if (event.target.closest?.('button,summary') && event.code==='Space') return;
  if (typing(event.target) && !(mod && ['o', 'e', 's'].includes(key))) return;
  if (exportDialog.open || newDialog.open) return;
  if (event.code === 'Space' && !spaceHeld) { spaceHeld = true; els.viewport.classList.add('panning'); event.preventDefault(); return; }
  if (mod && key === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); return; }
  if (mod && key === 'y') { event.preventDefault(); redo(); return; }
  if (mod && key === 's') { event.preventDefault(); void saveCurrentProject({saveAs: event.shiftKey}); return; }
  if (mod && key === 'o') { event.preventDefault(); void openPhotos(); return; }
  if (mod && key === 'e') { event.preventDefault(); openExport(); return; }
  if (mod && key === 'j') { event.preventDefault(); if (selected()) commit(M.duplicateLayer(doc(), selected().id)); return; }
  if (mod && key === 'c' && selected()) { event.preventDefault(); layerClipboard = structuredClone(selected()); toast('Copied layer "' + selected().name + '".'); return; }
  if (mod && key === 'v' && layerClipboard && doc()) { event.preventDefault(); const copy = {...structuredClone(layerClipboard), id: M.newId(), name: layerClipboard.name + ' copy', x: layerClipboard.x + 24, y: layerClipboard.y + 24}; commit(M.addLayer(doc(), copy)); toast('Pasted layer.'); return; }
  if (event.key === '\\' && !compareHeld && doc()) { compareHeld = true; requestDraw(); return; }
  if (mod && (key === '=' || key === '+')) { event.preventDefault(); stepZoom(1); return; }
  if (mod && key === '-') { event.preventDefault(); stepZoom(-1); return; }
  if (mod && key === '0') { event.preventDefault(); fitView(); return; }
  if (mod && key === '1') { event.preventDefault(); setZoom(1); return; }
  if (mod && (key === ']' || key === '[')) { event.preventDefault(); if (selected()) commit(M.moveLayer(doc(), selected().id, key === ']' ? 1 : -1)); return; }
  if (mod) return;
  if (cropState && event.key === 'Enter') { event.preventDefault(); applyCrop(); return; }
  if (event.key === 'Escape') { if (cropState) cancelCrop(); else if (doc()?.selected) select(null); return; }
  if ((event.key === 'Delete' || event.key === 'Backspace') && selected()) { event.preventDefault(); commit(M.removeLayer(doc(), selected().id)); return; }
  if (event.key.startsWith('Arrow') && selected() && !selected().locked) {
    event.preventDefault(); const step = event.shiftKey ? 10 : 1, l = selected();
    commit(M.updateLayer(doc(), l.id, {x: l.x + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0), y: l.y + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0)})); return;
  }
  if (key === '[' || key === ']') { brush.size = Math.max(1, Math.min(400, Math.round(brush.size * (key === ']' ? 1.2 : 1 / 1.2)))); renderOptions(); requestDraw(); return; }
  const tools = {v: 'move', c: 'crop', b: 'brush', e: 'eraser', t: 'text', i: 'eyedropper', h: 'hand', z: 'zoom'};
  if (tools[key] && doc()) { setTool(tools[key]); }
});
window.addEventListener('keyup', event => { if (event.code === 'Space') { spaceHeld = false; els.viewport.classList.remove('panning'); requestDraw(); } if (event.key === 'Alt') els.viewport.classList.remove('alt'); if (event.key === '\\' && compareHeld) { compareHeld = false; requestDraw(); } });
window.addEventListener('blur', () => { spaceHeld = false; compareHeld = false; els.viewport.classList.remove('panning', 'alt'); });

// ----- Recovery and preferences -----
let saveTimer, saving = Promise.resolve();
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(() => void saveNow(), 900); }
function saveNow() {
  clearTimeout(saveTimer); releaseAssets();
  saving = saving.then(() => saveSession(tabs.map((t, order) => ({doc: t.history.present, dirty: t.history.dirty, order})), blobFor)).catch(error => console.warn('Photoshoot recovery save failed:', error));
  try { localStorage.setItem('photoshoot.active', String(active)); } catch {}
  return saving;
}
function savePrefs() { try { localStorage.setItem('photoshoot.prefs', JSON.stringify({tool: ['move', 'brush', 'eraser', 'text', 'eyedropper', 'hand', 'zoom'].includes(tool) ? tool : 'move', easyTab, brush, easy: !els.easy.hidden, pro: !els.pro.hidden})); } catch {} }
async function restore() {
  try {
    const {docs, assets: blobs} = await loadSession();
    for (const record of docs) {
      try {
        await prepareDocument(record.doc);
        const missing = [...M.usedAssets(record.doc)].filter(id => !blobs.has(id)); if (missing.length) continue;
        for (const id of M.usedAssets(record.doc)) if (!assets.has(id)) { const blob = blobs.get(id), bitmap = await createImageBitmap(blob, {imageOrientation: 'from-image'}); assets.set(id, {source: bitmap, width: bitmap.width, height: bitmap.height, blob}); }
        const history = new M.History(record.doc); if (record.dirty) history.saved = null;
        tabs.push({history, view: {zoom: 1, x: 0, y: 0, fitted: true}});
      } catch (error) { console.warn('Photoshoot could not recover a design:', error); }
    }
    const saved = Number(localStorage.getItem('photoshoot.active')); active = tabs.length ? (Number.isInteger(saved) && saved >= 0 && saved < tabs.length ? saved : 0) : -1;
  } catch (error) { console.warn('Photoshoot recovery unavailable:', error); }
}
window.addEventListener('pagehide', () => void saveNow());
document.addEventListener('visibilitychange', () => { if (document.hidden) void saveNow(); });

// ----- Panels, header buttons, resize -----
function togglePanel(panel, button, force) { const show = force ?? panel.hidden; panel.hidden = !show; button.setAttribute('aria-pressed', String(show)); requestAnimationFrame(() => { if (tab()?.view.fitted) fitView(); else requestDraw(); }); savePrefs(); }
$('toggle-easy').onclick = () => togglePanel(els.easy, $('toggle-easy'));
$('toggle-pro').onclick = () => togglePanel(els.pro, $('toggle-pro'));
for (const b of document.querySelectorAll('[data-easy]')) b.onclick = () => { setEasyTab(b.dataset.easy); if (els.easy.hidden) togglePanel(els.easy, $('toggle-easy'), true); };
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => { if (!doc() && !['hand', 'zoom'].includes(b.dataset.tool)) { toast('Open a photo or start a design first.'); return; } setTool(b.dataset.tool); };
$('undo').onclick = undo; $('redo').onclick = redo; $('open').onclick = () => void openPhotos(); $('start-open').onclick = () => void openPhotos();
$('zoom-in').onclick = () => stepZoom(1); $('zoom-out').onclick = () => stepZoom(-1); $('zoom-level').onclick = fitView;
for (const button of document.querySelectorAll('[data-icon]')) button.insertAdjacentHTML('afterbegin', icon(button.dataset.icon));
if (embedded) {
  for (const id of ['ps-minimize', 'ps-expand', 'ps-close']) $(id).hidden = false;
  $('ps-minimize').onclick = () => { void saveNow(); post({type: 'host-action', action: 'minimize'}); };
  $('ps-expand').onclick = () => post({type: 'host-action', action: 'expand'});
  $('ps-close').onclick = async () => { await saveNow().catch(() => {}); post({type: 'host-action', action: 'close'}); };
}
new ResizeObserver(() => { if (tab()?.view.fitted) fitView(); else requestDraw(); positionTextEditor(); }).observe(els.viewport);

// ----- Agent commands (Nebula's photo_* tools) -----
// The agent drives the same functions as the buttons; see agent.js for the commands and their checks.
function stroke({strokes, size, color, opacity, erase}) {
  const saved = {...brush}, savedTool = tool;
  if (size != null) brush.size = size; if (color != null) brush.color = color; if (opacity != null) brush.opacity = opacity;
  tool = erase ? 'eraser' : 'brush';
  try {
    for (const points of strokes) {
      startPaint({x: points[0][0], y: points[0][1]});
      if (!paint) throw Error(erase ? 'Choose an unlocked photo or drawing layer to erase.' : 'Painting could not start on this layer.');
      for (const [x, y] of points.slice(1)) continuePaint({x, y});
      gesture = null; endPaint();
    }
  } finally { Object.assign(brush, saved); tool = savedTool; gesture = null; paint = null; requestDraw(); }
}
async function renderBytes(t, {format, quality, scale, flatten}) {
  const d = t.history.present, converted = M.isConvertedFormat(format);
  let canvas = renderDocument(d, sources, {background: (flatten || format === 'image/jpeg') && !d.background ? '#ffffff' : undefined});
  if (scale !== 1) {
    const W = Math.max(1, Math.round(d.width * scale)), H = Math.max(1, Math.round(d.height * scale)); if (!M.validCanvasSize(W, H)) throw Error('That export size is too large.');
    const scaled = h('canvas', {width: W, height: H}), c = scaled.getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(canvas, 0, 0, W, H); canvas = scaled;
  }
  const blob = converted ? await canvasToBlob(canvas, 'image/png') : await canvasToBlob(canvas, format, M.EXPORT_FORMATS[format].quality ? quality : undefined);
  return new Uint8Array(await blob.arrayBuffer());
}
function pickAt(t, x, y) {
  const canvas = h('canvas', {width: 1, height: 1}), c = canvas.getContext('2d', {willReadFrequently: true});
  c.translate(-Math.floor(x), -Math.floor(y)); drawDocument(c, t.history.present, sources, {scale: 1});
  const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data;
  return {x: Math.floor(x), y: Math.floor(y), color: '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join(''), alpha: Math.round(a / 255 * 100) / 100};
}
function showPanel(name, show) {
  if (name === 'layers') { togglePanel(els.pro, $('toggle-pro'), show); return; }
  setEasyTab(name); togglePanel(els.easy, $('toggle-easy'), show);
}
const agent = createAgent({
  tabs, tab, doc, active: () => active, switchTab, closeTab, commit, select, undo, redo, patchLayer, fitView, setZoom, setTool, cancelCrop, resizeTo, createBlank, showPanel, brush,
  colorMapFor, openFile, removeBackground: removeBackgroundOf, stroke, renderBytes, pickAt, textDefaults, measure: layer => measureText(measureCtx, layer),
  flush: () => { finishText(); finishLive(); }, settle: () => {}, refresh: () => { syncHeader(); renderTabs(); scheduleSave(); },
  brushChanged: () => { renderOptions(); savePrefs(); requestDraw(); },
  ui: () => ({tool, panel: easyTab, easyPanelOpen: !els.easy.hidden, layersPanelOpen: !els.pro.hidden, zoom: tab() ? Math.round(tab().view.zoom * 100) / 100 : 1, brush: {...brush}, cropping: !!cropState}),
});

// ----- Start -----
(async () => {
  let prefs = {}; try { prefs = JSON.parse(localStorage.getItem('photoshoot.prefs') || '{}'); } catch {}
  if (prefs.brush) Object.assign(brush, {size: Math.max(1, Math.min(400, Number(prefs.brush.size) || 30)), opacity: Math.max(0.05, Math.min(1, Number(prefs.brush.opacity) || 1)), color: /^#[0-9a-f]{6}$/i.test(prefs.brush.color) ? prefs.brush.color : brush.color});
  const narrow = innerWidth < 560, medium = innerWidth < 1180;
  els.easy.hidden = narrow ? true : prefs.easy === false; els.pro.hidden = medium ? true : prefs.pro === false;
  $('toggle-easy').setAttribute('aria-pressed', String(!els.easy.hidden)); $('toggle-pro').setAttribute('aria-pressed', String(!els.pro.hidden));
  easyTab = ['edit', 'adjust', 'filters', 'text', 'elements', 'resize'].includes(prefs.easyTab) ? prefs.easyTab : 'edit';
  for (const b of document.querySelectorAll('[data-easy]')) b.setAttribute('aria-selected', String(b.dataset.easy === easyTab));
  await extensions.fonts?.configureFonts?.({request:fontRequest});
  await restore();
  setTool(prefs.tool && prefs.tool !== 'crop' ? prefs.tool : 'move');
  afterChange({structure: true}); if (tab()) fitView();
  if (embedded) post({type: 'ready'});
  window.photoshoot = {tabs, assets, doc, save: saveNow, blobFor, state: () => ({tool, easyTab, tabs: tabs.length, active, cropping: !!cropState})}; // inspection for automated checks
})();

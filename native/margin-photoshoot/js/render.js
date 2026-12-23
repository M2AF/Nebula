// Canvas compositor. Layers are drawn bottom to top with their transform, opacity, blend mode and adjustments;
// source bitmaps are never modified. The same function draws the on-screen view and the exported file.
import {filterString, warmthTint, DEFAULT_CROP, MAX_SIDE} from './model.js';
import {applySmartRecolor, hasSmartRecolor} from './recolor.js';

const BLEND = {normal: 'source-over'};
let scratch;
function scratchCanvas(width, height) {
  scratch ??= document.createElement('canvas');
  if (scratch.width !== width || scratch.height !== height) { scratch.width = width; scratch.height = height; }
  const ctx = scratch.getContext('2d'); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, scratch.width, scratch.height); ctx.filter = 'none'; ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  return {canvas: scratch, ctx};
}

export function textLines(layer) { return String(layer.text ?? '').split('\n'); }
export function fontString(layer, size = layer.size) { return `${layer.italic ? 'italic ' : ''}${layer.weight || 400} ${size}px ${layer.font}`; }

/** Box size of a text layer at its font size. */
export function measureText(ctx, layer) {
  ctx.save(); ctx.font = fontString(layer);
  const lines = textLines(layer), width = Math.max(1, ...lines.map(line => ctx.measureText(line || ' ').width));
  ctx.restore();
  const pad = layer.size * 0.15;
  return {width: Math.ceil(width + pad * 2), height: Math.ceil(lines.length * layer.size * layer.lineHeight + pad * 2)};
}

function sourceRect(layer) {
  const crop = layer.crop || DEFAULT_CROP, sw = layer.sourceWidth, sh = layer.sourceHeight;
  return [crop.left * sw, crop.top * sh, Math.max(1, sw * (1 - crop.left - crop.right)), Math.max(1, sh * (1 - crop.top - crop.bottom))];
}

// Smart colour is applied to a copy of the source bitmap; the original is never changed. One recoloured copy is kept
// per source (the current colour choice), so dragging through colours does not pile up full-size copies.
const recolored = new WeakMap();
export function recoloredSource(source, colorMap) {
  if (!hasSmartRecolor(colorMap)) return source;
  const key = JSON.stringify(colorMap.map(entry => [entry.source, entry.target])), cached = recolored.get(source);
  if (cached?.key === key) return cached.canvas;
  const width = source.width, height = source.height, canvas = cached?.canvas || document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const c = canvas.getContext('2d', {willReadFrequently: true}); c.clearRect(0, 0, width, height); c.drawImage(source, 0, 0);
  const image = c.getImageData(0, 0, width, height); applySmartRecolor(image.data, 4, colorMap); c.putImageData(image, 0, 0);
  recolored.set(source, {key, canvas}); return canvas;
}

function drawRaster(ctx, layer, source, scale) {
  source = recoloredSource(source, layer.colorMap);
  const [sx, sy, sw, sh] = sourceRect(layer), w = layer.width, h = layer.height, tint = warmthTint(layer.adjust);
  const filter = filterString(layer.adjust, scale);
  const vignette = Number(layer.adjust?.vignette) || 0;
  if (!tint) {
    ctx.filter = filter; ctx.drawImage(source, sx, sy, sw, sh, -w / 2, -h / 2, w, h); ctx.filter = 'none';
  } else {
    // Warmth: draw the adjusted layer offscreen, tint it with soft light, then restore its transparency (preserving blur).
    const pw = Math.max(1, Math.min(MAX_SIDE, Math.round(w * scale))), ph = Math.max(1, Math.min(MAX_SIDE, Math.round(h * scale)));
    const {canvas, ctx: s} = scratchCanvas(pw, ph);
    s.filter = filter; s.drawImage(source, sx, sy, sw, sh, 0, 0, pw, ph); s.filter = 'none';
    s.globalCompositeOperation = 'soft-light'; s.globalAlpha = tint.alpha; s.fillStyle = tint.color; s.fillRect(0, 0, pw, ph);
    s.globalAlpha = 1; s.globalCompositeOperation = 'destination-in';
    if (layer.adjust?.blur) s.filter = `blur(${(layer.adjust.blur * scale).toFixed(2)}px)`;
    s.drawImage(source, sx, sy, sw, sh, 0, 0, pw, ph); s.filter = 'none';
    ctx.drawImage(canvas, 0, 0, pw, ph, -w / 2, -h / 2, w, h);
  }
  if (vignette > 0) {
    const r = Math.hypot(w, h) * 0.55;
    const grad = ctx.createRadialGradient(0, 0, r * 0.35, 0, 0, r);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, `rgba(0,0,0,${(vignette / 100 * 0.85).toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(-w / 2, -h / 2, w, h);
  }
}

function drawText(ctx, layer) {
  ctx.font = fontString(layer); ctx.fillStyle = layer.color; ctx.textBaseline = 'middle';
  ctx.textAlign = layer.align === 'left' ? 'left' : layer.align === 'right' ? 'right' : 'center';
  if (layer.shadow) { ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = layer.size * 0.18; ctx.shadowOffsetY = layer.size * 0.06; }
  const lines = textLines(layer), lh = layer.size * layer.lineHeight, pad = layer.size * 0.15;
  const x = layer.align === 'left' ? -layer.width / 2 + pad : layer.align === 'right' ? layer.width / 2 - pad : 0;
  const top = -layer.height / 2 + pad + lh / 2;
  lines.forEach((line, i) => ctx.fillText(line, x, top + i * lh));
}

function drawShape(ctx, layer) {
  const w = layer.width, h = layer.height; ctx.beginPath();
  if (layer.shape === 'ellipse') ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (layer.shape === 'triangle') { ctx.moveTo(0, -h / 2); ctx.lineTo(w / 2, h / 2); ctx.lineTo(-w / 2, h / 2); ctx.closePath(); }
  else if (layer.shape === 'star') {
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + i * Math.PI / 5, rad = i % 2 === 0 ? 0.5 : 0.22;
      const px = Math.cos(ang) * w * rad, py = Math.sin(ang) * h * rad;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else if (layer.shape === 'polygon') {
    for (let i = 0; i < 6; i++) {
      const ang = -Math.PI / 2 + i * Math.PI / 3;
      const px = Math.cos(ang) * w * 0.5, py = Math.sin(ang) * h * 0.5;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else if (layer.shape === 'arrow') {
    ctx.moveTo(-w / 2, -h * 0.22); ctx.lineTo(w * 0.08, -h * 0.22); ctx.lineTo(w * 0.08, -h / 2);
    ctx.lineTo(w / 2, 0); ctx.lineTo(w * 0.08, h / 2); ctx.lineTo(w * 0.08, h * 0.22);
    ctx.lineTo(-w / 2, h * 0.22); ctx.closePath();
  } else if (layer.shape === 'pill') {
    ctx.roundRect(-w / 2, -h / 2, w, h, Math.min(w, h) / 2);
  } else if (layer.shape === 'line') { ctx.rect(-w / 2, -h / 2, w, h); }
  else ctx.roundRect(-w / 2, -h / 2, w, h, Math.min(layer.radius || 0, w / 2, h / 2));
  if (layer.fill && layer.fill !== 'none') { ctx.fillStyle = layer.fill; ctx.fill(); }
  if (layer.strokeWidth > 0) { ctx.lineWidth = layer.strokeWidth; ctx.strokeStyle = layer.stroke; ctx.stroke(); }
}

/** Draw one layer in document coordinates. scale is document→device pixels (for blur radius and warmth buffers). */
export function drawLayer(ctx, layer, assets, scale = 1) {
  if (!layer.visible || layer.opacity <= 0) return;
  const maskSource = layer.mask ? assets.get(layer.mask) : null;
  ctx.save();
  ctx.globalAlpha = layer.opacity; ctx.globalCompositeOperation = BLEND[layer.blend] || layer.blend || 'source-over';
  ctx.translate(layer.x + layer.width / 2, layer.y + layer.height / 2); ctx.rotate(layer.rotation * Math.PI / 180); ctx.scale(layer.flipX ? -1 : 1, layer.flipY ? -1 : 1);
  if (maskSource) {
    const pw = Math.max(1, Math.min(MAX_SIDE, Math.round(layer.width * scale))), ph = Math.max(1, Math.min(MAX_SIDE, Math.round(layer.height * scale)));
    const {canvas, ctx: s} = scratchCanvas(pw, ph);
    s.save(); s.translate(pw / 2, ph / 2); s.scale(pw / layer.width, ph / layer.height);
    if (layer.type === 'image' || layer.type === 'paint') { const source = assets.get(layer.asset); if (source) drawRaster(s, layer, source, scale); }
    else if (layer.type === 'text') drawText(s, layer);
    else if (layer.type === 'shape') drawShape(s, layer);
    s.restore();
    s.globalCompositeOperation = 'destination-in'; s.drawImage(maskSource, 0, 0, pw, ph);
    ctx.drawImage(canvas, 0, 0, pw, ph, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
  } else {
    if (layer.type === 'image' || layer.type === 'paint') { const source = assets.get(layer.asset); if (source) drawRaster(ctx, layer, source, scale); }
    else if (layer.type === 'text') drawText(ctx, layer);
    else if (layer.type === 'shape') drawShape(ctx, layer);
  }
  ctx.restore();
}

/** Composite the document. The caller sets the base transform (document units → canvas pixels). */
export function drawDocument(ctx, doc, assets, {scale = 1, skip} = {}) {
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, doc.width, doc.height); ctx.clip();
  if (doc.background) { ctx.fillStyle = doc.background; ctx.fillRect(0, 0, doc.width, doc.height); }
  for (const layer of doc.layers) if (layer.id !== skip) drawLayer(ctx, layer, assets, scale);
  ctx.restore();
}

/** Render the whole document at full size into a new canvas (export, eyedropper, flatten). */
export function renderDocument(doc, assets, {background} = {}) {
  const canvas = document.createElement('canvas'); canvas.width = doc.width; canvas.height = doc.height;
  const ctx = canvas.getContext('2d');
  if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, doc.width, doc.height); }
  drawDocument(ctx, doc, assets, {scale: 1}); return canvas;
}

/** A small preview of one raster layer with different adjustments (Filters tab tiles). */
export function renderThumb(source, layer, adjust, size = 96) {
  const canvas = document.createElement('canvas'), ratio = layer.sourceWidth / layer.sourceHeight;
  canvas.width = ratio >= 1 ? size : Math.round(size * ratio); canvas.height = ratio >= 1 ? Math.round(size / ratio) : size;
  const ctx = canvas.getContext('2d'), thumbLayer = {...layer, adjust, x: 0, y: 0, width: canvas.width, height: canvas.height, rotation: 0, opacity: 1, blend: 'normal', visible: true, crop: DEFAULT_CROP};
  drawLayer(ctx, thumbLayer, new Map([[layer.asset, source]]), 1);
  return canvas;
}

export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(Error('This image could not be encoded.'))), type, quality));
}

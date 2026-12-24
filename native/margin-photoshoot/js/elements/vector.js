// Vector specification validation and Canvas 2D rendering for Margin Photoshoot Elements.
// Implements the shared module contract v1: validateVector(spec) and drawVector(ctx, spec, resolvePaint).

export const MAX_VECTOR_PATHS = 128;
export const MAX_PATH_LENGTH = 32768;
export const MAX_COMMANDS_PER_PATH = 2000;
export const MAX_VECTOR_NAME_LENGTH = 120;

const HEX6_RE = /^#[0-9a-f]{6}$/i;
const ABSOLUTE_CMD_PARAMS = Object.freeze({
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  A: 7,
  Z: 0,
});

// Tokenize SVG path data into command letters and numeric arguments.
// Rejects any unexpected characters or relative (lowercase) commands.
const PATH_TOKEN_RE = /([A-Za-z])|([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|([\s,]+)|(.)/g;

export function tokenizeAbsolutePath(d) {
  if (typeof d !== 'string' || d.length === 0 || d.length > MAX_PATH_LENGTH) return null;
  const commands = [];
  let currentCmd = null;
  let args = [];
  let commandCount = 0;

  const flush = () => {
    if (!currentCmd) return true;
    const arity = ABSOLUTE_CMD_PARAMS[currentCmd];
    if (arity === 0) {
      if (args.length !== 0) return false;
      commands.push({cmd: currentCmd, args: []});
      commandCount++;
      return commandCount <= MAX_COMMANDS_PER_PATH;
    }
    if (args.length === 0 || args.length % arity !== 0) return false;
    for (let i = 0; i < args.length; i += arity) {
      const slice = args.slice(i, i + arity);
      // After M, subsequent coordinate pairs are treated as implicit L per SVG spec.
      const cmd = currentCmd === 'M' && i > 0 ? 'L' : currentCmd;
      if (cmd === 'A') {
        if ((slice[3] !== 0 && slice[3] !== 1) || (slice[4] !== 0 && slice[4] !== 1)) return false;
        if (slice[0] < 0 || slice[1] < 0) return false;
      }
      commands.push({cmd, args: slice});
      commandCount++;
      if (commandCount > MAX_COMMANDS_PER_PATH) return false;
    }
    return true;
  };

  PATH_TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = PATH_TOKEN_RE.exec(d)) !== null) {
    const [, letter, number, sep, invalid] = match;
    if (invalid) return null;
    if (sep) continue;
    if (letter) {
      if (!(letter in ABSOLUTE_CMD_PARAMS)) return null;
      if (!flush()) return null;
      currentCmd = letter;
      args = [];
    } else if (number !== undefined) {
      if (!currentCmd) return null;
      const val = Number(number);
      if (!Number.isFinite(val)) return null;
      args.push(val);
    }
  }
  if (!flush()) return null;
  if (commands.length === 0 || commands[0].cmd !== 'M') return null;
  return commands;
}

export function isValidColorValue(value) {
  return value === 'none' || (typeof value === 'string' && HEX6_RE.test(value));
}

export function isValidAbsolutePathData(d) {
  return tokenizeAbsolutePath(d) !== null;
}

/**
 * Validate a vector spec against the Margin Photoshoot shared module contract v1.
 * Accepts `{kind: 'vector', name, viewBox, paths}` or a vector layer object omitting `kind`.
 */
export function validateVector(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
  if (spec.kind !== undefined && spec.kind !== 'vector') return false;

  if (typeof spec.name !== 'string') return false;
  const trimmedName = spec.name.trim();
  if (trimmedName.length === 0 || trimmedName.length > MAX_VECTOR_NAME_LENGTH) return false;
  if (/[\u0000-\u001f]/.test(trimmedName)) return false;

  if (!Array.isArray(spec.viewBox) || spec.viewBox.length !== 4) return false;
  const [vx, vy, vw, vh] = spec.viewBox;
  if (
    typeof vx !== 'number' || typeof vy !== 'number' ||
    typeof vw !== 'number' || typeof vh !== 'number' ||
    !Number.isFinite(vx) || !Number.isFinite(vy) ||
    !Number.isFinite(vw) || !Number.isFinite(vh) ||
    vw <= 0 || vh <= 0 || vw > 100000 || vh > 100000
  ) {
    return false;
  }

  if (!Array.isArray(spec.paths) || spec.paths.length === 0 || spec.paths.length > MAX_VECTOR_PATHS) {
    return false;
  }

  for (let i = 0; i < spec.paths.length; i++) {
    const p = spec.paths[i];
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
    if (!isValidColorValue(p.fill)) return false;
    if (!isValidColorValue(p.stroke)) return false;
    if (typeof p.strokeWidth !== 'number' || !Number.isFinite(p.strokeWidth) || p.strokeWidth < 0 || p.strokeWidth > 10000) {
      return false;
    }
    if (p.fillRule !== 'nonzero' && p.fillRule !== 'evenodd') return false;
    if (!isValidAbsolutePathData(p.d)) return false;
  }

  return true;
}

// Convert SVG elliptical arc endpoint parameterization to cubic bezier segments.
export function arcToCubics(x1, y1, rx, ry, xAxisRotationDeg, largeArcFlag, sweepFlag, x2, y2) {
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) {
    return [[x2, y2, x2, y2, x2, y2]];
  }
  const phi = (xAxisRotationDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  let rxi = Math.abs(rx);
  let ryi = Math.abs(ry);
  const lambda = (x1p * x1p) / (rxi * rxi) + (y1p * y1p) / (ryi * ryi);
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rxi *= scale;
    ryi *= scale;
  }

  const rxSq = rxi * rxi;
  const rySq = ryi * ryi;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;
  const num = Math.max(0, rxSq * rySq - rxSq * y1pSq - rySq * x1pSq);
  const den = rxSq * y1pSq + rySq * x1pSq;
  const coef = (largeArcFlag === sweepFlag ? -1 : 1) * (den === 0 ? 0 : Math.sqrt(num / den));
  const cxp = coef * ((rxi * y1p) / ryi);
  const cyp = coef * (-(ryi * x1p) / rxi);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const vecAngle = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const cos = Math.max(-1, Math.min(1, len === 0 ? 1 : dot / len));
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(cos);
  };

  const ux = (x1p - cxp) / rxi;
  const uy = (y1p - cyp) / ryi;
  const vx = (-x1p - cxp) / rxi;
  const vy = (-y1p - cyp) / ryi;

  let theta1 = vecAngle(1, 0, ux, uy);
  let dTheta = vecAngle(ux, uy, vx, vy);
  if (!sweepFlag && dTheta > 0) dTheta -= Math.PI * 2;
  if (sweepFlag && dTheta < 0) dTheta += Math.PI * 2;

  const segs = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2)));
  const delta = dTheta / segs;
  const alpha = (4 / 3) * Math.tan(delta / 4);
  const out = [];

  for (let i = 0; i < segs; i++) {
    const t1 = theta1 + i * delta;
    const t2 = t1 + delta;
    const cos1 = Math.cos(t1), sin1 = Math.sin(t1);
    const cos2 = Math.cos(t2), sin2 = Math.sin(t2);

    const e1x = cos1 - alpha * sin1;
    const e1y = sin1 + alpha * cos1;
    const e2x = cos2 + alpha * sin2;
    const e2y = sin2 - alpha * cos2;

    const map = (px, py) => [
      cosPhi * rxi * px - sinPhi * ryi * py + cx,
      sinPhi * rxi * px + cosPhi * ryi * py + cy,
    ];

    const [c1x, c1y] = map(e1x, e1y);
    const [c2x, c2y] = map(e2x, e2y);
    const [ex, ey] = map(cos2, sin2);
    out.push([c1x, c1y, c2x, c2y, ex, ey]);
  }
  return out;
}

function traceAbsolutePathOnContext(ctx, d) {
  const cmds = tokenizeAbsolutePath(d);
  if (!cmds) return false;
  ctx.beginPath();
  let x = 0, y = 0, startX = 0, startY = 0;
  let lastCx = 0, lastCy = 0, lastCmd = '';

  for (const {cmd, args} of cmds) {
    if (cmd === 'M') {
      x = args[0]; y = args[1]; startX = x; startY = y;
      ctx.moveTo(x, y);
    } else if (cmd === 'L') {
      x = args[0]; y = args[1];
      ctx.lineTo(x, y);
    } else if (cmd === 'H') {
      x = args[0];
      ctx.lineTo(x, y);
    } else if (cmd === 'V') {
      y = args[0];
      ctx.lineTo(x, y);
    } else if (cmd === 'C') {
      ctx.bezierCurveTo(args[0], args[1], args[2], args[3], args[4], args[5]);
      lastCx = args[2]; lastCy = args[3];
      x = args[4]; y = args[5];
    } else if (cmd === 'S') {
      const c1x = (lastCmd === 'C' || lastCmd === 'S') ? 2 * x - lastCx : x;
      const c1y = (lastCmd === 'C' || lastCmd === 'S') ? 2 * y - lastCy : y;
      ctx.bezierCurveTo(c1x, c1y, args[0], args[1], args[2], args[3]);
      lastCx = args[0]; lastCy = args[1];
      x = args[2]; y = args[3];
    } else if (cmd === 'Q') {
      ctx.quadraticCurveTo(args[0], args[1], args[2], args[3]);
      lastCx = args[0]; lastCy = args[1];
      x = args[2]; y = args[3];
    } else if (cmd === 'T') {
      const c1x = (lastCmd === 'Q' || lastCmd === 'T') ? 2 * x - lastCx : x;
      const c1y = (lastCmd === 'Q' || lastCmd === 'T') ? 2 * y - lastCy : y;
      ctx.quadraticCurveTo(c1x, c1y, args[0], args[1]);
      lastCx = c1x; lastCy = c1y;
      x = args[0]; y = args[1];
    } else if (cmd === 'A') {
      const cubics = arcToCubics(x, y, args[0], args[1], args[2], args[3], args[4], args[5], args[6]);
      for (const [c1x, c1y, c2x, c2y, ex, ey] of cubics) {
        ctx.bezierCurveTo(c1x, c1y, c2x, c2y, ex, ey);
      }
      x = args[5]; y = args[6];
    } else if (cmd === 'Z') {
      ctx.closePath();
      x = startX; y = startY;
    }
    lastCmd = cmd;
  }
  return true;
}

/**
 * Draw a validated vector spec in its viewBox coordinate space.
 * Calls resolvePaint(hex, pathIndex, 'fill' | 'stroke') for each visible paint.
 */
export function drawVector(ctx, spec, resolvePaint) {
  if (!ctx || !validateVector(spec)) return false;
  const resolve = typeof resolvePaint === 'function' ? resolvePaint : (hex => hex);
  const usePath2D = typeof Path2D === 'function';

  for (let i = 0; i < spec.paths.length; i++) {
    const p = spec.paths[i];
    const hasFill = p.fill !== 'none';
    const hasStroke = p.stroke !== 'none' && p.strokeWidth > 0;
    if (!hasFill && !hasStroke) continue;

    if (usePath2D) {
      const path2d = new Path2D(p.d);
      if (hasFill) {
        const paint = resolve(p.fill, i, 'fill');
        if (paint != null && paint !== 'none') {
          ctx.fillStyle = paint;
          ctx.fill(path2d, p.fillRule);
        }
      }
      if (hasStroke) {
        const paint = resolve(p.stroke, i, 'stroke');
        if (paint != null && paint !== 'none') {
          ctx.strokeStyle = paint;
          ctx.lineWidth = p.strokeWidth;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.stroke(path2d);
        }
      }
    } else {
      traceAbsolutePathOnContext(ctx, p.d);
      if (hasFill) {
        const paint = resolve(p.fill, i, 'fill');
        if (paint != null && paint !== 'none') {
          ctx.fillStyle = paint;
          ctx.fill(p.fillRule);
        }
      }
      if (hasStroke) {
        const paint = resolve(p.stroke, i, 'stroke');
        if (paint != null && paint !== 'none') {
          ctx.strokeStyle = paint;
          ctx.lineWidth = p.strokeWidth;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.stroke();
        }
      }
    }
  }
  return true;
}

/**
 * Extract unique 6-digit hex colours used in a vector spec (fills and visible strokes).
 */
export function extractVectorColors(spec) {
  if (!validateVector(spec)) return [];
  const seen = new Set();
  for (const p of spec.paths) {
    if (p.fill !== 'none') seen.add(p.fill.toLowerCase());
    if (p.stroke !== 'none' && p.strokeWidth > 0) seen.add(p.stroke.toLowerCase());
  }
  return [...seen];
}

/**
 * Draw a native shape spec (compatible with model.js shapeLayer) inside a target box.
 */
function drawNativeShapePreview(ctx, spec, boxW, boxH, pad) {
  const aspectW = spec.width || 100;
  const aspectH = spec.height || 100;
  const availW = Math.max(1, boxW - pad * 2);
  const availH = Math.max(1, boxH - pad * 2);
  const scale = Math.min(availW / aspectW, availH / aspectH);
  const w = Math.max(2, aspectW * scale);
  const h = Math.max(2, aspectH * scale);

  ctx.save();
  ctx.translate(boxW / 2, boxH / 2);
  ctx.beginPath();
  if (spec.shape === 'ellipse') {
    ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else if (spec.shape === 'triangle') {
    ctx.moveTo(0, -h / 2);
    ctx.lineTo(w / 2, h / 2);
    ctx.lineTo(-w / 2, h / 2);
    ctx.closePath();
  } else if (spec.shape === 'star') {
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI) / 5;
      const rad = i % 2 === 0 ? 0.5 : 0.22;
      const px = Math.cos(ang) * w * rad;
      const py = Math.sin(ang) * h * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else if (spec.shape === 'polygon') {
    for (let i = 0; i < 6; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI) / 3;
      const px = Math.cos(ang) * w * 0.5;
      const py = Math.sin(ang) * h * 0.5;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else if (spec.shape === 'arrow') {
    ctx.moveTo(-w / 2, -h * 0.22);
    ctx.lineTo(w * 0.08, -h * 0.22);
    ctx.lineTo(w * 0.08, -h / 2);
    ctx.lineTo(w / 2, 0);
    ctx.lineTo(w * 0.08, h / 2);
    ctx.lineTo(w * 0.08, h * 0.22);
    ctx.lineTo(-w / 2, h * 0.22);
    ctx.closePath();
  } else if (spec.shape === 'pill') {
    const r = Math.min(w, h) / 2;
    if (ctx.roundRect) ctx.roundRect(-w / 2, -h / 2, w, h, r);
    else ctx.rect(-w / 2, -h / 2, w, h);
  } else if (spec.shape === 'line') {
    const lh = Math.max(3, h);
    ctx.rect(-w / 2, -lh / 2, w, lh);
  } else {
    const r = Math.min((spec.radius || 0) * scale, w / 2, h / 2);
    if (ctx.roundRect) ctx.roundRect(-w / 2, -h / 2, w, h, r);
    else ctx.rect(-w / 2, -h / 2, w, h);
  }

  const fill = spec.fill || '#5e18ea';
  if (fill !== 'none') {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  // Subtle light border on very dark fills (e.g. Banner #000000) so it stands out in dark UI
  if (fill.toLowerCase() === '#000000' || fill.toLowerCase() === '#111318') {
    ctx.strokeStyle = '#6f7785';
    ctx.lineWidth = 1.25;
    ctx.stroke();
  } else if (spec.strokeWidth > 0 && spec.stroke && spec.stroke !== 'none') {
    ctx.strokeStyle = spec.stroke;
    ctx.lineWidth = Math.max(1, spec.strokeWidth * scale);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Render an element preview (native shape or vector) centered in a canvas of (width x height).
 */
export function drawElementPreview(ctx, spec, width, height, {padding = 6, resolvePaint} = {}) {
  if (!ctx || !spec) return false;
  ctx.clearRect(0, 0, width, height);
  if (spec.kind === 'shape') {
    drawNativeShapePreview(ctx, spec, width, height, padding);
    return true;
  }
  if (!validateVector(spec)) return false;
  const [vx, vy, vw, vh] = spec.viewBox;
  const availW = Math.max(1, width - padding * 2);
  const availH = Math.max(1, height - padding * 2);
  const scale = Math.min(availW / vw, availH / vh);
  const ox = (width - vw * scale) / 2 - vx * scale;
  const oy = (height - vh * scale) / 2 - vy * scale;

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);
  const ok = drawVector(ctx, spec, resolvePaint);
  ctx.restore();
  return ok;
}

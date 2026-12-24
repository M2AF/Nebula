// Safe, pure-JS SVG parser and sanitizer for Margin Photoshoot Elements.
// Parses untrusted SVG text without touching DOM/innerHTML, rejects executable content and
// external references, flattens transforms, converts shapes to absolute SVG paths, and
// outputs a contract-validated plain JSON vector spec.

import {
  MAX_VECTOR_PATHS,
  MAX_PATH_LENGTH,
  MAX_COMMANDS_PER_PATH,
  MAX_VECTOR_NAME_LENGTH,
  arcToCubics,
  validateVector,
} from './vector.js';

export const MAX_SVG_BYTES = 256 * 1024;
export const MAX_XML_NODES = 300;
export const MAX_XML_DEPTH = 16;

const FORBIDDEN_TAGS = new Set([
  'script', 'foreignobject', 'iframe', 'object', 'embed', 'applet',
  'audio', 'video', 'source', 'track', 'canvas', 'portal', 'frame', 'frameset',
  'animate', 'animatemotion', 'animatetransform', 'animatecolor', 'set', 'mpath',
  'handler', 'listener', 'image', 'feimage', 'use', 'style', 'link', 'meta',
  'base', 'form', 'input', 'textarea', 'button', 'select', 'a',
]);

const ALLOWED_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'title', 'desc', 'defs', 'metadata',
]);

const FORBIDDEN_URL_RE = /\b(?:javascript|vbscript|data|http|https|file|ftp|blob)\s*:/i;
const CSS_URL_RE = /url\s*\(|@import|expression\s*\(|-moz-binding|behavior\s*:/i;

const NAMED_COLORS = Object.freeze({
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff',
  yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff',
  gray: '#808080', grey: '#808080', silver: '#c0c0c0', maroon: '#800000', olive: '#808000',
  lime: '#00ff00', teal: '#008080', navy: '#000080', purple: '#800080', orange: '#ffa500',
  pink: '#ffc0cb', gold: '#ffd700', coral: '#ff7f50', crimson: '#dc143c', indigo: '#4b0082',
  violet: '#ee82ee', turquoise: '#40e0d0', salmon: '#fa8072', khaki: '#f0e68c', plum: '#dda0dd',
  orchid: '#da70d6', tomato: '#ff6347', chocolate: '#d2691e', tan: '#d2b48c', beige: '#f5f5dc',
  ivory: '#fffff0', lavender: '#e6e6fa', mintcream: '#f5fffa', slategray: '#708090',
  slategrey: '#708090', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3', dimgray: '#696969', dimgrey: '#696969', skyblue: '#87ceeb',
  steelblue: '#4682b4', royalblue: '#4169e1', dodgerblue: '#1e90ff', deepskyblue: '#00bfff',
  forestgreen: '#228b22', seagreen: '#2e8b57', mediumseagreen: '#3cb371', darkgreen: '#006400',
  darkred: '#8b0000', darkblue: '#00008b', darkorange: '#ff8c00', darkviolet: '#9400d3',
  rebeccapurple: '#663399', brown: '#a52a2a', sienna: '#a0522d', peru: '#cd853f',
  wheat: '#f5deb3', snow: '#fffafa', whitesmoke: '#f5f5f5', gainsboro: '#dcdcdc',
});

const fmt = n => {
  if (!Number.isFinite(n)) return '0';
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};

// 2D affine matrix [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f
const IDENTITY = [1, 0, 0, 1, 0, 0];

function mulMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyPoint(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function matrixScaleFactor(m) {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  const s = Math.sqrt(sx * sy);
  return Number.isFinite(s) && s > 0 ? s : 1;
}

function isIdentity(m) {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
}

function parseTransform(str) {
  if (!str || typeof str !== 'string') return IDENTITY;
  let mat = IDENTITY;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match;
  while ((match = re.exec(str)) !== null) {
    const fn = match[1].toLowerCase();
    const nums = (match[2].match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) || []).map(Number);
    if (nums.some(n => !Number.isFinite(n))) continue;
    let t = IDENTITY;
    if (fn === 'translate' && nums.length >= 1) {
      t = [1, 0, 0, 1, nums[0], nums[1] || 0];
    } else if (fn === 'scale' && nums.length >= 1) {
      t = [nums[0], 0, 0, nums.length >= 2 ? nums[1] : nums[0], 0, 0];
    } else if (fn === 'rotate' && nums.length >= 1) {
      const rad = (nums[0] * Math.PI) / 180;
      const c = Math.cos(rad), s = Math.sin(rad);
      if (nums.length >= 3) {
        const cx = nums[1], cy = nums[2];
        t = mulMatrix([1, 0, 0, 1, cx, cy], mulMatrix([c, s, -s, c, 0, 0], [1, 0, 0, 1, -cx, -cy]));
      } else {
        t = [c, s, -s, c, 0, 0];
      }
    } else if (fn === 'skewx' && nums.length >= 1) {
      t = [1, 0, Math.tan((nums[0] * Math.PI) / 180), 1, 0, 0];
    } else if (fn === 'skewy' && nums.length >= 1) {
      t = [1, Math.tan((nums[0] * Math.PI) / 180), 0, 1, 0, 0];
    } else if (fn === 'matrix' && nums.length >= 6) {
      t = nums.slice(0, 6);
    }
    mat = mulMatrix(mat, t);
  }
  return mat;
}

function normalizeColor(raw, fallback = null) {
  if (raw == null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (!s || s === 'inherit') return fallback;
  if (s === 'none' || s === 'transparent') return 'none';
  if (s === 'currentcolor') return '#ffffff';
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{8}$/.test(s)) {
    const alpha = parseInt(s.slice(7, 9), 16);
    return alpha === 0 ? 'none' : s.slice(0, 7);
  }
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  if (/^#[0-9a-f]{4}$/.test(s)) {
    const alpha = parseInt(s[4] + s[4], 16);
    if (alpha === 0) return 'none';
    return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  if (s in NAMED_COLORS) return NAMED_COLORS[s];
  const rgb = /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(s);
  if (rgb) {
    const chan = v => {
      const n = v.endsWith('%') ? (parseFloat(v) / 100) * 255 : parseFloat(v);
      return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    };
    if (rgb[4] !== undefined) {
      const a = rgb[4].endsWith('%') ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]);
      if (a <= 0) return 'none';
    }
    return '#' + chan(rgb[1]) + chan(rgb[2]) + chan(rgb[3]);
  }
  return fallback;
}

function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

// Parse inline style="" attribute safely, rejecting url(), @import, expression(), etc.
function parseInlineStyle(styleStr) {
  if (!styleStr) return {ok: true, props: {}};
  if (CSS_URL_RE.test(styleStr) || FORBIDDEN_URL_RE.test(styleStr)) {
    return {ok: false, error: 'SVG contains disallowed CSS url() or external reference in style attribute.'};
  }
  const props = {};
  for (const part of styleStr.split(';')) {
    const idx = part.indexOf(':');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (!key || !val) continue;
    if (CSS_URL_RE.test(val) || FORBIDDEN_URL_RE.test(val)) {
      return {ok: false, error: `SVG style property "${key}" contains an unsafe reference.`};
    }
    props[key] = val;
  }
  return {ok: true, props};
}

// Bounded pure-JS XML parser for SVG documents.
function parseXmlSafe(source) {
  if (typeof source !== 'string') return {ok: false, error: 'SVG input must be a string.'};
  const byteLen = new TextEncoder().encode(source).length;
  if (byteLen === 0) return {ok: false, error: 'SVG file is empty.'};
  if (byteLen > MAX_SVG_BYTES) {
    return {ok: false, error: `SVG file exceeds maximum allowed size (${MAX_SVG_BYTES / 1024} KB).`};
  }

  // Strip BOM
  let s = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;

  // Reject DOCTYPE / ENTITY / xml-stylesheet upfront (blocks XXE & external stylesheets)
  if (/<!\s*DOCTYPE\b/i.test(s) || /<!\s*ENTITY\b/i.test(s)) {
    return {ok: false, error: 'SVG DOCTYPE and ENTITY declarations are not allowed.'};
  }
  if (/<\?\s*xml-stylesheet\b/i.test(s)) {
    return {ok: false, error: 'External XML stylesheets are not allowed.'};
  }
  if (/<!\[CDATA\[/i.test(s)) {
    return {ok: false, error: 'CDATA sections are not allowed in SVG uploads.'};
  }

  // Remove XML comments and <?xml ...?> declaration
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<\?xml\b[^?]*\?>/gi, '');
  if (/<\?/.test(s)) {
    return {ok: false, error: 'XML processing instructions are not allowed.'};
  }

  const root = {tag: '#root', attrs: {}, children: [], text: ''};
  const stack = [root];
  let nodeCount = 0;
  let pos = 0;
  const len = s.length;

  while (pos < len) {
    const lt = s.indexOf('<', pos);
    if (lt < 0) {
      const tail = s.slice(pos).trim();
      if (tail && stack.length > 1) stack[stack.length - 1].text += decodeXmlEntities(tail);
      break;
    }
    if (lt > pos) {
      const text = s.slice(pos, lt).trim();
      if (text && stack.length > 1) stack[stack.length - 1].text += decodeXmlEntities(text);
    }

    // Closing tag
    if (s[lt + 1] === '/') {
      const gt = s.indexOf('>', lt + 2);
      if (gt < 0) return {ok: false, error: 'Malformed SVG: unclosed closing tag.'};
      const rawTag = s.slice(lt + 2, gt).trim();
      const tag = rawTag.includes(':') ? rawTag.split(':').pop().toLowerCase() : rawTag.toLowerCase();
      if (stack.length <= 1 || stack[stack.length - 1].tag !== tag) {
        return {ok: false, error: `Malformed SVG: mismatched closing tag </${tag}>.`};
      }
      stack.pop();
      pos = gt + 1;
      continue;
    }

    // Opening tag
    let i = lt + 1;
    while (i < len && /[\s]/.test(s[i])) i++;
    const tagStart = i;
    while (i < len && /[A-Za-z0-9_:-]/.test(s[i])) i++;
    const rawTag = s.slice(tagStart, i);
    if (!rawTag) return {ok: false, error: 'Malformed SVG: missing tag name.'};
    const tag = rawTag.includes(':') ? rawTag.split(':').pop().toLowerCase() : rawTag.toLowerCase();

    if (FORBIDDEN_TAGS.has(tag)) {
      return {ok: false, error: `Disallowed SVG element <${tag}> rejected for security.`};
    }

    nodeCount++;
    if (nodeCount > MAX_XML_NODES) {
      return {ok: false, error: `SVG exceeds maximum element count (${MAX_XML_NODES}).`};
    }

    const attrs = {};
    let selfClosing = false;
    while (i < len) {
      while (i < len && /\s/.test(s[i])) i++;
      if (i >= len) return {ok: false, error: 'Malformed SVG: unexpected end inside tag.'};
      if (s[i] === '>') { i++; break; }
      if (s[i] === '/' && s[i + 1] === '>') { selfClosing = true; i += 2; break; }

      const attrStart = i;
      while (i < len && /[A-Za-z0-9_:-]/.test(s[i])) i++;
      const rawAttr = s.slice(attrStart, i).toLowerCase();
      if (!rawAttr) return {ok: false, error: 'Malformed SVG: invalid attribute name.'};
      while (i < len && /\s/.test(s[i])) i++;
      let val = '';
      if (s[i] === '=') {
        i++;
        while (i < len && /\s/.test(s[i])) i++;
        const quote = s[i];
        if (quote !== '"' && quote !== "'") {
          return {ok: false, error: `Malformed SVG: unquoted attribute "${rawAttr}".`};
        }
        i++;
        const valStart = i;
        while (i < len && s[i] !== quote) i++;
        if (i >= len) return {ok: false, error: `Malformed SVG: unclosed quote for "${rawAttr}".`};
        val = decodeXmlEntities(s.slice(valStart, i));
        i++;
      }

      // Security checks on attributes
      if (rawAttr.startsWith('on')) {
        return {ok: false, error: `Disallowed event handler attribute "${rawAttr}" rejected.`};
      }
      if (rawAttr === 'href' || rawAttr === 'xlink:href' || rawAttr === 'src') {
        return {ok: false, error: `External or linked reference attribute "${rawAttr}" is not allowed.`};
      }
      if (rawAttr !== 'xmlns' && !rawAttr.startsWith('xmlns:') && (FORBIDDEN_URL_RE.test(val) || CSS_URL_RE.test(val))) {
        return {ok: false, error: `Unsafe reference in attribute "${rawAttr}" rejected.`};
      }
      attrs[rawAttr] = val;
    }

    const node = {tag, attrs, children: [], text: ''};
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      if (stack.length >= MAX_XML_DEPTH + 1) {
        return {ok: false, error: `SVG exceeds maximum nesting depth (${MAX_XML_DEPTH}).`};
      }
      stack.push(node);
    }
    pos = i;
  }

  if (stack.length !== 1) {
    return {ok: false, error: `Malformed SVG: unclosed <${stack[stack.length - 1].tag}> tag.`};
  }
  const svgNode = root.children.find(c => c.tag === 'svg');
  if (!svgNode) return {ok: false, error: 'No root <svg> element found.'};
  return {ok: true, svg: svgNode};
}

// Parse arbitrary SVG path data (including relative commands) and transform every coordinate
// through matrix `m`, emitting strictly absolute uppercase commands (M, L, C, Q, Z).
const ANY_PATH_TOKEN_RE = /([A-Za-z])|([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|([\s,]+)|(.)/g;
const ALL_ARITIES = {
  M: 2, m: 2, L: 2, l: 2, H: 1, h: 1, V: 1, v: 1,
  C: 6, c: 6, S: 4, s: 4, Q: 4, q: 4, T: 2, t: 2, A: 7, a: 7, Z: 0, z: 0,
};

function normalizeAndTransformPath(rawD, m) {
  if (typeof rawD !== 'string' || !rawD.trim()) return null;
  if (rawD.length > MAX_PATH_LENGTH * 2) return null;

  const rawTokens = [];
  let curCmd = null;
  let curArgs = [];

  const pushRaw = () => {
    if (!curCmd) return true;
    const arity = ALL_ARITIES[curCmd];
    if (arity === 0) {
      if (curArgs.length !== 0) return false;
      rawTokens.push({cmd: curCmd, args: []});
      return true;
    }
    if (curArgs.length === 0 || curArgs.length % arity !== 0) return false;
    for (let i = 0; i < curArgs.length; i += arity) {
      let c = curCmd;
      if (i > 0) {
        if (curCmd === 'M') c = 'L';
        else if (curCmd === 'm') c = 'l';
      }
      rawTokens.push({cmd: c, args: curArgs.slice(i, i + arity)});
    }
    return true;
  };

  ANY_PATH_TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = ANY_PATH_TOKEN_RE.exec(rawD)) !== null) {
    const [, letter, number, sep, invalid] = match;
    if (invalid) return null;
    if (sep) continue;
    if (letter) {
      if (!(letter in ALL_ARITIES)) return null;
      if (!pushRaw()) return null;
      curCmd = letter;
      curArgs = [];
    } else if (number !== undefined) {
      if (!curCmd) return null;
      const v = Number(number);
      if (!Number.isFinite(v)) return null;
      curArgs.push(v);
    }
  }
  if (!pushRaw()) return null;
  if (rawTokens.length === 0 || (rawTokens[0].cmd !== 'M' && rawTokens[0].cmd !== 'm')) return null;

  const out = [];
  let x = 0, y = 0, startX = 0, startY = 0;
  let lastCx = 0, lastCy = 0, lastCmd = '';
  let cmdCount = 0;

  const emit = part => {
    cmdCount++;
    if (cmdCount > MAX_COMMANDS_PER_PATH) return false;
    out.push(part);
    return true;
  };

  for (const {cmd, args} of rawTokens) {
    const rel = cmd === cmd.toLowerCase();
    const U = cmd.toUpperCase();

    if (U === 'M') {
      const nx = rel ? x + args[0] : args[0];
      const ny = rel ? y + args[1] : args[1];
      const [tx, ty] = applyPoint(m, nx, ny);
      if (!emit(`M${fmt(tx)} ${fmt(ty)}`)) return null;
      x = nx; y = ny; startX = nx; startY = ny;
    } else if (U === 'L') {
      const nx = rel ? x + args[0] : args[0];
      const ny = rel ? y + args[1] : args[1];
      const [tx, ty] = applyPoint(m, nx, ny);
      if (!emit(`L${fmt(tx)} ${fmt(ty)}`)) return null;
      x = nx; y = ny;
    } else if (U === 'H') {
      const nx = rel ? x + args[0] : args[0];
      const [tx, ty] = applyPoint(m, nx, y);
      if (!emit(`L${fmt(tx)} ${fmt(ty)}`)) return null;
      x = nx;
    } else if (U === 'V') {
      const ny = rel ? y + args[0] : args[0];
      const [tx, ty] = applyPoint(m, x, ny);
      if (!emit(`L${fmt(tx)} ${fmt(ty)}`)) return null;
      y = ny;
    } else if (U === 'C') {
      const c1x = rel ? x + args[0] : args[0], c1y = rel ? y + args[1] : args[1];
      const c2x = rel ? x + args[2] : args[2], c2y = rel ? y + args[3] : args[3];
      const nx = rel ? x + args[4] : args[4], ny = rel ? y + args[5] : args[5];
      const [t1x, t1y] = applyPoint(m, c1x, c1y);
      const [t2x, t2y] = applyPoint(m, c2x, c2y);
      const [tx, ty] = applyPoint(m, nx, ny);
      if (!emit(`C${fmt(t1x)} ${fmt(t1y)} ${fmt(t2x)} ${fmt(t2y)} ${fmt(tx)} ${fmt(ty)}`)) return null;
      lastCx = c2x; lastCy = c2y; x = nx; y = ny;
    } else if (U === 'S') {
      const c1x = (lastCmd === 'C' || lastCmd === 'S') ? 2 * x - lastCx : x;
      const c1y = (lastCmd === 'C' || lastCmd === 'S') ? 2 * y - lastCy : y;
      const c2x = rel ? x + args[0] : args[0], c2y = rel ? y + args[1] : args[1];
      const nx = rel ? x + args[2] : args[2], ny = rel ? y + args[3] : args[3];
      const [t1x, t1y] = applyPoint(m, c1x, c1y);
      const [t2x, t2y] = applyPoint(m, c2x, c2y);
      const [tx, ty] = applyPoint(m, nx, ny);
      if (!emit(`C${fmt(t1x)} ${fmt(t1y)} ${fmt(t2x)} ${fmt(t2y)} ${fmt(tx)} ${fmt(ty)}`)) return null;
      lastCx = c2x; lastCy = c2y; x = nx; y = ny;
    } else if (U === 'Q') {
      const cx = rel ? x + args[0] : args[0], cy = rel ? y + args[1] : args[1];
      const nx = rel ? x + args[2] : args[2], ny = rel ? y + args[3] : args[3];
      const [tcx, tcy] = applyPoint(m, cx, cy);
      const [tx, ty] = applyPoint(m, nx, ny);
      if (!emit(`Q${fmt(tcx)} ${fmt(tcy)} ${fmt(tx)} ${fmt(ty)}`)) return null;
      lastCx = cx; lastCy = cy; x = nx; y = ny;
    } else if (U === 'T') {
      const cx = (lastCmd === 'Q' || lastCmd === 'T') ? 2 * x - lastCx : x;
      const cy = (lastCmd === 'Q' || lastCmd === 'T') ? 2 * y - lastCy : y;
      const nx = rel ? x + args[0] : args[0], ny = rel ? y + args[1] : args[1];
      const [tcx, tcy] = applyPoint(m, cx, cy);
      const [tx, ty] = applyPoint(m, nx, ny);
      if (!emit(`Q${fmt(tcx)} ${fmt(tcy)} ${fmt(tx)} ${fmt(ty)}`)) return null;
      lastCx = cx; lastCy = cy; x = nx; y = ny;
    } else if (U === 'A') {
      const nx = rel ? x + args[5] : args[5];
      const ny = rel ? y + args[6] : args[6];
      const largeArc = args[3] ? 1 : 0;
      const sweep = args[4] ? 1 : 0;
      // Convert arcs to cubic Beziers so arbitrary affine transforms flatten cleanly without distortion.
      const cubics = arcToCubics(x, y, Math.abs(args[0]), Math.abs(args[1]), args[2], largeArc, sweep, nx, ny);
      for (const [c1x, c1y, c2x, c2y, ex, ey] of cubics) {
        const [t1x, t1y] = applyPoint(m, c1x, c1y);
        const [t2x, t2y] = applyPoint(m, c2x, c2y);
        const [tx, ty] = applyPoint(m, ex, ey);
        if (!emit(`C${fmt(t1x)} ${fmt(t1y)} ${fmt(t2x)} ${fmt(t2y)} ${fmt(tx)} ${fmt(ty)}`)) return null;
      }
      x = nx; y = ny;
    } else if (U === 'Z') {
      if (!emit('Z')) return null;
      x = startX; y = startY;
    }
    lastCmd = U;
  }

  const d = out.join(' ');
  return d.length <= MAX_PATH_LENGTH ? d : null;
}

function numAttr(attrs, name, fallback = 0) {
  if (!(name in attrs)) return fallback;
  const v = parseFloat(attrs[name]);
  return Number.isFinite(v) ? v : fallback;
}

function shapeNodeToPathData(node) {
  const a = node.attrs;
  if (node.tag === 'path') return a.d || null;
  if (node.tag === 'rect') {
    const x = numAttr(a, 'x', 0), y = numAttr(a, 'y', 0);
    const w = numAttr(a, 'width', 0), h = numAttr(a, 'height', 0);
    if (w <= 0 || h <= 0) return null;
    let rx = 'rx' in a ? numAttr(a, 'rx', 0) : ('ry' in a ? numAttr(a, 'ry', 0) : 0);
    let ry = 'ry' in a ? numAttr(a, 'ry', 0) : rx;
    rx = Math.max(0, Math.min(w / 2, rx));
    ry = Math.max(0, Math.min(h / 2, ry));
    if (rx === 0 || ry === 0) {
      return `M${x} ${y} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`;
    }
    return `M${x + rx} ${y} L${x + w - rx} ${y} A${rx} ${ry} 0 0 1 ${x + w} ${y + ry} L${x + w} ${y + h - ry} A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h} L${x + rx} ${y + h} A${rx} ${ry} 0 0 1 ${x} ${y + h - ry} L${x} ${y + ry} A${rx} ${ry} 0 0 1 ${x + rx} ${y} Z`;
  }
  if (node.tag === 'circle') {
    const cx = numAttr(a, 'cx', 0), cy = numAttr(a, 'cy', 0), r = numAttr(a, 'r', 0);
    if (r <= 0) return null;
    return `M${cx - r} ${cy} A${r} ${r} 0 1 0 ${cx + r} ${cy} A${r} ${r} 0 1 0 ${cx - r} ${cy} Z`;
  }
  if (node.tag === 'ellipse') {
    const cx = numAttr(a, 'cx', 0), cy = numAttr(a, 'cy', 0);
    const rx = numAttr(a, 'rx', 0), ry = numAttr(a, 'ry', 0);
    if (rx <= 0 || ry <= 0) return null;
    return `M${cx - rx} ${cy} A${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`;
  }
  if (node.tag === 'line') {
    const x1 = numAttr(a, 'x1', 0), y1 = numAttr(a, 'y1', 0);
    const x2 = numAttr(a, 'x2', 0), y2 = numAttr(a, 'y2', 0);
    return `M${x1} ${y1} L${x2} ${y2}`;
  }
  if (node.tag === 'polyline' || node.tag === 'polygon') {
    const nums = (a.points || '').match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g);
    if (!nums || nums.length < 4) return null;
    const pts = nums.map(Number);
    if (pts.some(n => !Number.isFinite(n))) return null;
    const parts = [`M${pts[0]} ${pts[1]}`];
    for (let i = 2; i + 1 < pts.length; i += 2) {
      parts.push(`L${pts[i]} ${pts[i + 1]}`);
    }
    if (node.tag === 'polygon') parts.push('Z');
    return parts.join(' ');
  }
  return null;
}

function parseViewBox(svgNode) {
  const vb = svgNode.attrs.viewbox;
  if (vb) {
    const nums = (vb.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) || []).map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
      return nums;
    }
  }
  const w = parseFloat(svgNode.attrs.width);
  const h = parseFloat(svgNode.attrs.height);
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return [0, 0, w, h];
  }
  return [0, 0, 100, 100];
}

/**
 * Safely parse untrusted SVG markup into a Margin Photoshoot vector spec.
 * Returns `{ok: true, spec, warnings}` or `{ok: false, error}`.
 */
export function parseSvgToVector(svgText, {name = 'Uploaded SVG'} = {}) {
  const parsed = parseXmlSafe(svgText);
  if (!parsed.ok) return parsed;

  const svg = parsed.svg;
  const viewBox = parseViewBox(svg);
  const paths = [];
  const warnings = [];
  let titleText = '';

  const walk = (node, inheritedStyle, parentMatrix) => {
    if (node.tag === 'defs' || node.tag === 'metadata' || node.tag === 'desc') return {ok: true};
    if (node.tag === 'title') {
      if (!titleText && node.text) titleText = node.text.trim();
      return {ok: true};
    }
    if (!ALLOWED_TAGS.has(node.tag)) {
      warnings.push(`Ignored unsupported element <${node.tag}>`);
      return {ok: true};
    }

    const inline = parseInlineStyle(node.attrs.style);
    if (!inline.ok) return inline;

    const merged = {...inheritedStyle};
    const pick = key => inline.props[key] ?? node.attrs[key];

    const rawFill = pick('fill');
    if (rawFill !== undefined) merged.fill = normalizeColor(rawFill, merged.fill);
    const rawStroke = pick('stroke');
    if (rawStroke !== undefined) merged.stroke = normalizeColor(rawStroke, merged.stroke);
    const rawSw = pick('stroke-width');
    if (rawSw !== undefined) {
      const sw = parseFloat(rawSw);
      if (Number.isFinite(sw) && sw >= 0) merged.strokeWidth = sw;
    }
    const rawFr = pick('fill-rule');
    if (rawFr === 'evenodd' || rawFr === 'nonzero') merged.fillRule = rawFr;
    const rawDisplay = pick('display');
    const rawVis = pick('visibility');
    if (rawDisplay === 'none' || rawVis === 'hidden') return {ok: true};
    const rawOpacity = pick('opacity');
    if (rawOpacity !== undefined && parseFloat(rawOpacity) <= 0) return {ok: true};

    const localMatrix = node.attrs.transform ? parseTransform(node.attrs.transform) : IDENTITY;
    const matrix = isIdentity(localMatrix) ? parentMatrix : mulMatrix(parentMatrix, localMatrix);

    if (node.tag === 'svg' || node.tag === 'g') {
      for (const child of node.children) {
        const res = walk(child, merged, matrix);
        if (!res.ok) return res;
      }
      return {ok: true};
    }

    const rawD = shapeNodeToPathData(node);
    if (!rawD) return {ok: true};

    const fill = merged.fill;
    const stroke = merged.stroke;
    const scale = matrixScaleFactor(matrix);
    const strokeWidth = stroke === 'none' ? 0 : Math.round(merged.strokeWidth * scale * 1000) / 1000;

    if (fill === 'none' && (stroke === 'none' || strokeWidth <= 0)) return {ok: true};

    if (paths.length >= MAX_VECTOR_PATHS) {
      return {ok: false, error: `SVG exceeds maximum path count (${MAX_VECTOR_PATHS}).`};
    }

    const d = normalizeAndTransformPath(rawD, matrix);
    if (!d) {
      return {ok: false, error: 'SVG contains invalid or overly complex path geometry.'};
    }

    paths.push({
      d,
      fill,
      stroke,
      strokeWidth,
      fillRule: merged.fillRule,
    });
    return {ok: true};
  };

  const defaultStyle = {
    fill: '#000000',
    stroke: 'none',
    strokeWidth: 1,
    fillRule: 'nonzero',
  };

  const walkRes = walk(svg, defaultStyle, IDENTITY);
  if (!walkRes.ok) return walkRes;

  if (paths.length === 0) {
    return {ok: false, error: 'SVG contains no visible vector shapes or paths.'};
  }

  const cleanName = (titleText || name || 'Uploaded SVG')
    .replace(/\.svg$/i, '')
    .replace(/[\u0000-\u001f]+/g, ' ')
    .trim()
    .slice(0, MAX_VECTOR_NAME_LENGTH) || 'Uploaded SVG';

  const spec = {
    kind: 'vector',
    name: cleanName,
    viewBox: viewBox.map(v => Math.round(v * 1000) / 1000),
    paths,
  };

  if (!validateVector(spec)) {
    return {ok: false, error: 'Parsed SVG failed vector contract validation.'};
  }

  return {ok: true, spec, warnings};
}

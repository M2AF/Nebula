// Browser text highlighting & visual page annotations (for both the user and Gemma/Qwen).
// Pure formatting helpers + a self-contained CSP/Trusted-Types-safe script that executes in
// Electron's isolated world (1001) without mutating the page's own DOM text nodes.

export const ANNOTATION_COLORS = Object.freeze({
  yellow: '#fde047',
  cyan: '#38bdf8',
  pink: '#f472b6',
  green: '#4ade80',
  red: '#ef4444'
});

export function resolveAnnotationColor(color, fallback = '#fde047') {
  if (!color) return fallback;
  const key = String(color).trim().toLowerCase();
  if (ANNOTATION_COLORS[key]) return ANNOTATION_COLORS[key];
  if (/^#[0-9a-f]{6}$/i.test(key)) return key;
  return fallback;
}

/**
 * Format highlights, live text selection, pinned notes, and drawn shapes into a compact,
 * high-signal text block for Gemma/Qwen (browser_observe, browser_read, browser_annotations, Ask AI).
 */
export function formatAnnotationsForAgent(state) {
  if (!state || typeof state !== 'object') return '';
  const lines = [];
  const sel = String(state.selection || '').trim();
  if (sel) {
    lines.push('Current selected text: "' + sel.slice(0, 1200) + '"');
  }
  const items = Array.isArray(state.items) ? state.items : [];
  let pinNum = 0;
  for (const item of items) {
    if (item.type === 'highlight') {
      const who = item.author === 'ai' ? 'AI highlight' : 'Highlight';
      const note = item.note ? ` — Note: ${item.note}` : '';
      lines.push(`- [${who}] "${String(item.text || '').slice(0, 600)}"${note}`);
    } else if (item.type === 'pin') {
      pinNum++;
      const label = item.note || `Pin #${item.number || pinNum}`;
      const target = item.target ? ` (on: ${item.target})` : '';
      lines.push(`- [Pin #${item.number || pinNum} at (${item.x}, ${item.y})] ${label}${target}`);
    } else if (item.type === 'box' || item.type === 'arrow' || item.type === 'pen') {
      const kind = item.type === 'box' ? 'Circled/Boxed area' : item.type === 'arrow' ? 'Arrow pointing at' : 'Drawn mark near';
      const target = item.target ? `: ${item.target}` : '';
      const note = item.note ? ` — Note: ${item.note}` : '';
      lines.push(`- [${kind} at (${item.x}, ${item.y})]${target}${note}`);
    }
  }
  return lines.join('\n');
}

/**
 * Self-contained function serialized and run in isolated world 1001 inside a browser tab.
 * All DOM/SVG nodes are created procedurally (zero innerHTML) so strict CSP and Trusted Types never block it.
 */
export function runPageAnnotations(args) {
  const { operation = 'get', color = '#fde047', note = '', text = '', active = false, tool = 'box', id = '', author = 'user' } = args || {};
  const ns = 'http://www.w3.org/2000/svg';
  const ROOT_ID = 'nebula-annot-root';
  const CANVAS_ID = 'nebula-annot-capture';
  const STATE_KEY = '__nebulaAnnotState';

  const st = window[STATE_KEY] || (window[STATE_KEY] = {
    url: location.href,
    seq: 0,
    pinCount: 0,
    items: [],
    mode: { active: false, tool: 'box', color: '#ef4444', note: '' }
  });
  if (st.url !== location.href) {
    st.url = location.href;
    st.items = [];
    st.pinCount = 0;
  }

  const svgEl = (tag, attrs = {}, parent = null) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (parent) parent.appendChild(el);
    return el;
  };

  const describePoint = (clientX, clientY) => {
    try {
      const els = document.elementsFromPoint(clientX, clientY).filter(el => !el.closest('#' + ROOT_ID) && !el.closest('#' + CANVAS_ID));
      const el = els[0];
      if (!el) return '';
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role') || '';
      const aria = (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || '').trim();
      const txt = (el.innerText || el.textContent || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      const piece = aria || txt;
      return [role || tag, piece ? `"${piece}"` : ''].filter(Boolean).join(' ');
    } catch { return ''; }
  };

  const describeBox = (x1, y1, x2, y2) => {
    const cx = Math.round((x1 + x2) / 2) - scrollX;
    const cy = Math.round((y1 + y2) / 2) - scrollY;
    return describePoint(cx, cy);
  };

  const ensureRoot = () => {
    let root = document.getElementById(ROOT_ID);
    if (!root) {
      root = document.createElement('div');
      root.id = ROOT_ID;
      root.setAttribute('aria-hidden', 'true');
      root.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:0;overflow:visible;pointer-events:none;z-index:2147483640;';
      document.documentElement.appendChild(root);
    }
    return root;
  };

  const renderAll = () => {
    const existing = document.getElementById(ROOT_ID);
    if (!st.items.length) {
      existing?.remove();
      return;
    }
    const root = ensureRoot();
    while (root.firstChild) root.removeChild(root.firstChild);

    const docW = Math.max(document.documentElement.scrollWidth, innerWidth);
    const docH = Math.max(document.documentElement.scrollHeight, innerHeight);
    const svg = svgEl('svg', { width: docW, height: docH, viewBox: `0 0 ${docW} ${docH}` });
    svg.style.cssText = 'position:absolute;top:0;left:0;overflow:visible;pointer-events:none;';
    const defs = svgEl('defs', {}, svg);

    const addMarker = (markerId, strokeColor) => {
      const m = svgEl('marker', { id: markerId, markerWidth: 10, markerHeight: 10, refX: 8, refY: 3.5, orient: 'auto' }, defs);
      svgEl('polygon', { points: '0 0, 9 3.5, 0 7', fill: strokeColor }, m);
    };

    for (const item of st.items) {
      if (item.type === 'highlight' && Array.isArray(item.rects)) {
        for (const r of item.rects) {
          svgEl('rect', {
            x: r.x, y: r.y, width: Math.max(2, r.w), height: Math.max(2, r.h),
            rx: 3, fill: item.color, 'fill-opacity': 0.34, stroke: item.color, 'stroke-opacity': 0.65, 'stroke-width': 1
          }, svg);
        }
        if (item.note && item.rects[0]) {
          const badge = document.createElement('div');
          badge.textContent = item.note;
          badge.style.cssText = `position:absolute;left:${item.rects[0].x}px;top:${Math.max(2, item.rects[0].y - 22)}px;` +
            `max-width:260px;padding:2px 7px;border-radius:6px;background:#101521e8;color:#f8fafc;border:1px solid ${item.color};` +
            'font:600 11px/1.35 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 8px #0006;';
          root.appendChild(badge);
        }
      } else if (item.type === 'box') {
        svgEl('rect', {
          x: Math.min(item.x1, item.x2), y: Math.min(item.y1, item.y2),
          width: Math.max(4, Math.abs(item.x2 - item.x1)), height: Math.max(4, Math.abs(item.y2 - item.y1)),
          rx: 6, fill: item.color, 'fill-opacity': 0.12, stroke: item.color, 'stroke-width': 3
        }, svg);
      } else if (item.type === 'arrow') {
        const mid = 'neb-arr-' + item.id;
        addMarker(mid, item.color);
        svgEl('line', {
          x1: item.x1, y1: item.y1, x2: item.x2, y2: item.y2,
          stroke: item.color, 'stroke-width': 3.5, 'stroke-linecap': 'round', 'marker-end': `url(#${mid})`
        }, svg);
      } else if (item.type === 'pen' && Array.isArray(item.points) && item.points.length > 1) {
        svgEl('polyline', {
          points: item.points.map(p => `${p[0]},${p[1]}`).join(' '),
          fill: 'none', stroke: item.color, 'stroke-width': 3.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
        }, svg);
      } else if (item.type === 'pin') {
        const pin = document.createElement('div');
        pin.style.cssText = `position:absolute;left:${item.docX}px;top:${item.docY}px;transform:translate(-12px,-12px);` +
          'display:inline-flex;align-items:center;gap:5px;pointer-events:none;';
        const dot = document.createElement('span');
        dot.textContent = String(item.number || '');
        dot.style.cssText = `width:24px;height:24px;border-radius:999px;background:${item.color};color:#090d16;` +
          'display:inline-flex;align-items:center;justify-content:center;font:700 12px/1 system-ui,sans-serif;border:2px solid #fff;box-shadow:0 2px 8px #0008;';
        pin.appendChild(dot);
        if (item.note) {
          const pill = document.createElement('span');
          pill.textContent = item.note;
          pill.style.cssText = `max-width:240px;padding:3px 8px;border-radius:7px;background:#0f1420ee;color:#f8fafc;border:1px solid ${item.color};` +
            'font:600 11.5px/1.35 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 10px #0008;';
          pin.appendChild(pill);
        }
        root.appendChild(pin);
      }
    }
    root.prepend(svg);
  };

  const snapshot = () => ({
    url: location.href,
    title: document.title || '',
    selection: (window.getSelection?.()?.toString() || '').trim().slice(0, 1500),
    annotating: Boolean(st.mode.active),
    tool: st.mode.tool,
    count: st.items.length,
    items: st.items.map(({ rects, points, ...rest }) => rest)
  });

  const addHighlightFromRange = (range, chosenColor, chosenNote, who) => {
    const selectedText = range.toString().replace(/\s+/g, ' ').trim();
    if (!selectedText) return null;
    const rawRects = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1);
    if (!rawRects.length) return null;
    const rects = rawRects.map(r => ({
      x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY),
      w: Math.round(r.width), h: Math.round(r.height)
    }));
    const item = {
      id: 'h' + (++st.seq),
      type: 'highlight',
      author: who || 'user',
      color: chosenColor,
      text: selectedText.slice(0, 1000),
      note: String(chosenNote || '').trim().slice(0, 240),
      x: Math.round(rawRects[0].left),
      y: Math.round(rawRects[0].top),
      rects
    };
    st.items.push(item);
    renderAll();
    return item;
  };

  const installCaptureOverlay = () => {
    let cap = document.getElementById(CANVAS_ID);
    if (!st.mode.active) {
      cap?.remove();
      return;
    }
    if (!cap) {
      cap = document.createElement('div');
      cap.id = CANVAS_ID;
      cap.style.cssText = 'position:fixed;inset:0;z-index:2147483645;cursor:crosshair;background:transparent;touch-action:none;';
      const previewSvg = svgEl('svg', { width: '100%', height: '100%' });
      previewSvg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
      cap.appendChild(previewSvg);
      document.documentElement.appendChild(cap);

      let drawing = null;
      const clearPreview = () => { while (previewSvg.firstChild) previewSvg.removeChild(previewSvg.firstChild); };

      cap.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        const curTool = st.mode.tool || 'box';
        const curColor = st.mode.color || '#ef4444';
        if (curTool === 'pin') {
          const target = describePoint(e.clientX, e.clientY);
          st.pinCount += 1;
          st.items.push({
            id: 'p' + (++st.seq),
            type: 'pin',
            number: st.pinCount,
            color: curColor,
            note: String(st.mode.note || '').trim().slice(0, 200) || `Point #${st.pinCount}`,
            x: Math.round(e.clientX),
            y: Math.round(e.clientY),
            docX: Math.round(e.clientX + scrollX),
            docY: Math.round(e.clientY + scrollY),
            target
          });
          renderAll();
          return;
        }
        cap.setPointerCapture(e.pointerId);
        drawing = {
          tool: curTool,
          color: curColor,
          x0: e.clientX,
          y0: e.clientY,
          x1: e.clientX,
          y1: e.clientY,
          points: [[Math.round(e.clientX + scrollX), Math.round(e.clientY + scrollY)]],
          clientPoints: [[e.clientX, e.clientY]]
        };
      });

      cap.addEventListener('pointermove', e => {
        if (!drawing) return;
        drawing.x1 = e.clientX;
        drawing.y1 = e.clientY;
        clearPreview();
        if (drawing.tool === 'box') {
          svgEl('rect', {
            x: Math.min(drawing.x0, drawing.x1), y: Math.min(drawing.y0, drawing.y1),
            width: Math.abs(drawing.x1 - drawing.x0), height: Math.abs(drawing.y1 - drawing.y0),
            rx: 6, fill: drawing.color, 'fill-opacity': 0.14, stroke: drawing.color, 'stroke-width': 3, 'stroke-dasharray': '6 4'
          }, previewSvg);
        } else if (drawing.tool === 'arrow') {
          svgEl('line', {
            x1: drawing.x0, y1: drawing.y0, x2: drawing.x1, y2: drawing.y1,
            stroke: drawing.color, 'stroke-width': 3.5, 'stroke-linecap': 'round'
          }, previewSvg);
        } else if (drawing.tool === 'pen') {
          drawing.points.push([Math.round(e.clientX + scrollX), Math.round(e.clientY + scrollY)]);
          drawing.clientPoints.push([e.clientX, e.clientY]);
          svgEl('polyline', {
            points: drawing.clientPoints.map(p => `${p[0]},${p[1]}`).join(' '),
            fill: 'none', stroke: drawing.color, 'stroke-width': 3.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
          }, previewSvg);
        }
      });

      const finish = e => {
        if (!drawing) return;
        const d = drawing;
        drawing = null;
        clearPreview();
        try { cap.releasePointerCapture(e.pointerId); } catch {}
        const dist = Math.hypot(d.x1 - d.x0, d.y1 - d.y0);
        if (dist < 6) return;
        if (d.tool === 'box') {
          const x1 = Math.round(d.x0 + scrollX), y1 = Math.round(d.y0 + scrollY);
          const x2 = Math.round(d.x1 + scrollX), y2 = Math.round(d.y1 + scrollY);
          st.items.push({
            id: 'b' + (++st.seq), type: 'box', color: d.color, note: String(st.mode.note || '').trim().slice(0, 200),
            x1, y1, x2, y2, x: Math.round((d.x0 + d.x1) / 2), y: Math.round((d.y0 + d.y1) / 2),
            target: describeBox(x1, y1, x2, y2)
          });
        } else if (d.tool === 'arrow') {
          st.items.push({
            id: 'a' + (++st.seq), type: 'arrow', color: d.color, note: String(st.mode.note || '').trim().slice(0, 200),
            x1: Math.round(d.x0 + scrollX), y1: Math.round(d.y0 + scrollY),
            x2: Math.round(d.x1 + scrollX), y2: Math.round(d.y1 + scrollY),
            x: Math.round(d.x1), y: Math.round(d.y1),
            target: describePoint(d.x1, d.y1)
          });
        } else if (d.tool === 'pen') {
          st.items.push({
            id: 'k' + (++st.seq), type: 'pen', color: d.color, note: String(st.mode.note || '').trim().slice(0, 200),
            points: d.points.slice(0, 300), x: Math.round(d.x1), y: Math.round(d.y1),
            target: describePoint(d.x1, d.y1)
          });
        }
        renderAll();
      };
      cap.addEventListener('pointerup', finish);
      cap.addEventListener('pointercancel', finish);
    }
    cap.style.cursor = st.mode.tool === 'pin' ? 'cell' : 'crosshair';
  };

  if (operation === 'get') {
    return snapshot();
  }
  if (operation === 'highlight-selection') {
    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      return { error: 'Select some text on the page first.', ...snapshot() };
    }
    const item = addHighlightFromRange(sel.getRangeAt(0), color, note, author);
    if (!item) return { error: 'Could not highlight the selected text.', ...snapshot() };
    try { sel.removeAllRanges(); } catch {}
    return { added: item.id, ...snapshot() };
  }
  if (operation === 'highlight-text') {
    const needle = String(text || '').trim();
    if (!needle) return { error: 'Provide text to highlight.', ...snapshot() };
    const lowerNeedle = needle.toLowerCase();
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let node;
    let foundRange = null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest('#' + ROOT_ID) || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|INPUT)$/.test(parent.tagName)) continue;
      const val = node.nodeValue || '';
      const idx = val.toLowerCase().indexOf(lowerNeedle);
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        if (range.getClientRects().length) {
          parent.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          foundRange = range;
          break;
        }
      }
    }
    if (!foundRange) return { error: `Text "${needle.slice(0, 80)}" was not found on the page.`, ...snapshot() };
    const item = addHighlightFromRange(foundRange, color, note, author);
    return { added: item?.id || null, ...snapshot() };
  }
  if (operation === 'set-mode') {
    st.mode = { active: Boolean(active), tool: tool || st.mode.tool || 'box', color: color || st.mode.color || '#ef4444', note: String(note || '') };
    installCaptureOverlay();
    return snapshot();
  }
  if (operation === 'undo') {
    st.items.pop();
    renderAll();
    return snapshot();
  }
  if (operation === 'remove') {
    st.items = st.items.filter(item => item.id !== id);
    renderAll();
    return snapshot();
  }
  if (operation === 'clear') {
    st.items = [];
    st.pinCount = 0;
    renderAll();
    return snapshot();
  }
  return snapshot();
}

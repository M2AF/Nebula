// Shared Electron shell utilities for standalone Margin Windows apps (Markdown, PDF, Photoshoot).
import { statSync } from 'node:fs';
import { extname, resolve } from 'node:path';

/**
 * Extract local file paths matching `extensions` (e.g. ['.md', '.markdown']) from Electron process.argv.
 * Skips the executable, script entrypoints, and --flags.
 */
export function extractArgvFiles(argv = process.argv, extensions = []) {
  const allowed = new Set(extensions.map(e => e.toLowerCase()));
  const out = [];
  for (const raw of argv.slice(1)) {
    if (!raw || raw.startsWith('-') || raw === '.') continue;
    const ext = extname(raw).toLowerCase();
    if (allowed.size && !allowed.has(ext)) continue;
    try {
      const full = resolve(raw);
      if (statSync(full).isFile() && !out.includes(full)) out.push(full);
    } catch { /* ignore non-file arguments */ }
  }
  return out;
}

/** Native Windows integrated titlebar: removes the grey system bar and places — □ × inside the app's own header. */
export const standaloneTitleBarOptions = {
  titleBarStyle: 'hidden',
  titleBarOverlay: {
    color: '#00000000',
    symbolColor: '#eef2ff',
    height: 52
  }
};

/** CSS helper that reserves room in an iframe app's top header for Windows — □ × overlay controls. */
export function integratedTitleBarCss(headerSelector) {
  return `
${headerSelector} {
  padding-right: 150px !important;
  min-height: 52px;
  box-sizing: border-box;
  user-select: none;
}
`;
}

/** Registers smooth DPI-safe window dragging and double-click maximize for iframe-based standalone Margin apps. */
export function registerStandaloneWindowDrag(ipcMain, screen, getWin) {
  let drag = null;
  ipcMain.on('standalone-window-drag', (_event, phase) => {
    const win = getWin();
    if (!win || win.isDestroyed()) { drag = null; return; }
    if (phase === 'start') {
      drag = {
        startCursor: screen.getCursorScreenPoint(),
        startBounds: win.getBounds(),
        wasMaximized: win.isMaximized()
      };
    } else if (phase === 'move' && drag) {
      const cur = screen.getCursorScreenPoint();
      if (drag.wasMaximized) {
        if (Math.hypot(cur.x - drag.startCursor.x, cur.y - drag.startCursor.y) < 6) return;
        win.unmaximize();
        const b = win.getBounds();
        const x = Math.round(cur.x - b.width / 2);
        const y = Math.max(0, cur.y - 20);
        win.setBounds({ x, y, width: b.width, height: b.height });
        drag = { startCursor: cur, startBounds: { x, y, width: b.width, height: b.height }, wasMaximized: false };
      } else {
        win.setBounds({
          x: drag.startBounds.x + (cur.x - drag.startCursor.x),
          y: drag.startBounds.y + (cur.y - drag.startCursor.y),
          width: drag.startBounds.width,
          height: drag.startBounds.height
        });
      }
    } else if (phase === 'end') {
      drag = null;
    } else if (phase === 'toggle-maximize') {
      drag = null;
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }
  });
}

/** Standard dark theme CSS matching Nebula's sleek obsidian palette for standalone Margin apps. */
export const standaloneDarkThemeCss = `
:root {
  --bg: #090c14;
  --paper: #0e1320;
  --surface: #0e1320;
  --ink: #eef2ff;
  --muted: #9aa7c2;
  --line: rgba(255, 255, 255, 0.10);
  --border: rgba(255, 255, 255, 0.10);
  --accent: #5b8cff;
  --wash: rgba(91, 140, 255, 0.14);
  --theme-base: #090c14;
  --theme-panel: #0e1320;
  --theme-control: #141b2d;
  --theme-ink: #eef2ff;
  --theme-muted: #9aa7c2;
  --theme-border: rgba(255, 255, 255, 0.11);
  --theme-selected: rgba(91, 140, 255, 0.18);
  --chosen-accent: #5b8cff;
}
`;

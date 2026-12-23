// Standalone Margin Markdown Windows app — reuses Nebula's exact Margin protocol, documents, and Pro features.
import { app, BrowserWindow, dialog, ipcMain, protocol, screen, shell } from 'electron';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installMarginProtocol } from '../../margin-protocol.mjs';
import { MarginDocuments } from '../../margin-documents.mjs';
import { marginThemeCss } from '../../margin-theme.mjs';
import { extractArgvFiles, integratedTitleBarCss, registerStandaloneWindowDrag, standaloneTitleBarOptions } from '../shared/window-shell.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const MD_EXTS = ['.md', '.markdown', '.mdown', '.mkd'];

if (process.env.MARGIN_USER_DATA) app.setPath('userData', process.env.MARGIN_USER_DATA);
app.setName('Margin Markdown');
app.setAppUserModelId('local.margin.markdown');
protocol.registerSchemesAsPrivileged([{ scheme: 'nebula-margin', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) app.exit(0);

let win = null;
let ready = false;
const pendingFiles = extractArgvFiles(process.argv, MD_EXTS);
let docs = null;

async function sendOpenFile(filePath) {
  if (!win || win.isDestroyed() || !docs) return;
  try {
    const doc = await docs.read(filePath);
    win.webContents.send('standalone:open-doc', doc);
  } catch (error) {
    win.webContents.send('standalone:error', error?.message || String(error));
  }
}

app.on('second-instance', (_event, argv) => {
  const files = extractArgvFiles(argv, MD_EXTS);
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  for (const f of files) {
    if (ready) void sendOpenFile(f);
    else pendingFiles.push(f);
  }
});

app.whenReady().then(async () => {
  await installMarginProtocol(protocol, { root });
  docs = new MarginDocuments({
    folder: () => join(app.getPath('documents'), 'Nebula', 'Files'),
    dialogs: {
      open: () => dialog.showOpenDialog(win, {
        title: 'Open Markdown file',
        properties: ['openFile'],
        filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd'] }]
      }),
      save: defaultPath => dialog.showSaveDialog(win, {
        title: 'Save Markdown copy',
        defaultPath,
        filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }]
      })
    }
  });

  ipcMain.handle('margin-pick', () => docs.pick());
  ipcMain.handle('margin-save', (_e, payload) => docs.save(payload));
  ipcMain.handle('margin-save-as', (_e, payload) => docs.saveAs(payload));
  ipcMain.handle('margin-open-link', (_e, payload) => docs.fromLink(payload?.target, { baseId: payload?.baseId, roots: [app.getPath('documents')] }));
  const standaloneCss = marginThemeCss({ background: '#090c14', surface: '#0e1320', accent: '#5b8cff' }) +
    '\n#margin-minimize,#margin-expand,#margin-close{display:none!important}' +
    '\n.toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:6px}' +
    '\n.toolbar button{display:inline-flex;align-items:center;justify-content:center;gap:4px;vertical-align:middle}' +
    integratedTitleBarCss('body > header');
  ipcMain.handle('margin-theme', () => standaloneCss);
  ipcMain.handle('margin-open-external', (_e, url) => { if (/^https?:\/\//i.test(String(url || ''))) return shell.openExternal(url); });
  registerStandaloneWindowDrag(ipcMain, screen, () => win);
  ipcMain.handle('margin-ready', async () => {
    ready = true;
    while (pendingFiles.length) await sendOpenFile(pendingFiles.shift());
    return { ok: true };
  });

  win = new BrowserWindow({
    title: 'Margin Markdown',
    width: 1320,
    height: 860,
    minWidth: 720,
    minHeight: 500,
    backgroundColor: '#090c14',
    autoHideMenuBar: true,
    ...standaloneTitleBarOptions,
    icon: join(here, 'icon.ico'),
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await win.loadFile(join(here, 'index.html'));
});

app.on('window-all-closed', () => app.quit());

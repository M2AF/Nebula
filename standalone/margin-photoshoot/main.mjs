// Standalone Margin Photoshoot Windows app — reuses Nebula's exact Photoshoot editor, host, and local rembg runtime.
import { app, BrowserWindow, dialog, ipcMain, protocol, screen } from 'electron';
import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installPhotoshootProtocol } from '../../photoshoot-protocol.mjs';
import { PhotoshootHost } from '../../photoshoot-host.mjs';
import { BackgroundRuntime } from '../../background-runtime.mjs';
import { extractArgvFiles, integratedTitleBarCss, registerStandaloneWindowDrag, standaloneDarkThemeCss, standaloneTitleBarOptions } from '../shared/window-shell.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const IMG_EXTS = ['.png', '.jpg', '.jpeg', '.jfif', '.webp', '.bmp', '.gif', '.avif', '.ico', '.svg', '.mphoto'];

if (process.env.MARGIN_USER_DATA) app.setPath('userData', process.env.MARGIN_USER_DATA);
app.setName('Margin Photoshoot');
app.setAppUserModelId('local.margin.photoshoot');
protocol.registerSchemesAsPrivileged([{ scheme: 'nebula-photoshoot', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) app.exit(0);

let win = null;
let ready = false;
let host = null;
const pendingFiles = extractArgvFiles(process.argv, IMG_EXTS);

async function openImagePath(filePath) {
  if (!win || win.isDestroyed()) return;
  try {
    const ext = extname(filePath).toLowerCase().slice(1);
    if (ext === 'mphoto' && host) {
      const proj = await host.registerProjectPath(filePath);
      win.webContents.send('standalone:open-project', proj);
      return;
    }
    const bytes = new Uint8Array(await readFile(filePath));
    const mime = ext === 'jpg' || ext === 'jpeg' || ext === 'jfif' ? 'image/jpeg'
      : ext === 'webp' ? 'image/webp'
      : ext === 'gif' ? 'image/gif'
      : ext === 'bmp' ? 'image/bmp'
      : ext === 'avif' ? 'image/avif'
      : ext === 'svg' ? 'image/svg+xml'
      : ext === 'ico' ? 'image/x-icon'
      : 'image/png';
    win.webContents.send('standalone:open-image', { name: basename(filePath), type: mime, bytes });
  } catch (error) {
    win.webContents.send('standalone:error', error?.message || String(error));
  }
}

app.on('second-instance', (_event, argv) => {
  const files = extractArgvFiles(argv, IMG_EXTS);
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  for (const f of files) {
    if (ready) void openImagePath(f);
    else pendingFiles.push(f);
  }
});

app.whenReady().then(async () => {
  await installPhotoshootProtocol(protocol, { root });
  // Reuse Nebula's local rembg runtime if installed on this PC so AI Background Removal works standalone.
  const nebulaBgDir = join(app.getPath('appData'), 'Gemma Harness', 'runtime', 'image-background');
  const background = new BackgroundRuntime({ folder: nebulaBgDir, python: async () => 'python' });
  host = new PhotoshootHost({
    folder: () => join(app.getPath('pictures'), 'Nebula', 'Images'),
    projectsFolder: () => join(app.getPath('documents'), 'Nebula', 'Photoshoot Projects'),
    data: join(app.getPath('userData'), 'margin-photoshoot'),
    background,
    dialogs: {
      open: options => dialog.showOpenDialog(win, { title: 'Open in Margin Photoshoot', properties: ['openFile', 'multiSelections'], ...options }),
      save: options => dialog.showSaveDialog(win, { title: 'Export from Margin Photoshoot', properties: ['createDirectory', 'showOverwriteConfirmation'], ...options })
    }
  });

  ipcMain.handle('photoshoot-pick', () => host.pick());
  ipcMain.handle('photoshoot-export', (_e, req) => host.export(req));
  ipcMain.handle('photoshoot-save-project', (_e, req) => host.saveProject(req));
  ipcMain.handle('photoshoot-list-projects', () => host.listProjects());
  ipcMain.handle('photoshoot-open-project', (_e, id) => host.openProject(id));
  ipcMain.handle('photoshoot-remove-project', (_e, id) => host.removeProject(id));
  ipcMain.handle('photoshoot-font', (_e, req) => host.font(req));
  ipcMain.handle('photoshoot-remove-background', (_e, req) => host.removeBackground(req));
  ipcMain.handle('photoshoot-cancel-background', () => host.cancelBackground());
  const standaloneCss = standaloneDarkThemeCss +
    '\n#ps-minimize,#ps-expand,#ps-close,.host-button{display:none!important}' +
    integratedTitleBarCss('.ps-header');
  ipcMain.handle('photoshoot-theme', () => standaloneCss);
  registerStandaloneWindowDrag(ipcMain, screen, () => win);
  ipcMain.handle('photoshoot-ready', async () => {
    ready = true;
    while (pendingFiles.length) await openImagePath(pendingFiles.shift());
    return { ok: true };
  });

  win = new BrowserWindow({
    title: 'Margin Photoshoot',
    width: 1400,
    height: 900,
    minWidth: 820,
    minHeight: 560,
    backgroundColor: '#090c14',
    autoHideMenuBar: true,
    ...standaloneTitleBarOptions,
    icon: join(here, 'icon.ico'),
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await win.loadFile(join(here, 'index.html'));
});

app.on('window-all-closed', () => app.quit());

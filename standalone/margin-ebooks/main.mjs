// Standalone Margin E-Books Windows app — reuses Nebula's exact E-Books reader, library host, and Kokoro TTS runtime.
import { app, BrowserWindow, dialog, ipcMain, protocol, screen, shell } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installEbooksProtocol } from '../../ebooks-protocol.mjs';
import { EbooksHost, ebookExtensions, handOffExtensions } from '../../ebooks-host.mjs';
import { officeThemeCss } from '../../office-theme.mjs';
import { KokoroRuntime } from '../../kokoro-runtime.mjs';
import { DEFAULT_KOKORO_VOICE } from '../../tts-catalog.mjs';
import { extractArgvFiles, integratedTitleBarCss, registerStandaloneWindowDrag, standaloneTitleBarOptions } from '../shared/window-shell.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const EBOOK_EXTS = [...ebookExtensions, ...handOffExtensions].map(ext => '.' + ext);

if (process.env.MARGIN_USER_DATA) app.setPath('userData', process.env.MARGIN_USER_DATA);
app.setName('Margin E-Books');
app.setAppUserModelId('local.margin.ebooks');
protocol.registerSchemesAsPrivileged([{ scheme: 'nebula-ebooks', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) app.exit(0);

let win = null;
let ready = false;
let ebooksHost = null;
let kokoroTts = null;
const pendingFiles = extractArgvFiles(process.argv, EBOOK_EXTS);

async function handleOpened(result) {
  if (result?.handOff === 'pdf') {
    await shell.openPath(result.path);
    return { handedOff: 'pdf' };
  }
  return result;
}

async function openBookPath(filePath) {
  if (!ebooksHost || !win || win.isDestroyed()) return;
  try {
    const result = await handleOpened(await ebooksHost.readBook(filePath));
    if (result && !result.handedOff) win.webContents.send('standalone:open-book', result);
  } catch (error) {
    win.webContents.send('standalone:error', error?.message || String(error));
  }
}

app.on('second-instance', (_event, argv) => {
  const files = extractArgvFiles(argv, EBOOK_EXTS);
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  for (const f of files) {
    if (ready) void openBookPath(f);
    else pendingFiles.push(f);
  }
});

app.whenReady().then(async () => {
  await installEbooksProtocol(protocol, { root });
  ebooksHost = new EbooksHost({
    data: join(app.getPath('userData'), 'margin-ebooks'),
    dialogs: {
      open: options => dialog.showOpenDialog(win, { title: 'Open an e-book', ...options })
    }
  });
  // Reuse Nebula's local Kokoro-82M TTS runtime if installed on this PC so natural Read Aloud voices work standalone.
  const nebulaKokoroDir = join(app.getPath('appData'), 'Gemma Harness', 'runtime', 'kokoro-tts');
  kokoroTts = new KokoroRuntime({ folder: nebulaKokoroDir });

  ipcMain.handle('ebooks-open-dialog', async () => handleOpened(await ebooksHost.openDialog()));
  ipcMain.handle('ebooks-open', async (_e, id) => handleOpened(await ebooksHost.openFromLibrary(id)));
  ipcMain.handle('ebooks-library', () => ebooksHost.library());
  ipcMain.handle('ebooks-peek', (_e, id) => ebooksHost.peek(id));
  ipcMain.handle('ebooks-folder', () => ebooksHost.folder());
  ipcMain.handle('ebooks-choose-folder', () => ebooksHost.chooseFolder());
  ipcMain.handle('ebooks-update', (_e, req) => ebooksHost.update(req?.id, req?.patch));
  ipcMain.handle('ebooks-remove', (_e, id) => ebooksHost.remove(id));
  ipcMain.handle('ebooks-voice', async () => {
    const status = await kokoroTts.status('fp32').catch(() => null);
    return {
      status: { installed: Boolean(status?.installed), voices: status?.voices || [] },
      voice: DEFAULT_KOKORO_VOICE,
      speed: 1,
      systemVoice: ''
    };
  });
  ipcMain.handle('ebooks-speak', async (_e, payload) => {
    const status = await kokoroTts.status('fp32').catch(() => null);
    const dtype = status?.fp32Ready ? 'fp32' : status?.q8Ready ? 'q8' : 'fp32';
    return kokoroTts.synthesize({
      text: String(payload?.text || '').slice(0, 2000),
      voice: payload?.voice || DEFAULT_KOKORO_VOICE,
      speed: payload?.speed || 1,
      dtype
    });
  });
  ipcMain.handle('ebooks-voice-settings', async () => {
    await dialog.showMessageBox(win, {
      type: 'info',
      title: 'Natural Read Aloud Voices',
      message: 'Kokoro natural voices are shared with Nebula.',
      detail: 'Open Nebula → Settings → Images & voice to download Kokoro voices. Windows system voices are available right away.'
    });
    return true;
  });

  const standaloneCss = officeThemeCss({ background: '#090c14', surface: '#0e1320', accent: '#5b8cff' }) +
    '\n#me-minimize,#me-expand,#me-close{display:none!important}' +
    integratedTitleBarCss('.me-header');
  ipcMain.handle('ebooks-theme', () => standaloneCss);
  registerStandaloneWindowDrag(ipcMain, screen, () => win);
  ipcMain.handle('ebooks-ready', async () => {
    ready = true;
    while (pendingFiles.length) await openBookPath(pendingFiles.shift());
    return { ok: true };
  });

  win = new BrowserWindow({
    title: 'Margin E-Books',
    width: 1320,
    height: 880,
    minWidth: 720,
    minHeight: 520,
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

app.on('window-all-closed', async () => {
  try { await kokoroTts?.close(); } catch {}
  app.quit();
});

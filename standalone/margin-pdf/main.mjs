// Standalone Margin PDF Windows app — reuses Nebula's exact PdfDocuments, PdfEngine, OCR, signing, and UI.
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { copyFile, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PdfDocuments } from '../../pdf-documents.mjs';
import { pdfPrintHtml } from '../../pdf-print.mjs';
import { extractArgvFiles, standaloneTitleBarOptions } from '../shared/window-shell.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const PDF_EXTS = ['.pdf'];

if (process.env.MARGIN_USER_DATA) app.setPath('userData', process.env.MARGIN_USER_DATA);
app.setName('Margin PDF');
app.setAppUserModelId('local.margin.pdf');

if (!app.requestSingleInstanceLock()) app.exit(0);

let win = null;
let ready = false;
const pendingFiles = extractArgvFiles(process.argv, PDF_EXTS);
let pdfDocs = null;

async function openPdfPath(filePath) {
  if (!pdfDocs || !win || win.isDestroyed()) return;
  try {
    const view = await pdfDocs.open(filePath, { owner: 'pc' });
    win.webContents.send('pdf:event', { type: 'pdf-opened', id: view.id });
  } catch (error) {
    win.webContents.send('pdf:event', { type: 'pdf-error', message: error?.message || String(error) });
  }
}

app.on('second-instance', (_event, argv) => {
  const files = extractArgvFiles(argv, PDF_EXTS);
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  for (const f of files) {
    if (ready) void openPdfPath(f);
    else pendingFiles.push(f);
  }
});

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  pdfDocs = await new PdfDocuments({
    folder: () => join(app.getPath('documents'), 'Nebula', 'Files'),
    recovery: join(userData, 'pdf-workspace'),
    dialogs: {
      open: () => dialog.showOpenDialog(win, {
        title: 'Open PDF',
        properties: ['openFile'],
        filters: [{ name: 'PDF documents', extensions: ['pdf'] }]
      }),
      save: defaultPath => dialog.showSaveDialog(win, {
        title: 'Save PDF',
        defaultPath,
        filters: [{ name: 'PDF documents', extensions: ['pdf'] }]
      })
    },
    onChanged: () => { if (win && !win.isDestroyed()) win.webContents.send('pdf:event', { type: 'pdf-changed' }); }
  }).init();

  ipcMain.handle('pdf-list', () => pdfDocs.list());
  ipcMain.handle('pdf-new', () => pdfDocs.open(null, { owner: 'pc' }));
  ipcMain.handle('pdf-pick', (_e, payload) => pdfDocs.pick(payload));
  ipcMain.handle('pdf-save', (_e, payload) => pdfDocs.save(payload?.id, payload));
  ipcMain.handle('pdf-action', (_e, payload) => pdfDocs.action(payload, 'pc'));
  ipcMain.handle('pdf-export-format', (_e, payload) => pdfDocs.exportFormat(payload?.id, payload));
  ipcMain.handle('pdf-pick-source', async (_e, accept = '') => {
    const isPdf = /\.pdf/i.test(accept);
    const choice = await dialog.showOpenDialog(win, {
      title: isPdf ? 'Choose PDF' : 'Choose file',
      properties: ['openFile'],
      filters: isPdf ? [{ name: 'PDF', extensions: ['pdf'] }] : [{ name: 'Images & Files', extensions: ['png', 'jpg', 'jpeg', 'webp', 'pdf'] }]
    });
    if (choice.canceled || !choice.filePaths?.[0]) return null;
    return { path: choice.filePaths[0], name: basename(choice.filePaths[0]) };
  });
  ipcMain.handle('pdf-import', async (_e, payload) => {
    const path = payload?.ref?.path;
    if (!path) throw Error('Choose a file to import.');
    const info = await stat(path);
    if (!info.isFile() || info.size > (payload.type === 'image' ? 12 : 256) * 1024 * 1024) throw Error('Import is too large.');
    const bytes = new Uint8Array(await readFile(path));
    return pdfDocs.action({ id: payload.id, revision: payload.revision, action: 'mutate', value: { type: payload.type, page: payload.page, rect: payload.rect, replace: payload.replace === true, bytes } }, 'pc');
  });
  ipcMain.handle('pdf-compare', async (_e, payload) => {
    const path = payload?.ref?.path;
    if (!path || extname(path).toLowerCase() !== '.pdf') throw Error('Choose a PDF to compare.');
    return pdfDocs.request(payload.id, 'compare', { bytes: new Uint8Array(await readFile(path)) });
  });
  ipcMain.handle('pdf-sign', async (_e, payload) => {
    const choice = await dialog.showOpenDialog(win, { title: 'Choose signing certificate', properties: ['openFile'], filters: [{ name: 'PKCS#12 certificate', extensions: ['p12', 'pfx'] }] });
    if (choice.canceled || !choice.filePaths?.[0]) return null;
    const p12 = await readFile(choice.filePaths[0]);
    try { return await pdfDocs.sign(payload.id, p12, { password: payload.password, name: payload.name, reason: payload.reason }); }
    finally { p12.fill(0); }
  });
  ipcMain.handle('pdf-save-ref', async (_e, ref) => {
    const src = ref?.id ? pdfDocs.output(ref.id) : null;
    if (!src) return null;
    const choice = await dialog.showSaveDialog(win, { title: 'Save copy', defaultPath: join(app.getPath('documents'), basename(src)) });
    if (choice.canceled || !choice.filePath) return null;
    await copyFile(src, choice.filePath);
    return { saved: choice.filePath };
  });
  ipcMain.handle('pdf-print', async (_e, payload) => {
    const id = typeof payload === 'string' ? payload : payload?.id;
    const session = pdfDocs.get(id);
    const pages = payload?.pages || Array.from({ length: session.pages }, (_, i) => i);
    const html = await pdfPrintHtml({ pages, render: page => pdfDocs.request(id, 'svg', { page }) });
    const file = join(userData, 'pdf-print-' + Date.now() + '.html');
    await writeFile(file, html);
    const printWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
    printWin.on('closed', () => void unlink(file).catch(() => {}));
    await printWin.loadFile(file);
    printWin.webContents.print({ silent: false, printBackground: true, margins: { marginType: 'none' } }, () => printWin.destroy());
    return { printing: true };
  });
  ipcMain.handle('pdf-register', async () => {
    await shell.openExternal('ms-settings:defaultapps').catch(() => {});
    return { registered: true };
  });
  ipcMain.handle('pdf-open-external', (_e, url) => { if (/^https?:\/\//i.test(String(url || ''))) return shell.openExternal(url); });
  ipcMain.handle('pdf-ready', async () => {
    ready = true;
    while (pendingFiles.length) await openPdfPath(pendingFiles.shift());
    return { ok: true };
  });

  win = new BrowserWindow({
    title: 'Margin PDF',
    width: 1360,
    height: 900,
    minWidth: 760,
    minHeight: 540,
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
  try { await pdfDocs?.close(); } catch {}
  app.exit(0);
});

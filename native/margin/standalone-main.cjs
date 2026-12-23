'use strict';
const { app, BrowserWindow, dialog, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// A fixed origin keeps drafts stable across portable extraction folders.
protocol.registerSchemesAsPrivileged([{ scheme: 'margin', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (process.env.MARGIN_TEST_DATA) app.setPath('userData', process.env.MARGIN_TEST_DATA);

async function createWindow() {
  const window = new BrowserWindow({
    title: 'Margin', width: 1280, height: 900, minWidth: 390, minHeight: 560,
    autoHideMenuBar: true, backgroundColor: '#f5f6f7', show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  window.removeMenu();
  window.once('ready-to-show', () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      const answer = dialog.showMessageBoxSync(window, {
        type: 'question', buttons: ['Cancel', 'Open link'], defaultId: 0, cancelId: 0,
        message: 'Open this link in your browser?', detail: url
      });
      if (answer === 1) shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'question', buttons: ['Keep editing', 'Close'], defaultId: 0, cancelId: 0,
      message: 'Close this document?', detail: 'Your draft is saved locally. Changes have not been saved to a Markdown file.'
    });
    if (choice === 1) event.preventDefault();
  });
  await window.loadURL('margin://app/index.html');
}

app.whenReady().then(async () => {
  const html = fs.readFileSync(path.join(__dirname, 'app', 'index.html'), 'utf8');
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => "'sha256-" + crypto.createHash('sha256').update(match[1]).digest('base64') + "'");
  const csp = "default-src 'none'; script-src " + hashes.join(' ') + "; style-src 'unsafe-inline'; img-src https: data: blob:; font-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
  protocol.handle('margin', request => {
    if (request.url !== 'margin://app/index.html') return new Response('Not found', { status: 404 });
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp } });
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({ title: 'Save Markdown', defaultPath: path.join(app.getPath('documents'), item.getFilename()), filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }] });
  });
  await createWindow();
});
app.on('window-all-closed', () => app.quit());

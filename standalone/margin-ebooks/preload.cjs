const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('ebooksStandalone', {
  openDialog: () => ipcRenderer.invoke('ebooks-open-dialog'),
  openBook: id => ipcRenderer.invoke('ebooks-open', id),
  library: () => ipcRenderer.invoke('ebooks-library'),
  peek: id => ipcRenderer.invoke('ebooks-peek', id),
  folder: () => ipcRenderer.invoke('ebooks-folder'),
  chooseFolder: () => ipcRenderer.invoke('ebooks-choose-folder'),
  update: req => ipcRenderer.invoke('ebooks-update', req),
  remove: id => ipcRenderer.invoke('ebooks-remove', id),
  voice: () => ipcRenderer.invoke('ebooks-voice'),
  speak: payload => ipcRenderer.invoke('ebooks-speak', payload),
  voiceSettings: () => ipcRenderer.invoke('ebooks-voice-settings'),
  theme: () => ipcRenderer.invoke('ebooks-theme'),
  ready: () => ipcRenderer.invoke('ebooks-ready'),
  windowDrag: phase => ipcRenderer.send('standalone-window-drag', phase),
  onOpenBook: fn => ipcRenderer.on('standalone:open-book', (_e, book) => fn(book)),
  onError: fn => ipcRenderer.on('standalone:error', (_e, msg) => fn(msg))
});

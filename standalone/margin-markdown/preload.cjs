const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('marginStandalone', {
  pick: () => ipcRenderer.invoke('margin-pick'),
  save: payload => ipcRenderer.invoke('margin-save', payload),
  saveAs: payload => ipcRenderer.invoke('margin-save-as', payload),
  openLink: payload => ipcRenderer.invoke('margin-open-link', payload),
  theme: () => ipcRenderer.invoke('margin-theme'),
  openExternal: url => ipcRenderer.invoke('margin-open-external', url),
  ready: () => ipcRenderer.invoke('margin-ready'),
  windowDrag: phase => ipcRenderer.send('standalone-window-drag', phase),
  onOpenDoc: fn => ipcRenderer.on('standalone:open-doc', (_e, doc) => fn(doc)),
  onError: fn => ipcRenderer.on('standalone:error', (_e, msg) => fn(msg))
});

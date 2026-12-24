const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('photoshootStandalone', {
  pick: () => ipcRenderer.invoke('photoshoot-pick'),
  export: req => ipcRenderer.invoke('photoshoot-export', req),
  saveProject: req => ipcRenderer.invoke('photoshoot-save-project', req),
  listProjects: () => ipcRenderer.invoke('photoshoot-list-projects'),
  openProject: id => ipcRenderer.invoke('photoshoot-open-project', id),
  removeProject: id => ipcRenderer.invoke('photoshoot-remove-project', id),
  font: req => ipcRenderer.invoke('photoshoot-font', req),
  removeBackground: req => ipcRenderer.invoke('photoshoot-remove-background', req),
  cancelBackground: () => ipcRenderer.invoke('photoshoot-cancel-background'),
  theme: () => ipcRenderer.invoke('photoshoot-theme'),
  ready: () => ipcRenderer.invoke('photoshoot-ready'),
  windowDrag: phase => ipcRenderer.send('standalone-window-drag', phase),
  onOpenImage: fn => ipcRenderer.on('standalone:open-image', (_e, img) => fn(img)),
  onOpenProject: fn => ipcRenderer.on('standalone:open-project', (_e, proj) => fn(proj)),
  onError: fn => ipcRenderer.on('standalone:error', (_e, msg) => fn(msg))
});

const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pdfStandalone', {
  list: () => ipcRenderer.invoke('pdf-list'),
  new: () => ipcRenderer.invoke('pdf-new'),
  pick: p => ipcRenderer.invoke('pdf-pick', p),
  save: p => ipcRenderer.invoke('pdf-save', p),
  action: p => ipcRenderer.invoke('pdf-action', p),
  import: p => ipcRenderer.invoke('pdf-import', p),
  exportFormat: p => ipcRenderer.invoke('pdf-export-format', p),
  compare: p => ipcRenderer.invoke('pdf-compare', p),
  pickSource: accept => ipcRenderer.invoke('pdf-pick-source', accept),
  saveRef: ref => ipcRenderer.invoke('pdf-save-ref', ref),
  print: p => ipcRenderer.invoke('pdf-print', p),
  sign: p => ipcRenderer.invoke('pdf-sign', p),
  register: () => ipcRenderer.invoke('pdf-register'),
  openExternal: url => ipcRenderer.invoke('pdf-open-external', url),
  ready: () => ipcRenderer.invoke('pdf-ready'),
  onEvent: fn => ipcRenderer.on('pdf:event', (_e, event) => fn(event))
});

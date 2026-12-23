const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('reminderAlert',{
 onReminder:callback=>ipcRenderer.on('reminder-alert:data',(_event,data)=>callback(data)),
 action:(id,action)=>ipcRenderer.invoke('reminder-alert:action',id,action)
});

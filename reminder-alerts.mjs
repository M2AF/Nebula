import {fileURLToPath} from 'node:url';

// Main-process owned window: independent of the chat dialog, focus, and Windows toast policy.
export class ReminderAlerts {
 constructor({BrowserWindow,ipcMain,screen,onAction,onError=console.error}) {
  Object.assign(this,{BrowserWindow,ipcMain,screen,onAction,onError});this.pending=[];this.window=null;this.closed=false;
  ipcMain.handle('reminder-alert:action',async(event,id,action)=>{
   if(this.closed||event.sender!==this.window?.webContents||event.senderFrame!==this.window.webContents.mainFrame)throw Error('Invalid reminder window.');
   if(id!==this.pending[0]?.id||!['view','dismiss','snooze'].includes(action))throw Error('Invalid reminder action.');
   await this.onAction(id,action);this.remove([id]);
  });
 }
 show(reminder){if(this.closed||this.pending.some(n=>n.id===reminder.id))return;this.pending.push({...reminder});this.render();}
 remove(ids){const removed=new Set(ids);this.pending=this.pending.filter(n=>!removed.has(n.id));this.render();}
 render(){
  if(this.closed)return;
  if(!this.pending.length){this.window?.destroy();this.window=null;return;}
  if(this.window&&!this.window.isDestroyed()){if(!this.loading)this.window.webContents.send('reminder-alert:data',{...this.pending[0],count:this.pending.length});return;}
  const {x,y,width,height}=this.screen.getPrimaryDisplay().workArea;
  const win=new this.BrowserWindow({title:'Nebula reminder',width:380,height:230,x:x+Math.max(0,width-396),y:y+Math.max(0,height-246),show:false,resizable:false,minimizable:false,maximizable:false,skipTaskbar:true,alwaysOnTop:true,autoHideMenuBar:true,backgroundColor:'#0d1424',webPreferences:{preload:fileURLToPath(new URL('./reminder-alert-preload.cjs',import.meta.url)),contextIsolation:true,sandbox:true,nodeIntegration:false,autoplayPolicy:'no-user-gesture-required'}});
  this.window=win;this.loading=true;win.setAlwaysOnTop(true,'pop-up-menu');
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',event=>event.preventDefault());
  win.on('closed',()=>{if(this.window===win){this.window=null;this.pending.shift();this.loading=false;if(!this.closed)this.render();}});
  win.webContents.once('did-finish-load',()=>{if(this.window!==win||this.closed)return;this.loading=false;win.webContents.send('reminder-alert:data',{...this.pending[0],count:this.pending.length});win.showInactive();});
  win.loadFile(fileURLToPath(new URL('./reminder-alert.html',import.meta.url))).catch(error=>this.onError('Reminder popup failed: '+error.message));
 }
 close(){this.closed=true;this.pending=[];this.window?.destroy();this.window=null;this.ipcMain.removeHandler('reminder-alert:action');}
}

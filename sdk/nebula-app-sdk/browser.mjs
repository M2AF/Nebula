// Runs inside an app's isolated frame. Every privileged operation is checked again by Nebula.
const token=new URLSearchParams(location.hash.slice(1)).get('nebulaSession');
const hosted=parent!==window&&!!token,pending=new Map(),handlers=new Map(),controllers=new Map();let previewManifest;
const manifest=()=>previewManifest??=fetch('/nebula.app.json').then(r=>{if(!r.ok)throw Error('The SDK preview needs nebula.app.json.');return r.json();});
function jsonBound(value){if(JSON.stringify(value).length>65536)throw Error('SDK message exceeds 64 KiB.');}
async function preview(method,payload){
  const app=await manifest(),prefix='nebula-preview:'+app.id+':';
  if(method==='context')return {sdk:1,app:{id:app.id,name:app.name,version:app.version},permissions:app.permissions||{},theme:{background:'#171820',surface:'#232532',text:'#eef1f5',accent:'#9b9bff'},preview:true};
  if(method.startsWith('storage.')){if(!app.permissions?.storage)throw Error('This app has not requested storage permission.');const key=prefix+payload?.key;
    if(method==='storage.get'){const value=localStorage.getItem(key);return value===null?null:JSON.parse(value);}
    if(method==='storage.set'){jsonBound(payload.value);localStorage.setItem(key,JSON.stringify(payload.value));return true;}
    if(method==='storage.delete'){localStorage.removeItem(key);return true;}
    if(method==='storage.keys')return Object.keys(localStorage).filter(k=>k.startsWith(prefix)).map(k=>k.slice(prefix.length));
  }
  if(method==='ai.complete')throw Error('Local AI is available inside Nebula. Pack and install this app to test its AI permission.');
  throw Error('Unsupported preview operation.');
}
// randomUUID needs a secure context; the paired phone serves apps over plain HTTP inside Tailscale.
const requestId=()=>crypto.randomUUID?.()??(([...b])=>(b[6]=b[6]&15|64,b[8]=b[8]&63|128,b.map((x,i)=>([4,6,8,10].includes(i)?'-':'')+x.toString(16).padStart(2,'0')).join('')))(crypto.getRandomValues(new Uint8Array(16)));
function request(method,payload={},signal){
  jsonBound({method,payload});if(signal?.aborted)return Promise.reject(signal.reason||Error('Cancelled.'));
  if(!hosted)return preview(method,payload);
  return new Promise((resolve,reject)=>{const id=requestId();let timer;const finish=(error,value)=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);pending.delete(id);error?reject(error):resolve(value);};
    const abort=()=>{parent.postMessage({nebulaSdk:1,type:'cancel',id,token},'*');finish(signal.reason||Error('Cancelled.'));};
    timer=setTimeout(()=>{parent.postMessage({nebulaSdk:1,type:'cancel',id,token},'*');finish(Error('Nebula SDK request timed out.'));},method==='ai.complete'||method.startsWith('native.')?125000:20000);
    pending.set(id,finish);signal?.addEventListener('abort',abort,{once:true});parent.postMessage({nebulaSdk:1,type:'request',id,method,payload,token},'*');
  });
}
async function invokeTool(name,args,signal){const handler=handlers.get(name);if(!handler)throw Error('The app has not registered tool '+name+'.');const result=await handler(args,{signal});jsonBound(result??null);return result??null;}
window.addEventListener('message',async event=>{
  const data=event.data;if(!hosted||event.source!==parent||data?.nebulaSdk!==1||data.token!==token)return;
  if(data.type==='reply'){pending.get(data.id)?.(data.error?Error(data.error):null,data.value);return;}
  if(data.type==='theme'){applyTheme(data.value);return;}
  if(data.type==='tool-cancel'){controllers.get(data.id)?.abort(Error('Tool cancelled.'));return;}
  if(data.type==='tool'){const controller=new AbortController();controllers.set(data.id,controller);try{await ready;const value=await invokeTool(data.name,data.args,controller.signal);if(!controller.signal.aborted)parent.postMessage({nebulaSdk:1,type:'tool-reply',id:data.id,value,token},'*');}catch(error){parent.postMessage({nebulaSdk:1,type:'tool-reply',id:data.id,error:String(error.message).slice(0,2000),token},'*');}finally{controllers.delete(data.id);}}
});
const ready=request('context');
export const nebula=Object.freeze({
  ready,
  native:Object.freeze({status:()=>request('native.status'),connect:()=>request('native.connect'),disconnect:()=>request('native.disconnect'),capabilities:()=>request('native.capabilities'),sessionStatus:()=>request('native.sessionStatus'),startSession:mode=>request('native.startSession',{mode}),transferSession:mode=>request('native.transferSession',{mode}),stopSession:()=>request('native.stopSession'),
    connectProject:()=>request('native.connectProject'),
    installPortable:()=>request('native.installPortable'),cancelPortable:()=>request('native.cancelPortable'),
    connectPortable:()=>request('native.connectPortable'),connectPortableProject:()=>request('native.connectPortableProject'),recoverSession:mode=>request('native.recoverSession',{mode}),
    setAgentMode:mode=>request('native.setAgentMode',{mode}),newScene:()=>request('native.newScene'),
    checkpoint:()=>request('native.checkpoint'),openScene:()=>request('native.openScene'),saveCopy:()=>request('native.saveCopy'),
    renderPreview:()=>request('native.renderPreview'),renderGpu:()=>request('native.renderGpu'),jobStatus:jobId=>request('native.jobStatus',{jobId}),
    cancelJob:jobId=>request('native.cancelJob',{jobId})}),
  storage:Object.freeze({get:key=>request('storage.get',{key}),set:(key,value)=>request('storage.set',{key,value}),delete:key=>request('storage.delete',{key}),keys:()=>request('storage.keys')}),
  ai:Object.freeze({complete:(options,{signal}={})=>request('ai.complete',options,signal)}),
  tools:Object.freeze({register(name,handler){if(typeof handler!=='function'||handlers.has(name))throw Error('Register a unique tool handler.');handlers.set(name,handler);return ()=>handlers.delete(name);}}),
});
if(!hosted)window.nebulaDev=Object.freeze({invokeTool:(name,args)=>invokeTool(name,args,new AbortController().signal)});
// Theme values are supplied by Nebula; apps remain free to use their own presentation.
function applyTheme(theme){for(const [key,value] of Object.entries(theme||{}))if(/^#[a-f0-9]{6}$/i.test(value))document.documentElement.style.setProperty('--nebula-'+key,value);}
void ready.then(({theme})=>applyTheme(theme)).catch(()=>{});

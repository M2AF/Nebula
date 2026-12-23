import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import Ajv from 'ajv';
const byteSize=value=>Buffer.byteLength(JSON.stringify(value),'utf8');
const validKey=key=>typeof key==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(key)&&!['constructor','prototype','__proto__'].includes(key);
export class NebulaSdkRuntime{
  constructor({apps=[],dataRoot,send,ai,nativeCall,theme=()=>({})}){Object.assign(this,{dataRoot,send,ai,nativeCall,theme});this.apps=new Map(apps.map(app=>[app.id,app]));this.queues=new Map();this.calls=new Map();this.pendingTools=new Map();this.validators=new Map();this.closed=false;
    const ajv=new Ajv({strict:false,allErrors:false,validateFormats:false});for(const app of apps)for(const tool of app.manifest.agent?.tools||[])this.validators.set(app.id+'/'+tool.name,ajv.compile(tool.parameters));
  }
  list(){return [...this.apps.values()].map(({id,manifest})=>({id,name:manifest.name,version:manifest.version,entry:manifest.ui.entry,permissions:manifest.permissions||{},tools:manifest.agent?.tools?.length||0}));}
  app(id){if(this.closed)throw Error('The app runtime is closed.');const app=this.apps.get(id);if(!app)throw Error('This app is not installed and active. Restart Nebula after installing it.');return app;}
  get aiBusy(){return this.calls.size>0;}
  context(id){const {manifest}=this.app(id);const theme={};for(const [name,value] of Object.entries(this.theme()))if(['background','surface','text','accent'].includes(name)&&/^#[a-f0-9]{6}$/i.test(value))theme[name]=value;if(theme.background&&!theme.text){const rgb=[1,3,5].map(i=>parseInt(theme.background.slice(i,i+2),16)/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);theme.text=rgb.reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0)>.179?'#15171c':'#eef1f5';}return {sdk:manifest.sdk,app:{id,name:manifest.name,version:manifest.version},permissions:manifest.permissions||{},theme};}
  async storage(id,operation,payload){
    if(!this.app(id).manifest.permissions?.storage)throw Error('This app does not have storage permission.');
    if(operation!=='keys'&&!validKey(payload?.key))throw Error('Invalid app storage key.');
    const previous=this.queues.get(id)||Promise.resolve();
    const next=previous.catch(()=>{}).then(async()=>{this.app(id);const directory=join(this.dataRoot,id),file=join(directory,'storage.json');let data={};
      try{data=JSON.parse(await readFile(file,'utf8'));if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid storage.');}catch(error){if(error.code!=='ENOENT')throw Error('This app’s storage cannot be read. Existing data was preserved.');}
      if(operation==='keys')return Object.keys(data);
      if(operation==='get')return Object.hasOwn(data,payload.key)?data[payload.key]:null;
      if(operation==='delete')delete data[payload.key];else if(operation==='set'){if(payload.value===undefined||byteSize(payload.value)>65536)throw Error('A storage value can contain up to 64 KiB of JSON.');data[payload.key]=payload.value;}else throw Error('Unknown storage operation.');
      if(Object.keys(data).length>1000||byteSize(data)>1024*1024)throw Error('This app’s storage quota is 1 MiB and 1,000 keys.');
      await mkdir(directory,{recursive:true});await writeFile(file+'.tmp',JSON.stringify(data));await rename(file+'.tmp',file);return true;
    });this.queues.set(id,next);try{return await next;}finally{if(this.queues.get(id)===next)this.queues.delete(id);}
  }
  async call({appId,method,payload={},id}){
    const app=this.app(appId);if(typeof method!=='string'||method.length>80||id!==undefined&&(typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id))||!payload||typeof payload!=='object'||Array.isArray(payload)||byteSize(payload)>65536)throw Error('Invalid SDK request.');
    if(method==='context')return this.context(appId);
    if(method.startsWith('native.')){
      if(app.manifest.sdk!==2||!this.nativeCall)throw Error('This app has no native adapter.');
      return this.nativeCall(app,method,payload);
    }
    if(method.startsWith('storage.'))return this.storage(appId,method.slice(8),payload);
    if(method==='ai.complete'){
      if(!app.manifest.permissions?.ai)throw Error('This app does not have local AI permission.');
      if(typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id))throw Error('Invalid SDK call id.');
      if(Object.keys(payload).some(key=>!['prompt','system','maxTokens','temperature'].includes(key))||typeof payload.prompt!=='string'||!payload.prompt.trim()||Buffer.byteLength(payload.prompt)>24000||payload.system!==undefined&&(typeof payload.system!=='string'||Buffer.byteLength(payload.system)>4000))throw Error('Use an app prompt up to 24,000 UTF-8 bytes and system text up to 4,000 bytes.');
      const maxTokens=payload.maxTokens??1024,temperature=payload.temperature??0.3;
      if(!Number.isInteger(maxTokens)||maxTokens<256||maxTokens>4096||typeof temperature!=='number'||!Number.isFinite(temperature)||temperature<0||temperature>2)throw Error('Choose 256–4,096 output tokens and temperature 0–2.');
      if(this.aiBusy)throw Error('Another app AI request is running. Stop it or try again shortly.');
      const controller=new AbortController(),key=appId+'/'+id;this.calls.set(key,controller);const timer=setTimeout(()=>controller.abort(Error('App AI timed out.')),120000);
      try{return await this.ai({...payload,maxTokens,temperature},controller.signal,appId);}finally{clearTimeout(timer);this.calls.delete(key);}
    }
    throw Error('Unknown or unsupported SDK operation.');
  }
  cancel(appId,id){this.app(appId);this.calls.get(appId+'/'+id)?.abort(Error('App request cancelled.'));return true;}
  cancelApp(appId){for(const [key,controller] of this.calls)if(key.startsWith(appId+'/'))controller.abort(Error('App closed.'));for(const [id,pending] of this.pendingTools)if(pending.appId===appId)pending.finish(Error('App closed.'));}
  reply({appId,id,value,error}){const pending=this.pendingTools.get(id);if(!pending||pending.appId!==appId)return false;if(byteSize(value??null)>65536)throw Error('App tool result exceeds 64 KiB.');pending.finish(error?Error(String(error).slice(0,2000)):null,value??null);return true;}
  tools({planOnly=false}={}){if(planOnly)return [];return [...this.apps.values()].flatMap(app=>(app.manifest.agent?.tools||[]).map(tool=>({definition:{type:'function',function:{name:`app_${app.id.replaceAll('-','_')}_${tool.name}`,description:`${app.manifest.name}: ${tool.description}`,parameters:tool.parameters}},risk:'external',run:async(args,signal)=>{
    const validate=this.validators.get(app.id+'/'+tool.name);if(!validate(args))throw Error('Invalid app tool arguments.');signal?.throwIfAborted();const id=randomUUID();
    return new Promise((resolve,reject)=>{let timer;const abort=()=>finish(signal.reason||Error('App tool cancelled.'));const finish=(error,value)=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);this.pendingTools.delete(id);if(error){this.send({type:'sdk-tool-cancel',appId:app.id,id});reject(error);}else resolve({data:value});};
      timer=setTimeout(()=>finish(Error('The app tool did not respond within 30 seconds.')),30000);this.pendingTools.set(id,{appId:app.id,finish});signal?.addEventListener('abort',abort,{once:true});this.send({type:'sdk-tool-request',appId:app.id,id,name:tool.name,args});
    });
  }})));}
  close(){for(const id of this.apps.keys())this.cancelApp(id);this.closed=true;}
}

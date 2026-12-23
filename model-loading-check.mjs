// Private, sequential load/residency probe. Never downloads models or changes app settings.
import {parseArgs} from 'node:util';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {checkDir} from './check-output.mjs';
const {values}=parseArgs({options:{url:{type:'string'},contexts:{type:'string',default:'65536,32768,16384,8192'},label:{type:'string',default:'q8-fa'},'smart-context':{type:'string',default:'65536'},'fast-gpu':{type:'string',default:'999'},'smart-gpu':{type:'string',default:'999'}}});
const endpoint=new URL(values.url);
if(endpoint.hostname!=='127.0.0.1'||!endpoint.port||['11434','8188','8888','4317'].includes(endpoint.port))throw Error('An explicitly private loopback endpoint is required.');
const host=endpoint.origin,smart='gemma4:12b',fast='gemma4:e4b-it-q4_K_M',root=checkDir('latency2');
if(!/^[a-z0-9_-]+$/i.test(values.label))throw Error('Bad evidence label.');
const contexts=values.contexts.split(',').map(Number),smartContext=Number(values['smart-context']);
if(!contexts.every(n=>[8192,16384,32768,65536].includes(n)))throw Error('Unsupported probe context.');
const exec=promisify(execFile),report={created:new Date().toISOString(),settings:values,environment:Object.fromEntries(['OLLAMA_KV_CACHE_TYPE','OLLAMA_FLASH_ATTENTION','OLLAMA_MAX_LOADED_MODELS'].map(k=>[k,process.env[k]])),stages:[]};
const file=join(root,'loads-'+values.label+'.json');
async function api(path,body){const r=await fetch(host+path,{...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(360000)});const result=await r.json();if(!r.ok||result.error)throw Error(JSON.stringify(result));return result;}
const ps=async()=>((await api('/api/ps')).models||[]);
async function memory(){try{const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command','@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Select-Object Name,DedicatedUsage,SharedUsage) | ConvertTo-Json -Compress'],{windowsHide:true,timeout:15000});return JSON.parse(stdout);}catch(e){return {unavailable:e.message};}}
async function save(){await writeFile(file,JSON.stringify(report,null,2));}
async function unload(){for(const m of await ps())await api('/api/generate',{model:m.name,keep_alive:0,stream:false});}
async function stage(model,context,name){
 const before=await ps(),started=performance.now(),at=new Date().toISOString();
 const options={num_ctx:context,num_gpu:Number(model===smart?values['smart-gpu']:values['fast-gpu'])};
 const load=await api('/api/generate',{model,stream:false,keep_alive:-1,options});
 const wallMs=Math.round(performance.now()-started),loaded=await ps(),tokenStart=performance.now();
 const answer=await api('/api/chat',{model,stream:false,keep_alive:-1,think:false,messages:[{role:'user',content:'Reply with OK.'}],options:{...options,temperature:0,num_predict:8}});
 const after=await ps(),data={name,model,context,at,before,after,wallMs,reportedLoadMs:Number.isFinite(load.load_duration)?load.load_duration/1e6:null,firstReplyMs:Math.round(performance.now()-tokenStart),answer:answer.message?.content,usage:{loadMs:answer.load_duration==null?null:answer.load_duration/1e6,promptTokens:answer.prompt_eval_count,outputTokens:answer.eval_count,promptMs:answer.prompt_eval_duration/1e6,decodeMs:answer.eval_duration/1e6},memory:await memory()};
 report.stages.push(data);await save();console.log(JSON.stringify({name,wallMs,replyMs:data.firstReplyMs,resident:after.map(m=>({name:m.name,ctx:m.context_length})),answer:data.answer}));
 return data;
}
try{
 for(const context of contexts){
  await unload();report.stages.push({name:'baseline-'+context,memory:await memory()});await save();
  await stage(smart,smartContext,'smart-before-fast'+context);
  const f=await stage(fast,context,'fast'+context);
  const together=f.after.some(m=>m.name===smart)&&f.after.some(m=>m.name===fast);
  if(together||context===65536){
   const s=await stage(smart,smartContext,'switch-back-smart-from'+context);
   if(together)await stage(fast,context,'switch-back-fast'+context);
  }
 }
 report.completed=true;await save();
} catch(error){report.error=String(error.stack||error);await save();throw error;}
finally{await unload();}

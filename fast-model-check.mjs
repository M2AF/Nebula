// Sequential Fast-model benchmark. Never changes defaults or starts services.
// Uses the unchanged representative runner; evidence is disposable OS-temp data.
import {parseArgs} from 'node:util';
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {checkDir} from './check-output.mjs';
import {normalizeSettings,ollamaLedger} from './ollama.mjs';
import {readHardware} from './gemma-models.mjs';
import {runOneTask,summarizeRuns,stats} from './evals/representative-runner.mjs';
import {REPRESENTATIVE_TASKS,heldOutDigest} from './evals/representative-suite.mjs';

const exec=promisify(execFile);
const {values}=parseArgs({options:{
 url:{type:'string'},model:{type:'string'},context:{type:'string'},
 trials:{type:'string',default:'3'},'trial-start':{type:'string',default:'1'},phase:{type:'string',default:'before'},
 mode:{type:'string',default:'suite'},help:{type:'boolean'}
}});
if(values.help){
 console.log('node fast-model-check.mjs --url http://127.0.0.1:PRIVATE_PORT --model TAG --context N [--trials 3 --trial-start 1 --phase before|after --mode suite|residency|inventory]');
 process.exit(0);
}
const endpoint=new URL(values.url||'http://invalid');
if(!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname) ||
 !endpoint.port || ['11434','8188','8888','4317'].includes(endpoint.port) ||
 endpoint.pathname!=='/' || endpoint.search || endpoint.hash || endpoint.username || endpoint.password ||
 endpoint.protocol!=='http:')throw Error('An explicit private loopback endpoint is required.');
const host=endpoint.origin,numCtx=Number(values.context),trials=Number(values.trials),trialStart=Number(values['trial-start']);
if(!['suite','inventory','residency'].includes(values.mode))throw Error('Unknown benchmark mode.');
if(!/^[a-z0-9_-]{1,40}$/i.test(values.phase))throw Error('Use a simple phase label.');
if(values.mode!=='inventory' && (!Number.isInteger(numCtx)||numCtx<8192||numCtx>131072))throw Error('Specify context8192..131072.');
if(!Number.isInteger(trials)||trials<1||trials>10 || !Number.isInteger(trialStart)||trialStart<1||trialStart+trials>11)throw Error('Trial range must stay within1..10.');
const nativeFetch=globalThis.fetch,root=checkDir('fast-model');
async function request(path,body){
 const response=await nativeFetch(host+path,{...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(300000)});
 const text=await response.text();let result;try{result=JSON.parse(text)}catch{throw Error(path+': invalid JSON '+text.slice(0,300))}
 if(!response.ok || result.error)throw Error(path+': '+(result.error||response.status));
 return result;
}
async function ps(){return (await request('/api/ps')).models||[]}
async function unloadAll(){
 // Only this explicitly private endpoint, only tags it reports resident.
 for(const model of await ps()){
  await request('/api/generate',{model:model.name,keep_alive:0,stream:false});
  ollamaLedger.unloaded(host,model.name);
 }
 const left=await ps();if(left.length)throw Error('Private models did not unload: '+left.map(m=>m.name));
}
async function load(model,context){
 await ollamaLedger.claim(host,model);
 const start=performance.now();
 const result=await request('/api/generate',{model,keep_alive:-1,stream:false,options:{num_ctx:context,num_gpu:999}});
 ollamaLedger.used(host,model,-1);
 const models=await ps(),loaded=models.find(m=>m.name===model);
 if(!loaded || loaded.context_length!==context)throw Error('Requested context '+context+' but private residency reports '+(loaded?.context_length??'no model')+'.');
 if(!(loaded.size_vram>0))throw Error('GPU cohort has no GPU allocation; refusing to report an unintended CPU fallback.');
 return {wallMs:Math.round(performance.now()-start),backendLoadMs:Number.isFinite(result.load_duration)?result.load_duration/1e6:null,models};
}
async function windowsMemory(){
 try{
  const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',
   '@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Select-Object Name,DedicatedUsage,SharedUsage) | ConvertTo-Json -Compress'],{windowsHide:true,timeout:15000});
  return JSON.parse(stdout.trim()||'[]');
 }catch(error){return {unavailable:String(error.message).slice(0,180)}}
}
async function atomic(file,value){await writeFile(file+'.tmp',JSON.stringify(value,null,2));await rename(file+'.tmp',file)}
const tags=await request('/api/tags');
if(values.mode==='inventory'){
 const hardware=await readHardware(),models=[];
 for(const entry of tags.models||[]){
  try{const shown=await request('/api/show',{model:entry.name});models.push({...entry,capabilities:shown.capabilities,parameters:shown.parameters,modelInfo:shown.model_info});}
  catch(error){models.push({...entry,error:error.message});}
 }
 const inventory={created:new Date().toISOString(),server:await request('/api/version'),hardware,models,memory:await windowsMemory()};
 await atomic(join(root,'inventory.json'),inventory);console.log(JSON.stringify(inventory,null,2));process.exit(0);
}
if(!(tags.models||[]).some(m=>m.name===values.model || m.name===values.model+':latest'))throw Error('Model not installed on private server; no download is attempted.');
const shown=await request('/api/show',{model:values.model});
const nativeContext=Object.entries(shown.model_info||{}).find(([key])=>key.endsWith('.context_length'))?.[1];
if(nativeContext && numCtx>nativeContext)throw Error('Requested '+numCtx+' exceeds installed model native context '+nativeContext+'. Use a separate labelled lower-context control.');
const model=values.model,label=model.replace(/[^a-z0-9_-]/gi,'_')+'-'+numCtx+'-'+values.phase+'-t'+trialStart+'n'+trials;
const metadata={schema:1,created:new Date().toISOString(),model,numCtx,trials,trialStart,phase:values.phase,
 server:await request('/api/version'),hardware:await readHardware(),heldOutSha256:heldOutDigest(),
 capabilities:shown.capabilities,modelDetails:shown.details,nativeContext,
 environment:Object.fromEntries(['OLLAMA_FLASH_ATTENTION','OLLAMA_KV_CACHE_TYPE','OLLAMA_NUM_PARALLEL','OLLAMA_MAX_LOADED_MODELS','OLLAMA_VULKAN','OLLAMA_LLM_LIBRARY'].map(key=>[key,process.env[key]??null])),sourceHashes:{}};
for(const path of ['agent.mjs','run-evidence.mjs','workspace-tools.mjs','word-agent-tools.mjs','photoshoot-agent-tools.mjs','model-profiles.mjs','ollama.mjs','pdf-agent-tools.mjs','fast-model-check.mjs','evals/representative-suite.mjs','evals/representative-runner.mjs']){
 metadata.sourceHashes[path]=createHash('sha256').update(await readFile(new URL(path,import.meta.url))).digest('hex');
}
const reportFile=join(root,label+'-'+values.mode+'.json');
if(values.mode==='residency'){
 await unloadAll();
 try{
  const baselineMemory=await windowsMemory();
  const smart=await load('gemma4:12b',32768),smartMemory=await windowsMemory();
  let fast,error;try{fast=await load(model,numCtx)}catch(caught){error=caught.message}
  const resident=await ps(),combinedMemory=await windowsMemory();
  let vision=null;
  if(!error && shown.capabilities?.includes('vision')){
   try{
    const started=performance.now();
    await request('/api/chat',{model,stream:false,think:false,keep_alive:-1,
     messages:[{role:'user',content:'Describe this image in one word.',images:['iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAABL0lEQVR4nO3SMQEAIAzAsEmaf1U4ABkczZG/R+fsXrrmdwAGwAAYAANgAAyAATAABsAAGAADYAAMgAEwAAbAABgAA2AADIABMAAGwAAYAANgAAyAATAABsAAGAADYAAMgAEwAAbAABggzgBxBogzQJwB4gwQZ4A4A8QZIM4AcQaIM0CcAeIMEGeAOAPEGSDOAHEGiDNAnAHiDBBngDgDxBkgzgBxBogzQJwB4gwQZ4A4A8QZIM4AcQaIM0CcAeIMEGeAOAPEGSDOAHEGiDNAnAHiDBBngDgDxBkgzgBxBogzQJwB4gwQZ4A4A8QZIM4AcQaIM0CcAeIMEGeAOAPEGSDOAHEGiDNAnAHiDBBngDgDxBkgzgBxBogzQJwB4gwQZ4A4A8QZIM4AcQaIM0DcA+tPyJ5NtqvRAAAAAElFTkSuQmCC']}],
     options:{num_ctx:numCtx,num_gpu:999,num_predict:1,temperature:0}});
    vision={wallMs:Math.round(performance.now()-started),resident:await ps(),memory:await windowsMemory()};
    vision.residentTogether=vision.resident.some(m=>m.name==='gemma4:12b')&&vision.resident.some(m=>m.name===model);
   }catch(caught){vision={error:caught.message,resident:await ps()};}
  }
  const smartPresent=resident.some(m=>m.name==='gemma4:12b'),fastPresent=resident.some(m=>m.name===model);
  const vram=resident.reduce((sum,m)=>sum+(m.size_vram||0),0),capacity=metadata.hardware.gpu?.vram;
  const report={...metadata,baselineMemory,smart,smartMemory,fast,error,resident,combinedMemory,vision,smartPresent,fastPresent,
   residentTogether:smartPresent&&fastPresent,vramBytes:vram,capacityMinusReportedResidency:capacity?capacity-vram:null,
   note:'Capacity minus /api/ps residency is an estimate; Windows counters include other apps/desktop. A missing Smart model means eviction, not coexistence.'};
  await atomic(reportFile,report);console.log(JSON.stringify(report,null,2));
 }finally{await unloadAll();}
 process.exit(0);
}
const settings=normalizeSettings({model,numCtx,numGpu:999,temperature:0,think:false,maxSteps:12,numPredict:1024,keepAlive:'30m'});
await unloadAll();
metadata.baselineMemory=await windowsMemory();
let active=null;
globalThis.fetch=async(input,options)=>{
 const isChat=String(input)===host+'/api/chat';
 const task=active;
 if(isChat&&task&&options?.body){
  const payload=JSON.parse(options.body);
  if(task.pending.length){
   const tools=(payload.messages||[]).filter(m=>m.role==='tool').slice(-task.pending.length);
   for(let i=0;i<Math.min(tools.length,task.pending.length);i++){
    const call=task.pending[i];let result;try{result=JSON.parse(tools[i].content)}catch{result={text:String(tools[i].content).slice(0,1000)}}
    task.toolResults.push({...call,result});
   }
   task.pending=[];
  }
 }
 const response=await nativeFetch(input,options);
 if(!isChat||!task||!response.body)return response;
 let buffer='';const decoder=new TextDecoder();
 const parse=line=>{
  if(!line.trim())return;
  let chunk;try{chunk=JSON.parse(line)}catch{return}
  for(const call of chunk.message?.tool_calls||[])task.pending.push({name:call.function?.name,args:call.function?.arguments});
  if(chunk.done)task.usage.push({loadMs:(chunk.load_duration||0)/1e6,promptTokens:chunk.prompt_eval_count,outputTokens:chunk.eval_count,
   promptMs:(chunk.prompt_eval_duration||0)/1e6,outputMs:(chunk.eval_duration||0)/1e6});
 };
 const stream=response.body.pipeThrough(new TransformStream({
  transform(bytes,controller){controller.enqueue(bytes);buffer+=decoder.decode(bytes,{stream:true});const lines=buffer.split('\n');buffer=lines.pop();for(const line of lines)parse(line)},
  flush(){buffer+=decoder.decode();if(buffer)parse(buffer)}
 }));
 return new Response(stream,{status:response.status,statusText:response.statusText,headers:response.headers});
};
const runs=[],diagnostics=[],allocationSamples=[];
try{
 const coldLoad=await load(model,numCtx);
 await atomic(reportFile,{...metadata,coldLoad,settings,runs,diagnostics});
 for(let trial=trialStart;trial<trialStart+trials;trial++)for(const task of REPRESENTATIVE_TASKS){
  active={id:task.id,trial,toolResults:[],usage:[],pending:[]};
  const result=await runOneTask({task,trial,host,settings});
  const diag=active;active=null;
  diag.captureCoverage={observed:diag.toolResults.length,actual:result.toolCalls,pending:diag.pending.length};
  diagnostics.push(diag);runs.push(result);
  allocationSamples.push({trial,id:task.id,models:await ps()});
  const report={...metadata,coldLoad,settings,runs,diagnostics,allocationSamples,summary:summarizeRuns(runs)};
  await atomic(reportFile,report);
  console.log(trial+' '+task.id+' gt='+result.groundTruthOk+' aligned='+result.alignedVerifiedSuccess+' strict='+result.verifiedSuccess+' calls='+result.toolCalls+' repeat='+result.unproductiveRepeats);
 }
 const summary=summarizeRuns(runs),loads=diagnostics.flatMap(d=>d.usage.map(u=>u.loadMs)),resident=await ps(),finalMemory=await windowsMemory();
 await atomic(reportFile,{...metadata,coldLoad,settings,runs,diagnostics,summary,allocationSamples,requestLoadMs:stats(loads),resident,finalMemory});
 console.log('SUMMARY '+JSON.stringify({model,numCtx,...summary,reportFile}));
}catch(error){
 await atomic(reportFile,{...metadata,settings,runs,diagnostics,summary:summarizeRuns(runs),error:String(error.stack||error),incomplete:true});
 throw error;
}finally{active=null;globalThis.fetch=nativeFetch;await unloadAll();}

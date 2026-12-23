// Real Electron chat benchmark through a transparent private Ollama proxy.
import {createServer} from 'node:http';
import {parseArgs} from 'node:util';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {_electron as electron} from 'playwright';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import {checkDir} from './check-output.mjs';
const {values}=parseArgs({options:{url:{type:'string'},source:{type:'string'},label:{type:'string',default:'baseline'},role:{type:'string',default:'smart'},count:{type:'string',default:'20'},context:{type:'string',default:'65536'},'fast-context':{type:'string',default:'0'},settings:{type:'string'},'switch-check':{type:'boolean'},'embedding-url':{type:'string'},evidence:{type:'string',default:'latency3'},cold:{type:'boolean'},'keep-profile':{type:'boolean'}}});
const upstream=new URL(values.url);
if(upstream.hostname!=='127.0.0.1'||!upstream.port||['11434','8188','8888','4317'].includes(upstream.port))throw Error('Private endpoint required.');
if(!/^[a-z0-9_-]+$/i.test(values.label))throw Error('Bad label.');
const root=checkDir(values.evidence),source=resolve(values.source||fileURLToPath(new URL('.',import.meta.url))),profile=await mkdtemp(join(tmpdir(),'nebula-latency2-profile-'));
const tasks=[
 {id:'capital',prompt:'What is the capital of Australia? Answer in one sentence.',check:a=>/Canberra/i.test(a)&&!/^Sydney/i.test(a)},
 {id:'polite',prompt:'Rewrite this more politely: "send me the report now".',check:a=>/report/i.test(a)&&/please|could|would|kind|mind/i.test(a)},
 {id:'haiku',prompt:'Write a haiku about rain.',check:a=>/rain|drop|cloud|wet|drip|puddle|shower/i.test(a)&&a.trim().split(/\n/).filter(s=>s.trim()&&!/^\*?\*?(?:here|haiku)/i.test(s)).length>=3},
 {id:'colours',prompt:'List three primary colours, comma separated, nothing else.',check:a=>/red/i.test(a)&&/blue/i.test(a)&&/yellow|green/i.test(a)&&a.split(',').length===3&&!/[\n]/.test(a.trim())},
 {id:'synonyms',prompt:'Give two synonyms for quick, comma separated, nothing else.',check:a=>/fast|swift|rapid|speedy|brisk/i.test(a)&&a.includes(',')}
];
const wire=[],errors=[],runs=[];let active=null,activeStart=null;
const proxy=createServer(async(req,res)=>{
 try{
  let raw='';for await(const bytes of req)raw+=bytes;
  if(req.url==='/api/pull'){res.writeHead(403,{'content-type':'application/json'});res.end(JSON.stringify({error:'Downloads forbidden in this check.'}));return;}
  const body=raw?JSON.parse(raw):null,chat=req.url==='/api/chat',entry=chat?{task:active,at:new Date().toISOString(),model:body.model,context:body.options?.num_ctx,think:body.think,tools:body.tools?.length||0,systemChars:(body.messages||[]).filter(m=>m.role==='system').reduce((s,m)=>s+(m.content||'').length,0),requestChars:raw.length,requestFromSubmitMs:activeStart===null?null:Math.round(performance.now()-activeStart),firstDeltaMs:null,firstContentMs:null,thinkingChars:0,contentChars:0,schemaChars:JSON.stringify(body.tools||[]).length,done:null}:null;
  const started=performance.now();
  const response=await fetch((req.url==='/api/embed' && values['embedding-url'] ? values['embedding-url'] : upstream.origin)+req.url,{method:req.method,...(body?{headers:{'content-type':'application/json'},body:raw}:{}),signal:AbortSignal.timeout(240000)});
  res.writeHead(response.status,{'content-type':response.headers.get('content-type')||'application/json'});
  let pending='';
  for await(const bytes of response.body){
   res.write(bytes);
   if(entry){
    pending+=Buffer.from(bytes).toString('utf8');const lines=pending.split('\n');pending=lines.pop();
    for(const line of lines){try{const chunk=JSON.parse(line);if(entry.firstDeltaMs===null&&(chunk.message?.thinking||chunk.message?.content||chunk.message?.tool_calls?.length))entry.firstDeltaMs=Math.round(performance.now()-started);entry.thinkingChars+=(chunk.message?.thinking||'').length;entry.contentChars+=(chunk.message?.content||'').length;if(entry.firstContentMs===null&&chunk.message?.content)entry.firstContentMs=Math.round(performance.now()-started);if(chunk.done)entry.done=chunk;}catch{}}
   }
  }
  if(entry){entry.wallMs=Math.round(performance.now()-started);wire.push(entry);}res.end();
 }catch(error){res.statusCode=502;res.end(JSON.stringify({error:error.message}));errors.push(error.message);}
});
await new Promise(r=>proxy.listen(0,'127.0.0.1',r));
const host='http://127.0.0.1:'+proxy.address().port;
const state=migrateWorkspace();
state.settings=normalizeSettings({model:'gemma4:12b',fastModel:'gemma4:e4b-it-q4_K_M',numCtx:Number(values.context),fastContext:Number(values['fast-context']),numGpu:999,thinkingEffort:'auto',thinkingDefaultVersion:2,keepAlive:'30m',ollamaUrl:host,ollamaAutoStart:false,comfyUrl:'http://127.0.0.1:19',comfyAutoStart:false,unslothUrl:'http://127.0.0.1:19',unslothAutoStart:false,pcAssistantEnabled:false,cpuAdvisor:false,swarmWorkers:0,setupDone:true,useFast:values.role==='fast',...JSON.parse(values.settings||'{}')});
await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
async function waitForReply(page){
 await page.waitForFunction(()=>{
  for(const button of document.querySelectorAll('#pending-approvals button')){
   if(button.textContent.trim()==='Deny'&&!button.dataset.benchmarkDenied&&button.getClientRects().length){
    button.dataset.benchmarkDenied='true';
    (window.__benchmarkDenials||=[]).push({at:performance.now(),task:document.querySelector('#pending-approvals').innerText});
    button.click();
   }
  }
  return document.querySelector('.message.assistant')&&document.querySelector('#stop')?.hidden;
 },null,{timeout:180000,polling:25});
}
let app;
const file=join(root,'app-'+values.label+'.json');
async function save(){await writeFile(file,JSON.stringify({created:new Date().toISOString(),source,settings:state.settings,tasks:tasks.map(({id,prompt})=>({id,prompt})),runs,wire,errors},null,2));}
try{
 app=await electron.launch({args:['--disable-gpu',join(source,'desktop.mjs')],env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'outputs'),OLLAMA_HOST:host,GEMMA_PHONE_PORT:'49759',OFFICE_PORT:'19',AGENT_OFFICE_HOME:join(profile,'office'),GEMMA_HARNESS_OFFICE_DIR:join(profile,'no-office')}});
 const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
 await page.locator('#prompt').waitFor({timeout:45000});
 await page.evaluate(()=>localStorage.setItem('nebula.adaptive','false'));
 await page.reload();await page.locator('#prompt').waitFor({timeout:30000});
 if(values['switch-check']){
  const list=(await(await fetch(upstream.origin+'/api/ps')).json()).models||[];
  for(const m of list)await fetch(upstream.origin+'/api/generate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:m.name,keep_alive:0,stream:false})});
 }
 await page.evaluate(()=>window.workspace.preloadModel());
 if(values['switch-check']){
  for(let i=0;i<6;i++){
   const fast=i%2===0,id=fast?'use-fast':'use-smart',started=performance.now();
   await page.locator('#'+id).click();
   await page.waitForFunction(id=>document.querySelector('#'+id).getAttribute('aria-pressed')==='true'&&!document.querySelector('#'+id).disabled,id,{timeout:180000});
   await page.waitForFunction(()=>document.querySelector('#rt-model').dataset.state==='ready',null,{timeout:10000});
   const models=(await(await fetch(upstream.origin+'/api/ps')).json()).models||[];
   const expected=fast?'gemma4:e4b-it-q4_K_M':'gemma4:12b';
   const match=models.find(m=>m.name===expected);
   if(!match||match.context_length!==(fast?16384:65536))throw Error('Stale model context or readiness');
   if(i>0&&(!models.some(m=>m.name==='gemma4:12b')||!models.some(m=>m.name==='gemma4:e4b-it-q4_K_M')))throw Error('Pair evicted during UI switch');
   const readyMs=Math.round(performance.now()-started),token='NEBULA'+i+(fast?'FAST':'SMART');
   await page.locator('#new-chat').click();
   await page.waitForFunction(()=>!document.querySelector('#messages .message.assistant')&&!document.querySelector('#messages .message.live'));
   active='switch-'+i;activeStart=performance.now();const requestStart=wire.length;
   await page.locator('#prompt').fill('Reply with exactly this token and nothing else: '+token);
   await page.locator('#ask').click();
   await waitForReply(page);
   const snapshot=await page.evaluate(()=>window.workspace.load());
   const messages=snapshot.messages||snapshot.chats?.find(c=>c.id===(snapshot.activeId||snapshot.activeChatId))?.messages||[];
   const answer=[...messages].reverse().find(m=>m.role==='assistant')?.content||'';
   const requests=wire.slice(requestStart);
   if(answer.trim()!==token||!requests.length||requests.some(r=>r.model!==expected||r.context!==(fast?16384:65536)))throw Error('UI switch routed stale model/context or answer: '+answer);
   if(requests.some(r=>(r.done?.load_duration||0)>1000000000))throw Error('UI switch chat incurred a reload');
   const after=(await(await fetch(upstream.origin+'/api/ps')).json()).models||[];
   if(after.length!==2||!after.some(m=>m.name==='gemma4:12b'&&m.context_length===65536)||!after.some(m=>m.name==='gemma4:e4b-it-q4_K_M'&&m.context_length===16384))throw Error('Pair lost after switched chat');
   runs.push({id:i,role:fast?'fast':'smart',wallMs:readyMs,replyMs:Math.round(performance.now()-activeStart),answer,initial:i===0,ready:true,models:after,requests});
   console.log(JSON.stringify(runs.at(-1)));await save();
  }
 }
 for(let i=-1;i<Number(values.count);i++){
  const task=tasks[(i+tasks.length)%tasks.length];active=i<0?'warmup':i;
  await page.locator('#new-chat').click();
  await page.waitForFunction(()=>!document.querySelector('#messages .message.assistant')&&!document.querySelector('#messages .message.live'));
  await page.locator('#prompt').fill(task.prompt);
  const isCold=values.cold && i===0;
  if(isCold){const models=await(await fetch(upstream.origin+'/api/ps')).json();for(const model of models.models||[])if(model.name===(values.role==='fast'?'gemma4:e4b-it-q4_K_M':'gemma4:12b'))await fetch(upstream.origin+'/api/generate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:model.name,keep_alive:0,stream:false})});}
  await page.evaluate(()=>{window.__latency={start:performance.now(),first:null};window.__latencyObserver?.disconnect();window.__latencyObserver=new MutationObserver(()=>{const text=[...document.querySelectorAll('#messages .live-copy, #messages .message.assistant .markdown-copy')].some(e=>e.textContent.trim());if(text&&window.__latency.first===null)window.__latency.first=performance.now()-window.__latency.start;});window.__latencyObserver.observe(document.querySelector('#messages'),{subtree:true,childList:true,characterData:true});});
  await page.evaluate(()=>window.__benchmarkDenials=[]);
  const wireStart=wire.length,start=performance.now();activeStart=start;
  await page.locator('#ask').click();
  await waitForReply(page);
  const wallMs=Math.round(performance.now()-start),snapshot=await page.evaluate(()=>window.workspace.load());
  const messages=snapshot.messages||snapshot.chats?.find(c=>c.id===(snapshot.activeId||snapshot.activeChatId))?.messages||[];
  const answer=[...messages].reverse().find(m=>m.role==='assistant')?.content||'';
  const requests=wire.slice(wireStart);
  if(i>=0){const result={trial:i+1,id:task.id,prompt:task.prompt,answer,correct:task.check(answer),wallMs,firstTokenMs:await page.evaluate(()=>window.__latency.first),thermalState:isCold?'cold':'warm',denials:await page.evaluate(()=>window.__benchmarkDenials||[]),requests};runs.push(result);console.log(JSON.stringify({trial:result.trial,id:task.id,correct:result.correct,wallMs,turns:requests.length,promptTokens:requests.reduce((s,r)=>s+(r.done?.prompt_eval_count||0),0),thinkingChars:requests.reduce((s,r)=>s+r.thinkingChars,0)}));await save();}
 }
 await save();
 console.log('ANSWER_CHECKS '+runs.filter(r=>r.correct).length+'/'+runs.length);
}catch(error){
 errors.push(error.stack||String(error));await save();
 if(app)for(const [i,page]of app.windows().entries())await writeFile(join(root,values.label+'-failure-'+i+'.html'),await page.content().catch(()=>''));throw error;
}finally{
 await app?.close().catch(()=>{});await new Promise(r=>proxy.close(r));if(!values['keep-profile'])await rm(profile,{recursive:true,force:true,maxRetries:3});
}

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
const {values}=parseArgs({options:{url:{type:'string'},source:{type:'string'},label:{type:'string',default:'baseline'},role:{type:'string',default:'smart'},count:{type:'string',default:'20'},context:{type:'string',default:'65536'},'fast-context':{type:'string',default:'0'},settings:{type:'string'}}});
const upstream=new URL(values.url);
if(upstream.hostname!=='127.0.0.1'||!upstream.port||['11434','8188','8888','4317'].includes(upstream.port))throw Error('Private endpoint required.');
if(!/^[a-z0-9_-]+$/i.test(values.label))throw Error('Bad label.');
const root=checkDir('latency2'),source=resolve(values.source||fileURLToPath(new URL('.',import.meta.url))),profile=await mkdtemp(join(tmpdir(),'nebula-latency2-profile-'));
const tasks=[
 {id:'capital',prompt:'What is the capital of Australia? Answer in one sentence.',check:a=>/Canberra/i.test(a)&&!/^Sydney/i.test(a)},
 {id:'polite',prompt:'Rewrite this more politely: "send me the report now".',check:a=>/report/i.test(a)&&/please|could|would|kind|mind/i.test(a)},
 {id:'haiku',prompt:'Write a haiku about rain.',check:a=>/rain|drop|cloud|wet|drip|puddle|shower/i.test(a)&&a.trim().split(/\n/).filter(s=>s.trim()&&!/^\*?\*?(?:here|haiku)/i.test(s)).length>=3},
 {id:'colours',prompt:'List three primary colours, comma separated, nothing else.',check:a=>/red/i.test(a)&&/blue/i.test(a)&&/yellow|green/i.test(a)&&a.split(',').length===3&&!/[\n]/.test(a.trim())},
 {id:'synonyms',prompt:'Give two synonyms for quick, comma separated, nothing else.',check:a=>/fast|swift|rapid|speedy|brisk/i.test(a)&&a.includes(',')}
];
const wire=[],errors=[],runs=[];let active=null;
const proxy=createServer(async(req,res)=>{
 try{
  let raw='';for await(const bytes of req)raw+=bytes;
  if(req.url==='/api/pull'){res.writeHead(403,{'content-type':'application/json'});res.end(JSON.stringify({error:'Downloads forbidden in this check.'}));return;}
  const body=raw?JSON.parse(raw):null,chat=req.url==='/api/chat',entry=chat?{task:active,at:new Date().toISOString(),model:body.model,context:body.options?.num_ctx,think:body.think,tools:body.tools?.length||0,systemChars:(body.messages||[]).filter(m=>m.role==='system').reduce((s,m)=>s+(m.content||'').length,0),requestChars:raw.length,firstDeltaMs:null,firstContentMs:null,thinkingChars:0,contentChars:0,schemaChars:JSON.stringify(body.tools||[]).length,done:null}:null;
  const started=performance.now();
  const response=await fetch(upstream.origin+req.url,{method:req.method,...(body?{headers:{'content-type':'application/json'},body:raw}:{}),signal:AbortSignal.timeout(240000)});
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
let app;
const file=join(root,'app-'+values.label+'.json');
async function save(){await writeFile(file,JSON.stringify({created:new Date().toISOString(),source,settings:state.settings,tasks:tasks.map(({id,prompt})=>({id,prompt})),runs,wire,errors},null,2));}
try{
 app=await electron.launch({args:['--disable-gpu',join(source,'desktop.mjs')],env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'outputs'),OLLAMA_HOST:host,GEMMA_PHONE_PORT:'49759',OFFICE_PORT:'19',AGENT_OFFICE_HOME:join(profile,'office'),GEMMA_HARNESS_OFFICE_DIR:join(profile,'no-office')}});
 const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
 await page.locator('#prompt').waitFor({timeout:45000});
 await page.evaluate(()=>localStorage.setItem('nebula.adaptive','false'));
 await page.reload();await page.locator('#prompt').waitFor({timeout:30000});
 await page.evaluate(()=>window.workspace.preloadModel());
 for(let i=-1;i<Number(values.count);i++){
  const task=tasks[(i+tasks.length)%tasks.length];active=i<0?'warmup':i;
  await page.locator('#new-chat').click();
  await page.locator('#prompt').fill(task.prompt);
  const wireStart=wire.length,start=performance.now();
  await page.locator('#ask').click();
  await page.waitForFunction(()=>document.querySelector('.message.assistant')&&document.querySelector('#stop')?.hidden,{},{timeout:180000,polling:25});
  const wallMs=Math.round(performance.now()-start),snapshot=await page.evaluate(()=>window.workspace.load());
  const messages=snapshot.messages||snapshot.chats?.find(c=>c.id===(snapshot.activeId||snapshot.activeChatId))?.messages||[];
  const answer=[...messages].reverse().find(m=>m.role==='assistant')?.content||'';
  const requests=wire.slice(wireStart);
  if(i>=0){const result={trial:i+1,id:task.id,prompt:task.prompt,answer,correct:task.check(answer),wallMs,requests};runs.push(result);console.log(JSON.stringify({trial:result.trial,id:task.id,correct:result.correct,wallMs,turns:requests.length,promptTokens:requests.reduce((s,r)=>s+(r.done?.prompt_eval_count||0),0),thinkingChars:requests.reduce((s,r)=>s+r.thinkingChars,0)}));await save();}
 }
 await save();
 if(runs.some(r=>!r.correct))process.exitCode=2;
}finally{
 await app?.close().catch(()=>{});await new Promise(r=>proxy.close(r));await rm(profile,{recursive:true,force:true,maxRetries:3});
}

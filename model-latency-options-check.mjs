import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {_electron as electron} from 'playwright';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
const requests=[],errors=[];
const server=createServer(async(req,res)=>{
 let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};
 requests.push({path:req.url,body});res.setHeader('content-type','application/json');
 if(req.url==='/api/ps')return res.end('{"models":[]}');
 if(req.url==='/api/tags')return res.end(JSON.stringify({models:['gemma4:12b','gemma4:e4b-it-q4_K_M','embeddinggemma'].map(name=>({name,size:1e9}))}));
 if(req.url==='/api/version')return res.end('{"version":"0.40.21"}');
 if(req.url==='/api/embed')return res.end(JSON.stringify({embeddings:(Array.isArray(body.input)?body.input:[body.input]).map(()=>[1,0,0])}));
 res.end('{"done":true}');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const host='http://127.0.0.1:'+server.address().port,profile=await mkdtemp(join(tmpdir(),'nebula-latency-options-')),state=migrateWorkspace();
state.settings=normalizeSettings({numCtx:65536,ollamaUrl:host,ollamaAutoStart:false,comfyUrl:'http://127.0.0.1:19',comfyAutoStart:false,pcAssistantEnabled:false,cpuAdvisor:false,setupDone:true,swarmWorkers:0});
await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
let app;
async function open(){
 app=await electron.launch({args:['--disable-gpu',fileURLToPath(new URL('./desktop.mjs',import.meta.url))],env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'outputs'),OLLAMA_HOST:host,GEMMA_PHONE_PORT:'49760',OFFICE_PORT:'19',GEMMA_HARNESS_OFFICE_DIR:join(profile,'no-office'),AGENT_OFFICE_HOME:join(profile,'office')}});
 const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.locator('#prompt').waitFor({timeout:30000});
 await page.locator('#toggle-dashboard').click();await page.getByRole('tab',{name:'Model settings'}).click();await page.locator('#setting-fast-context').waitFor();return page;
}
try{
 let page=await open();
 assert.equal(await page.locator('#setting-fast-context').inputValue(),'0');
 assert.equal(await page.locator('#setting-keep-warm').isChecked(),false);
 await page.locator('#setting-fast-context').selectOption('32768');
 await page.locator('#setting-fast-placement').selectOption('8');
 await page.locator('#setting-keep-warm').check();await page.locator('#setting-compact-chat').check();
 await page.locator('#save-settings').click();await page.locator('#settings-status',{hasText:'Applied'}).waitFor();
 let saved=JSON.parse(await readFile(join(profile,'workspace-v2.json'),'utf8')).settings;
 assert.equal(saved.numCtx,65536);assert.equal(saved.fastContext,32768);assert.equal(saved.fastNumGpu,8);assert.equal(saved.keepModelsWarm,true);assert.equal(saved.compactChatContext,true);assert.equal(saved.preloadOnStart,false);
 await app.close();app=null;page=await open();
 assert.equal(await page.locator('#setting-fast-context').inputValue(),'32768');assert.equal(await page.locator('#setting-keep-warm').isChecked(),true);
 await page.evaluate(()=>document.querySelector('#settings-dialog')?.close());
 // Use the real IPC route; no synthetic response timings are treated as GPU evidence.
 await page.evaluate(()=>window.workspace.useModel(true));await page.evaluate(()=>window.workspace.preloadModel());
 const load=requests.findLast(r=>r.path==='/api/generate'&&r.body.model==='gemma4:e4b-it-q4_K_M'&&r.body.keep_alive!==0);
 assert.equal(load.body.options.num_ctx,32768);assert.equal(load.body.options.num_gpu,8);
 assert.equal(requests.some(r=>r.path==='/api/pull'),false);assert.deepEqual(errors,[]);
 console.log('PASS defaults, UI save/restart persistence, Smart65K/Fast32K preload route; no downloads or renderer errors.');
}finally{await app?.close().catch(()=>{});server.closeAllConnections();await new Promise(r=>server.close(r));await rm(profile,{recursive:true,force:true,maxRetries:3});}

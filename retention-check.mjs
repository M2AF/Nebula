import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { _electron as electron } from 'playwright';
import { RunJournal } from './run-journal.mjs';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { createServer } from 'node:http';

const profile=await mkdtemp(join(tmpdir(),'nebula-retention-'));
let app;
const server=createServer(async(req,res)=>{ for await(const part of req) {} res.end(JSON.stringify(req.url==='/api/tags'?{models:[]} : req.url==='/api/ps'?{models:[]} : {})); });
try {
 const source=join(process.env.APPDATA,'Gemma Harness','agent-journal');
 await cp(source,join(profile,'agent-journal'),{recursive:true}).catch(error=>{if(error.code!=='ENOENT')throw error;});
 const journal=new RunJournal(join(profile,'agent-journal'));
 const copied=await journal.list();
 const protectedIds=copied.filter(row=>row.intent).map(row=>row.runId);
 const old=new Date(Date.now()-31*86400000).toISOString();
 for(let i=0;i<105;i++){
  const row=await journal.save({runId:'retention-fixture-'+i,chatId:'fixture',task:'Retention fixture'});
  row.updatedAt=old;
  await writeFile(join(profile,'agent-journal',row.runId+'.json'),JSON.stringify(row));
 }
 await journal.save({runId:'retention-intent',intent:{tool:'workspace_write',targets:[]}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const host='http://127.0.0.1:'+server.address().port;
 const state=migrateWorkspace();state.settings=normalizeSettings({setupDone:true,ollamaUrl:host,ollamaAutoStart:false,comfyAutoStart:false,pcAssistantEnabled:false,preloadModel:false,cpuAdvisor:false});
 await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
 app=await electron.launch({args:[join(process.cwd(),'desktop.mjs'),'--disable-gpu'],env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'output'),OLLAMA_HOST:host,NEBULA_APPS_ONLY:'1',GEMMA_PHONE_PORT:'49729'}});
 const page=await app.firstWindow(); await page.waitForFunction(()=>Boolean(window.workspace));
 const retained=await journal.listInterrupted();
 assert.ok(retained.length>=100);
 assert.ok(retained.filter(row=>row.runId.startsWith('retention-fixture-')).length<105);
 for(const id of [...protectedIds,'retention-intent'])assert.ok(retained.some(row=>row.runId===id));
 console.log(JSON.stringify({copiedRows:copied.length,protectedIntents:protectedIds.length,remaining:retained.length,policy:'30 days and newest 100, uncertain effects always kept'}));
} finally {await app?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(profile,{recursive:true,force:true,maxRetries:10});}

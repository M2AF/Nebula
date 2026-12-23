// Owned Electron profiles and a harmless probe application. No user games are launched.
import {_electron as electron} from 'playwright';
import {mkdtemp,mkdir,writeFile,readFile,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import {NexusClient} from './nexus-client.mjs';
import {runAgent} from './agent.mjs';
import { checkDir } from './check-output.mjs';
const nexusSource=process.env.NEXUS_SOURCE||''; // a checkout of The Nexus, unless NEXUS_DESKTOP_EXECUTABLE is set
const out=checkDir('desktop-tools');await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'nebula-desktop-ui-')),nexusProfile=await mkdtemp(join(tmpdir(),'nexus-desktop-ui-'));
const marker=join(profile,'probe-opened.txt'),probe=join(profile,'DesktopProbe.exe'),source=join(profile,'Probe.cs');
await writeFile(source,'class Probe {static void Main(){System.IO.File.WriteAllText(@"'+marker.replaceAll('"','""')+'","opened");}}');
const compiled=spawnSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/target:winexe','/out:'+probe,source],{encoding:'utf8',windowsHide:true});assert.equal(compiled.status,0,compiled.stdout+compiled.stderr);
await writeFile(join(nexusProfile,'library.json'),JSON.stringify({games:[{provider:'custom',id:'probe',name:'Desktop Probe',installed:true,launchTarget:{exe:probe}}],favorites:[],history:{},scanRevision:6,lastScan:new Date().toISOString()}));
let desktopChatCalls=0;
const server=createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;res.setHeader('content-type','application/json');
 if(req.url==='/api/chat'){
  const body=JSON.parse(raw),names=body.tools?.map(t=>t.function.name)||[];desktopChatCalls++;
  const game=body.messages.findLast(m=>m.role==='tool'&&m.tool_name==='nexus_search_library');
  const name=game?(names.includes('nexus_launch_game')?'nexus_launch_game':'tool_search'):(names.includes('nexus_search_library')?'nexus_search_library':'tool_search');
  const args=name==='nexus_launch_game'?{id:'custom:probe'}:name==='nexus_search_library'?{query:'Desktop Probe'}:{query:game?'nexus launch game':'nexus search library'};
  res.end(JSON.stringify({message:{tool_calls:[{function:{name,arguments:args}}]},done:true,prompt_eval_count:500,eval_count:10})+'\n');return;
 }
 res.end(JSON.stringify(req.url==='/api/version'?{version:'0.40.21'}:req.url==='/api/tags'?{models:[{name:'gemma4:12b'}]}:req.url==='/api/ps'?{models:[]}:req.url==='/api/embed'?{embeddings:[[1,0,0]]}:{done:true}));});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const host='http://127.0.0.1:'+server.address().port;
const state=migrateWorkspace();state.settings=normalizeSettings({pcAssistantEnabled:false,setupDone:true,ollamaAutoStart:false,ollamaUrl:host,comfyUrl:host});await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
let app,nexus,client;const errors=[];const variant=process.env.NEBULA_DESKTOP_EXECUTABLE?'packaged':'source';
async function startNebula(){app=await electron.launch({...(process.env.NEBULA_DESKTOP_EXECUTABLE?{executablePath:process.env.NEBULA_DESKTOP_EXECUTABLE,args:[]}:{args:[resolve('desktop.mjs')]}),env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'outputs'),OLLAMA_HOST:host}});const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.locator('#open-settings').click();await page.locator('[data-settings-tab="desktop"]').click();await page.locator('#desktop-tools-panel').waitFor({state:'visible'});return page;}
try{
 nexus=await electron.launch({...(process.env.NEXUS_DESKTOP_EXECUTABLE?{executablePath:process.env.NEXUS_DESKTOP_EXECUTABLE,args:[]}:{executablePath:join(nexusSource,'node_modules/electron/dist/electron.exe'),args:[nexusSource]}),env:{...process.env,NEXUS_TEST_DATA:nexusProfile}});
 const np=await nexus.firstWindow();np.on('pageerror',e=>errors.push('Nexus: '+e.message));await np.locator('#settings').click();await np.locator('#assistant-enabled').waitFor();assert.equal(await np.locator('#assistant-enabled').isChecked(),false);await np.locator('#assistant-enabled').check();await np.waitForFunction(()=>document.querySelector('#assistant-enabled').parentElement.parentElement.textContent.includes('Local connector ready'));
 let page=await startNebula();await page.locator('#timer-title').fill('Owned fixture timer');await page.locator('#timer-seconds').fill('3600');await page.locator('#timer-form button').click();await page.waitForFunction(()=>document.querySelector('#desktop-timers').textContent.includes('Owned fixture timer'));
 await page.locator('#calendar-title').fill('Owned fixture calendar');await page.locator('#calendar-start').fill('2027-01-05T15:00');await page.locator('#calendar-zone').fill('America/Halifax');await page.locator('#calendar-form button[type=submit]').click();await page.waitForFunction(()=>document.querySelector('#desktop-events').textContent.includes('Owned fixture calendar'));
 await page.locator('#desktop-audio-read').click();await page.waitForFunction(()=>document.querySelector('#desktop-audio-value').textContent!=='50%'||document.querySelector('#desktop-tools-status').textContent==='');
 const audio=await page.evaluate(()=>window.workspace.desktopCommand('audio_get',{}));const same=await page.evaluate(args=>window.workspace.desktopCommand('audio_set',args),audio);assert.equal(same.muted,audio.muted);assert.ok(Math.abs(same.volume-audio.volume)<0.2);
 await app.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]});},probe);
 await page.locator('#desktop-app-add').click();await page.getByRole('button',{name:'Open',exact:true}).last().waitFor();await page.locator('#desktop-app-query').fill('DesktopProbe');await page.locator('#desktop-app-search').click();await page.locator('#desktop-app-results .desktop-tool-row').filter({hasText:'DesktopProbe'}).getByRole('button',{name:'Open',exact:true}).click();
 for(let i=0;i<30;i++){if(await access(marker).then(()=>true,()=>false))break;await new Promise(r=>setTimeout(r,100));}assert.equal(await readFile(marker,'utf8'),'opened');
 const descriptor=join(nexusProfile,'assistant-connector.json');await app.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]});},descriptor);
 await page.locator('#desktop-nexus-choose').click();await page.waitForFunction(()=>document.querySelector('#desktop-nexus-status').textContent==='Connected to The Nexus');
 // Exercise the same MCP-backed terminal launch wrapper with an actual Nexus fixture launch.
 client=new NexusClient(descriptor);await client.connect();const results=await client.call('search_library',{query:'Desktop Probe'});assert.equal(results.games.length,1);
 let released=0,restored=0,inferred=0;const tools=client.tools({releaseGpu:async()=>{released++;},restoreGpu:async()=>{restored++;}}).map(t=>({...t,hidden:false}));
 const receipt=await runAgent({task:'Launch Desktop Probe',extraTools:tools,record:()=>{},approve:async()=>true,infer:async()=>{assert.equal(++inferred,1);return {tool_calls:[{function:{name:'nexus_launch_game',arguments:{id:'custom:probe'}}}]};}});
 assert.match(receipt,/Opened Desktop Probe/);assert.equal(released,1);assert.equal(restored,0);assert.equal(inferred,1);
 for(const width of [1440,1000]){await page.setViewportSize({width,height:900});await page.locator('#desktop-tools-panel').scrollIntoViewIfNeeded();assert.ok(await page.locator('#desktop-tools-panel').evaluate(el=>el.scrollWidth<=el.clientWidth+1));await page.screenshot({path:join(out,variant+'-'+width+'-bottom.png')});await page.locator('.settings-content').evaluate(el=>el.scrollTop=0);await page.screenshot({path:join(out,variant+'-'+width+'.png')});}
 await app.close();app=null;page=await startNebula();assert.ok((await page.locator('#desktop-events').textContent()).includes('Owned fixture calendar'));assert.ok((await page.locator('#desktop-timers').textContent()).includes('Owned fixture timer'));
 await page.locator('#desktop-app-query').fill('DesktopProbe');await page.locator('#desktop-app-search').click();await page.waitForFunction(()=>document.querySelector('#desktop-app-results').textContent.includes('DesktopProbe'));
 await page.locator('#desktop-nexus-connect').click();await page.waitForFunction(()=>document.querySelector('#desktop-nexus-status').textContent==='Connected to The Nexus');
 await page.evaluate(()=>document.querySelector('#settings-dialog').close());await page.locator('#prompt').fill('Launch Desktop Probe in The Nexus.');await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByRole('button',{name:'Allow once',exact:true}).click({timeout:45000});
 await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('Opened Desktop Probe in The Nexus.')&&document.querySelector('#stop').hidden,{timeout:45000});const finalState=await page.evaluate(()=>window.workspace.load());assert.equal(finalState.runtime.gpu.state,'unloaded');assert.equal(desktopChatCalls,4);assert.ok(finalState.events.some(e=>e.name==='nexus_launch_game'&&e.result.ok));
 assert.deepEqual(errors,[]);await writeFile(join(out,variant+'-ui.json'),JSON.stringify({ok:true,profile,nexusProfile,calendarPersistence:true,timerPersistence:true,chosenAppPersistence:true,nativeAudio:audio,audioWrite:'same current value',appLaunch:true,mcpConnection:true,desktopChatCalls,gpuStatus:finalState.runtime.gpu,terminalGameLaunch:{released,restored,inferred,receipt},widths:[1440,1000],errors},null,2));console.log(variant+' desktop UI / native audio / Nexus MCP checks passed');
}finally{await client?.close();await app?.close();await nexus?.close();await new Promise(resolve=>server.close(resolve));}

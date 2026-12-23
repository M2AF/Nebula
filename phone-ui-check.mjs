// Real paired WebSocket -> desktop handlers, disposable profile and scripted model replies.
import {_electron as electron, chromium} from 'playwright';
import {expect} from 'playwright/test';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile,readFile,cp,access,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import { checkDir, checkChromium } from './check-output.mjs';
const out=checkDir('phone-ui');await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'nebula-phone-ui-')),folder=join(profile,'workspace');await mkdir(folder);
let inference=0,app,browser,page;
const fake=createServer(async(req,res)=>{
 let raw='';for await(const chunk of req)raw+=chunk;
 res.setHeader('content-type','application/json');
 if(req.url==='/api/chat'){
   inference++;
   const {messages}=JSON.parse(raw);
   const task=messages.findLast(m=>m.role==='user' && /phone-(missing|verified)\.txt/.test(m.content))?.content || '';
   const write=task.includes('phone-verified.txt') && messages.at(-1)?.role!=='tool';
   const message=write ? {role:'assistant',content:'',tool_calls:[{function:{
     name:'workspace_write',arguments:{path:'phone-verified.txt',content:'READY'}
   }}]} : {role:'assistant',content:task.includes('phone-missing.txt')?'I created phone-missing.txt.':'I created phone-verified.txt.'};
   res.end(JSON.stringify({done:true,message,prompt_eval_count:130,eval_count:8})+'\n');
   return;
 }
 res.end(JSON.stringify(req.url==='/api/version'?{version:'0.40.21'}:req.url==='/api/tags'?{models:[{name:'gemma4:12b'},{name:'qwen4:35b-a3b'}]}:req.url==='/api/ps'?{models:[]}:req.url==='/api/embed'?{embeddings:[JSON.parse(raw).input].flat().map(()=>[1,0,0])}:{done:true}));
});
await new Promise(r=>fake.listen(0,'127.0.0.1',r));
const host='http://127.0.0.1:'+fake.address().port;
// Four free ports in a row (phone page, Office, editors, apps). Windows reserves some ranges, so try a few blocks.
let port;
for(let attempt=0;attempt<20&&!port;attempt++){const candidate=48000+Math.floor(Math.random()*400)*4,probes=[0,1,2,3].map(()=>createServer());
  const results=await Promise.allSettled(probes.map((s,i)=>new Promise((r,j)=>s.once('error',j).listen(candidate+i,'127.0.0.1',r))));
  await Promise.all(probes.map(s=>new Promise(r=>s.listening?s.close(r):r())));if(results.every(r=>r.status==='fulfilled'))port=candidate;}
if(!port)throw Error('No four free local ports found for the phone check.');
const state=migrateWorkspace();state.chats[0].folder=folder;state.chats[0].title='Phone interface checks';
state.chats[0].messages=[{role:'assistant',content:'Phone bridge test conversation. Long content stays readable.'}];
state.phone={enabled:true,keepAwake:false};
// setupDone=false prevents starting a real CPU model; deterministic timers require no inference.
state.settings=normalizeSettings({setupDone:false,ollamaAutoStart:false,comfyAutoStart:false,ollamaUrl:host,comfyUrl:host,pcAssistantEnabled:true,swarmWorkers:0});
await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
// Blender Studio is an installed, signed add-on (not in source). Copy this PC's install into the throwaway profile when present.
const installedAddons=join(process.env.APPDATA||'','Gemma Harness','addons');
const blender=await access(join(installedAddons,'nebula-blender','app','.nebula-package')).then(()=>true,()=>false)&&process.env.NEBULA_PHONE_SKIP_BLENDER!=='1';
if(blender){await mkdir(join(profile,'addons'),{recursive:true});await cp(join(installedAddons,'nebula-blender'),join(profile,'addons','nebula-blender'),{recursive:true});await cp(join(installedAddons,'trusted-app-publishers.json'),join(profile,'addons','trusted-app-publishers.json'));}
// The packaged app ships Markdown and Photoshoot as installed add-ons (source runs them from the tree).
if(process.env.NEBULA_PC_EXECUTABLE)for(const id of ['margin-markdown','margin-photoshoot']){
  if(!await access(join(installedAddons,id)).then(()=>true,()=>false))throw Error(id+' is not installed on this PC; the packaged phone check needs it.');
  await mkdir(join(profile,'addons'),{recursive:true});await cp(join(installedAddons,id),join(profile,'addons',id),{recursive:true});
}
const variant=process.env.NEBULA_PC_EXECUTABLE?'packaged':'source',errors=[];
try{
 app=await electron.launch({...(process.env.NEBULA_PC_EXECUTABLE?{executablePath:process.env.NEBULA_PC_EXECUTABLE,args:[]}:{args:[resolve('desktop.mjs')]}),env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'generated'),GEMMA_PHONE_HOST:'127.0.0.1',GEMMA_PHONE_PORT:String(port)}});
 const desktop=await app.firstWindow();await desktop.waitForFunction(()=>!!window.workspace);
 await desktop.waitForFunction(async()=> (await window.workspace.phoneStatus()).running);
 const pairing=await desktop.evaluate(()=>window.workspace.phonePair());
 const code=new URL(pairing.link).searchParams.get('c');
 browser=await chromium.launch({headless:true,executablePath:checkChromium()});
 const context=await browser.newContext({viewport:{width:384,height:800},isMobile:true,hasTouch:true,deviceScaleFactor:1});
 // Exercise the HTTP phone fallback, even though Chromium trusts loopback during this check.
 await context.addInitScript(()=>Object.defineProperty(Crypto.prototype,'randomUUID',{value:undefined,configurable:true}));
 page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.goto(pairing.address+'/app#pair='+code);await expect(page.locator('#chat-title')).toHaveText('Phone interface checks');
 await expect(page.locator('#link-state')).toContainText('Connected');
 for(const [choice,cpu,fast] of [['qwen',true,false],['fast',false,true],['smart',false,false]]){
   await page.locator('#model').selectOption(choice);await expect(page.locator('#model')).toBeEnabled();
   const current=await desktop.evaluate(()=>window.workspace.load());assert.equal(current.settings.useCpuModel,cpu);assert.equal(current.settings.useFast,fast);
 }
 await page.locator('#menu').click();await page.screenshot({path:join(out,variant+'-menu.png')});
 await page.locator('#open-terminal').click();
 await expect(page.locator('#terminal-tabs [role=tab]').first()).toBeVisible();
 const initialTabCount=await page.locator('#terminal-tabs [role=tab]').count();
 const selected=()=>page.locator('#terminal-tabs [aria-selected=true]');
 const run=async(command,wait=true)=>{await page.locator('#terminal-input').fill(command);await page.locator('#run-terminal').click();if(wait)await expect(page.locator('#terminal-input')).toBeEnabled({timeout:15000});};
 const add=async(mode)=>{await page.locator('#terminal-add').click();await page.getByRole('menuitem',{name:mode,exact:true}).click();return selected().getAttribute('data-session');};
 const ps=await selected().getAttribute('data-session');assert.match(ps,/^terminal-/);
 await run("Write-Output 'PHONE_PS_OK'");assert.match(await page.locator('#terminal-output').textContent(),/\nPHONE_PS_OK\r?\n/);
 await page.locator('#terminal-input').fill('UNSENT_PHONE_DRAFT');
 const cmd=await add('CMD');await run('echo PHONE_CMD_OK');assert.match(await page.locator('#terminal-output').textContent(),/\nPHONE_CMD_OK\r?\n/);
 if(process.env.NEBULA_TERMINAL_SKIP_WSL!=='1'){const wsl=await add('WSL (Linux)');await expect(page.locator('#terminal-prompt')).toHaveText('$');await run('echo PHONE_WSL_OK $(uname -s)');assert.match(await page.locator('#terminal-output').textContent(),/\nPHONE_WSL_OK Linux\r?\n/);await page.getByRole('button',{name:'Close WSL 2 tab',exact:true}).click();await expect(page.locator('#terminal-tab-'+wsl)).toHaveCount(0);}
 await page.locator('#terminal-tab-'+ps).click();await expect(page.locator('#terminal-input')).toHaveValue('UNSENT_PHONE_DRAFT');await expect(page.locator('#terminal-output')).not.toContainText('PHONE_CMD_OK');
 const ps2=await add('PowerShell');await run("Start-Sleep -Seconds 30; Write-Output 'UNEXPECTED_COMPLETION'",false);
 await page.locator('#terminal-tab-'+cmd).click();await run('echo CONCURRENT_PHONE_OK');
 await page.locator('#terminal-tab-'+ps2).click();await page.locator('#stop-terminal').click();await expect(page.locator('#terminal-input')).toBeEnabled({timeout:10000});
 assert.doesNotMatch(await page.locator('#terminal-output').textContent(),/\nUNEXPECTED_COMPLETION\r?\n/);
 await page.getByRole('button',{name:'Close PowerShell 2 tab',exact:true}).click();await expect(page.locator('#terminal-tab-'+ps2)).toHaveCount(0);
 await page.screenshot({path:join(out,variant+'-terminal.png')});
 await page.locator('#terminal-close').click();
 await page.locator('#menu').click();await page.locator('#new-chat').click();await expect(page.locator('#chat-title')).toHaveText('New chat');
 await page.locator('#menu').click();await page.locator('#open-terminal').click();await expect(page.locator('#terminal-tabs [role=tab]')).toHaveCount(initialTabCount);await page.locator('#terminal-close').click();
 await page.locator('#menu').click();await page.locator('#chat-list button').filter({hasText:'Phone interface checks'}).click();await expect(page.locator('#chat-title')).toHaveText('Phone interface checks');
 await page.locator('#menu').click();await page.locator('#open-terminal').click();await page.locator('#terminal-tab-'+ps).click();await expect(page.locator('#terminal-input')).toHaveValue('UNSENT_PHONE_DRAFT');await page.locator('#terminal-close').click();
 const rpc=async(name,args=[])=>page.evaluate(({name,args})=>new Promise((resolve,reject)=>{
   const device=JSON.parse(localStorage.getItem('gemma-device')),socket=new WebSocket(location.origin.replace('http','ws')+'/ws');
   const timer=setTimeout(()=>{socket.close();reject(Error('RPC timeout'));},20000);
   socket.onmessage=event=>{const m=JSON.parse(event.data);if(m.t==='hello')socket.send(JSON.stringify({t:'auth',id:device.id,mac:window.gemmaSign(device.secret,m.nonce)}));if(m.t==='ready')socket.send(JSON.stringify({t:'call',id:1,name,args}));if(m.t==='result'){clearTimeout(timer);socket.close();resolve(m);}};
 }),{name,args});
 for(const name of ['save-settings','assistant-pick-files','assistant-drop-files','margin-pick','photoshoot-pick','photoshoot-export','margin-save-as','sdk-call','apps-status']){const result=await rpc(name);assert.equal(result.ok,false,name);assert.match(result.error,/only available on the PC/,name);}
 for(const method of ['native.connect','native.openScene','native.saveCopy','native.installPortable']){const result=await rpc('phone-app-call',[{appId:'nebula-blender',id:'00000000-0000-4000-8000-000000000000',method}]);assert.equal(result.ok,false,method);assert.match(result.error,/on the PC/,method);}
 assert.match((await rpc('phone-app-call',[{appId:'some-developer-app',method:'context'}])).error,/only available on the PC/);
 // Add-ons: tiles follow what is installed beside Chat files; Wallet never appears.
 await page.locator('#menu').click();
 await expect(page.locator('#open-chat-files')).toBeVisible();
 await expect(page.locator('#open-markdown')).toBeVisible();await expect(page.locator('#open-photoshoot')).toBeVisible();
 await expect(page.locator('#drawer .tool-grid')).not.toContainText('Wallet');
 if(blender)await expect(page.locator('#open-app-nebula-blender')).toBeVisible();
 await page.screenshot({path:join(out,variant+'-menu-addons.png')});
 await page.locator('#open-chat-files').click();await expect(page.locator('#chat-files')).toBeVisible();await expect(page.locator('#chat-file-list > *').first()).toBeVisible();
 assert.equal(await page.evaluate(()=>window.gemmaBack()),true);await expect(page.locator('#chat-files')).toBeHidden();await page.locator('#menu').click();
 // Markdown: open a phone file, edit, Save as -> copy on the PC -> Save to phone.
 await page.locator('#open-markdown').click();await expect(page.locator('#addon')).toBeVisible();
 const margin=page.frameLocator('#addon iframe[title="Margin"]');await expect(margin.locator('#open')).toBeVisible({timeout:15000});
 const pickMd=page.waitForEvent('filechooser');await margin.locator('#open').click();
 await (await pickMd).setFiles({name:'phone-notes.md',mimeType:'text/markdown',buffer:Buffer.from('# Phone notes\n\nWritten on the phone.\n')});
 await expect(margin.locator('body')).toContainText('Written on the phone.',{timeout:15000});
 await margin.locator('#save-as').click();
 await expect(page.locator('#addon .addon-note')).toContainText('Saved on the PC as',{timeout:15000});
 const mdDownload=page.waitForEvent('download');await page.locator('#addon .addon-note').getByRole('button',{name:'Save to phone'}).click();
 assert.match(await readFile(await (await mdDownload).path(),'utf8'),/Written on the phone\./);
 await page.screenshot({path:join(out,variant+'-markdown.png')});
 await margin.locator('[title="Close Margin"]').click();await expect(page.locator('#addon')).toBeHidden();
 // Photoshoot: open a phone photo (read on the phone), export PNG -> copy on the PC -> Save to phone.
 await page.locator('#menu').click();await page.locator('#open-photoshoot').click();
 const photo=page.frameLocator('#addon iframe[title="Photoshoot"]');await expect(photo.locator('#open')).toBeVisible({timeout:15000});
 const png=await readFile(resolve('Logos/margin-md.png'));
 const pickPhoto=page.waitForEvent('filechooser');await photo.locator('#open').click();await (await pickPhoto).setFiles({name:'phone-photo.png',mimeType:'image/png',buffer:png});
 await expect(photo.locator('#export')).toBeEnabled({timeout:15000});await photo.locator('#export').click();await photo.locator('#export-go').click();
 await expect(page.locator('#addon .addon-note')).toContainText('Saved on the PC as',{timeout:30000});
 const photoDownload=page.waitForEvent('download');await page.locator('#addon .addon-note').getByRole('button',{name:'Save to phone'}).click();
 const exported=await readFile(await (await photoDownload).path());assert.deepEqual([...exported.subarray(0,8)],[137,80,78,71,13,10,26,10],'a PNG comes back');
 await page.screenshot({path:join(out,variant+'-photoshoot.png')});
 await photo.locator('[aria-label="Close Photoshoot"]').click();await expect(page.locator('#addon')).toBeHidden();
 if(blender){
   await page.locator('#menu').click();await page.locator('#open-app-nebula-blender').click();
   await expect(page.locator('#addon .addon-title')).toHaveText(/Blender/);
   const studio=page.frameLocator('#addon iframe[title="Blender Studio"]');await expect(studio.getByRole('heading',{name:'Blender Studio'})).toBeVisible({timeout:15000});
   await expect(studio.getByRole('status').first()).toContainText(/[A-Za-z]/,{timeout:15000}); // a native status call made the round trip
   await studio.getByRole('button',{name:'Choose Blender'}).click();await expect(studio.locator('body')).toContainText('on the PC',{timeout:10000});
   await page.waitForTimeout(1500);await page.screenshot({path:join(out,variant+'-blender.png')});
   assert.equal(await page.evaluate(()=>window.gemmaBack()),true,'Android back closes the add-on');await expect(page.locator('#addon')).toBeHidden();
 }
 const remoteState=await rpc('assistant-state');assert.equal(remoteState.ok,true);assert.equal(remoteState.value.files,undefined,'Phone does not receive PC attachment inventory');
 await page.locator('#open-assistant').click();
 await expect(page.locator('#assistant')).toBeVisible();await expect(page.locator('#assistant-model')).toContainText('CPU');
 await page.locator('#assistant-prompt').fill('Set a timer for 1 hour');await page.locator('#assistant-send').click();
 await expect(page.locator('#assistant-approvals .approval')).toHaveCount(1);
 assert.equal(await page.locator('#messages .approval').count(),0,'Assistant approvals stay in the Assistant');
 await page.locator('#assistant-approvals').getByRole('button',{name:'Allow once',exact:true}).click();
 await expect(page.locator('#assistant-messages')).toContainText('Timer started:',{timeout:10000});
 await page.getByRole('button',{name:'Reminders',exact:true}).click();await expect(page.getByRole('button',{name:'Delete timer',exact:true})).toHaveCount(1);
 await page.screenshot({path:join(out,variant+'-reminders.png')});
 await page.getByRole('button',{name:'Delete timer',exact:true}).click();await expect(page.getByRole('button',{name:'Delete timer',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Chat',exact:true}).click();
 await page.locator('#assistant-prompt').fill('Set a timer for 2 hours');await page.locator('#assistant-send').click();await expect(page.locator('#assistant-approvals .approval')).toHaveCount(1);
 await page.locator('#assistant-stop').click();await expect(page.locator('#assistant-messages')).toContainText('stopped');await expect(page.locator('#assistant-approvals .approval')).toHaveCount(0);
 await page.screenshot({path:join(out,variant+'-assistant.png')});
 await page.locator('#assistant-close').click();
 // Reconnect retains pairing and selected Qwen; page reload only resets terminal UI session data.
 await page.locator('#model').selectOption('qwen');await expect(page.locator('#model')).toBeEnabled();await page.reload();await expect(page.locator('#model')).toHaveValue('qwen');await expect(page.locator('#gate')).toBeHidden();
 for(const width of [320,384,576,800]){
   await page.setViewportSize({width,height:800});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No horizontal page overflow at '+width);
   await page.locator('#menu').click();assert.ok(await page.locator('#drawer .drawer-panel').evaluate(e=>e.scrollWidth<=e.clientWidth),'No drawer overflow at '+width);await page.locator('#drawer-close').click();
 }
 await page.setViewportSize({width:384,height:800});await page.screenshot({path:join(out,variant+'-chat.png')});
 assert.equal(inference,0,'the earlier phone controls should not ask a model');
 await page.locator('#model').selectOption('smart');
 await expect(page.locator('#model')).toBeEnabled();
 const fabricated=await rpc('ask',['Create phone-missing.txt containing READY',false,false,[],{}]);
 assert.equal(fabricated.value?.telemetry?.outcome,'blocked',fabricated.value?.answer || fabricated.error);
 assert.match(fabricated.value?.answer,/could not verify/i);
 await assert.rejects(access(join(folder,'phone-missing.txt')),{code:'ENOENT'});
 const submitted=rpc('ask',['Create phone-verified.txt containing READY',false,false,[],{}]);
 let approval;
 await expect.poll(async()=>{
   approval=(await rpc('load')).value?.pendingApprovals?.find(entry=>entry.name==='workspace_write');
   return Boolean(approval);
 },{timeout:12000}).toBe(true);
 assert.equal((await rpc('approval-response',[approval.id,'once'])).ok,true);
 const verified=await submitted;
 assert.equal(verified.value?.telemetry?.outcome,'verified');
 assert.equal(await readFile(join(folder,'phone-verified.txt'),'utf8'),'READY');
 assert.deepEqual(errors,[]);
 console.log('  ok  paired phone rejects a fabricated completion and verifies an approved write');
 await writeFile(join(out,variant+'.json'),JSON.stringify({ok:true,profile,errors,inference,blender,checks:['paired bridge','add-on tiles','Markdown phone open/save/download','Photoshoot phone open/export/download',...(blender?['Blender Studio frame']:[]),'smart-fast-qwen','independent PS/CMD tabs','concurrent commands','drafts','stop/close','Assistant timer approval','reminder deletion','Assistant stop','reload pairing/model','320-800 layout']},null,2));
 console.log(variant+' phone interface passed');
}catch(error){if(page){await page.screenshot({path:join(out,variant+'-failure.png')});console.log('Page errors',errors);console.log(await page.locator('#assistant-status').textContent());}throw error;}
finally{
 await browser?.close();await app?.close();
 fake.closeAllConnections();await new Promise(r=>fake.close(r));
 await rm(profile,{recursive:true,force:true,maxRetries:5});
}

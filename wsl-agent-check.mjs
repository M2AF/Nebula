// End-to-end check of Settings > Model > Linux (WSL) for the agent: Off hides wsl_run, Ask shows an approval card,
// Full access runs without one (after confirming), and the agent's Linux output is mirrored into a WSL terminal tab.
// Needs a working WSL distro with a default user. Source: node wsl-agent-check.mjs; packaged: set NEBULA_PC_EXECUTABLE.
import {_electron as electron} from 'playwright';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const out=checkDir('wsl-agent');await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'nebula-wsl-agent-')),folder=join(profile,'workspace');await mkdir(folder,{recursive:true});
let command='',offered=[],inference=0;
const server=createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;res.setHeader('content-type','application/json');
  if(req.url==='/api/chat'){inference++;const body=JSON.parse(raw),names=(body.tools||[]).map(t=>t.function.name);offered.push(names);
    const done=body.messages.some(m=>m.role==='assistant'&&m.tool_calls?.some(c=>c.function.name==='wsl_run'));
    const message=done?{content:'Linux handled.'}:names.includes('wsl_run')?{tool_calls:[{function:{name:'wsl_run',arguments:{command}}}]}:{content:'NO_LINUX_TOOL'};
    res.end(JSON.stringify({message,done:true,eval_count:3,prompt_eval_count:300})+'\n');return;}
  res.end(JSON.stringify(req.url==='/api/version'?{version:'0.40.21'}:req.url==='/api/tags'?{models:[{name:'gemma4:12b'},{name:'gemma4:e4b-it-q4_K_M'},{name:'embeddinggemma'}]}:req.url==='/api/ps'?{models:[]}:req.url==='/api/embed'?{embeddings:[[1,0,0]]}:{done:true}));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const host='http://127.0.0.1:'+server.address().port,state=migrateWorkspace();
state.chats[0].folder=folder;state.chats[0].title='WSL agent checks';
state.settings=normalizeSettings({setupDone:true,pcAssistantEnabled:false,ollamaAutoStart:false,ollamaUrl:host,comfyUrl:host,swarmWorkers:0,numCtx:32768});
await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
const variant=process.env.NEBULA_PC_EXECUTABLE?'packaged':'source',errors=[];let app;
try{
  app=await electron.launch({...(process.env.NEBULA_PC_EXECUTABLE?{executablePath:process.env.NEBULA_PC_EXECUTABLE,args:[]}:{args:[resolve('desktop.mjs')]}),env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'generated'),OLLAMA_HOST:host}});
  const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.waitForFunction(()=>!!window.workspace);
  const select=page.locator('#setting-agent-wsl'),status=page.locator('#setting-agent-wsl-status');
  const openSettings=async()=>{if(await select.isVisible())return;await page.locator('#open-settings').click();await page.locator('[data-settings-tab="permissions"]').click();await select.scrollIntoViewIfNeeded();};
  const closeSettings=async()=>{await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.getElementById('setting-agent-wsl').checkVisibility());};
  const ask=async(text,next)=>{command=next;offered=[];await page.locator('#prompt').fill(text);await page.locator('#ask').click();};
  const finished=()=>page.waitForFunction(()=>document.querySelector('#stop').hidden,null,{timeout:60000});
  const wslLog=async()=>{if(!await page.locator('#terminal-output').isVisible())await page.locator('#toggle-terminal').click();await page.locator('#terminal-tab-wsl').click();return page.locator('#terminal-output').textContent();};

  // Off (default): wsl_run is never offered.
  await openSettings();assert.equal(await select.inputValue(),'off');await closeSettings();
  await ask('Check Linux please','echo MUST_NOT_RUN');await finished();
  assert.ok(offered.length&&offered.every(names=>!names.includes('wsl_run')));assert.match(await page.locator('#messages').innerText(),/NO_LINUX_TOOL/);

  // Ask: approval card, then real output mirrored into a WSL tab.
  await openSettings();await select.selectOption('ask');await page.waitForFunction(()=>/ask before each command/.test(document.getElementById('settings-status').textContent));await page.screenshot({path:join(out,variant+'-settings.png')});await closeSettings();
  await ask('Run uname in Linux','echo "ASK_OK $(uname -s)"');
  const card=page.locator('#pending-approvals .approval');await card.waitFor({state:'visible',timeout:30000});
  assert.match(await card.innerText(),/Run Linux \(WSL\) command/);assert.match(await card.innerText(),/ASK_OK/);await page.screenshot({path:join(out,variant+'-approval.png')});
  await card.getByRole('button',{name:'Allow once',exact:true}).click();await finished();
  let log=await wslLog();assert.match(log,/(?:^|\n)ASK_OK Linux\r?\n/);assert.match(log,/\$ \(Gemma\) echo "ASK_OK/);

  // Ask: a path outside the workspace always asks; denying it runs nothing.
  await ask('Read my bash profile','cat ~/.profile && echo DENIED_RAN');await card.waitFor({state:'visible',timeout:30000});
  assert.match(await card.innerText(),/outside the workspace/);assert.equal(await card.getByRole('button',{name:/Always allow/}).count(),0);
  await card.getByRole('button',{name:'Deny',exact:true}).click();await finished();assert.doesNotMatch(await wslLog(),/(?:^|\n)DENIED_RAN\r?\n/);

  // Full access: cancelling the confirmation keeps Ask; accepting enables it, and commands run without a card.
  await openSettings();page.once('dialog',d=>d.dismiss());await select.selectOption('full');await page.waitForFunction(()=>document.getElementById('setting-agent-wsl').value==='ask');
  page.once('dialog',d=>{assert.match(d.message(),/full Linux access/);void d.accept();});await select.selectOption('full');await page.waitForFunction(()=>/full Linux access enabled/.test(document.getElementById('settings-status').textContent));await closeSettings();
  await ask('Read my profile and confirm','cat ~/.profile > /dev/null && echo "FULL_OK $(whoami)"');await finished();
  assert.equal(await card.count(),0);log=await wslLog();assert.match(log,/(?:^|\n)FULL_OK \S+\r?\n/);await page.screenshot({path:join(out,variant+'-full.png')});

  // The choice persists, and Off removes the tool again.
  await openSettings();await select.selectOption('off');await page.waitForFunction(()=>/turned off/.test(document.getElementById('settings-status').textContent));await closeSettings();
  const saved=JSON.parse(await readFile(join(profile,'workspace-v2.json'),'utf8'));assert.equal(saved.settings.agentWsl,'off');
  await ask('Check Linux again','echo MUST_NOT_RUN');await finished();assert.ok(offered.every(names=>!names.includes('wsl_run')));
  const history=(await page.evaluate(()=>window.workspace.load())).commandHistory.map(c=>[c.name,c.decision]);
  assert.deepEqual(history,[['wsl_run','once'],['wsl_run','deny']]);
  assert.doesNotMatch(await wslLog(),/MUST_NOT_RUN/);assert.deepEqual(errors,[]);
  await writeFile(join(out,variant+'.json'),JSON.stringify({ok:true,profile,inference,history,errors},null,2));console.log(variant+' agent WSL access passed');
}catch(error){if(app){const page=await app.firstWindow();await page.screenshot({path:join(out,variant+'-failure.png')}).catch(()=>{});}throw error;}
finally{await app?.close();await new Promise(r=>server.close(r));}

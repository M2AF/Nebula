// Owned Electron fixture: no live model service, shell commands, downloads or user profile writes.
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp,mkdir,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';
const output=checkDir('calculator');await mkdir(output,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'nebula-calculator-'));
const requests=[],urls=[];
const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;urls.push(req.url);
  const body=raw?JSON.parse(raw):{};res.setHeader('content-type','application/json');
  if(req.url==='/api/chat'){
    requests.push(body);
    assert.deepEqual(body.tools.map(tool=>tool.function.name),['calculate']);
    const last=body.messages.at(-1);
    const message=last.role==='tool'?{content:JSON.parse(last.content).result}:
      {tool_calls:[{function:{name:'calculate',arguments:{expression:'17*23+19'}}}]};
    return res.end(JSON.stringify({message,done:true,done_reason:'stop',prompt_eval_count:300,eval_count:10})+'\n');
  }
  res.end(JSON.stringify(req.url==='/api/version'?{version:'0.40.21'}:req.url==='/api/tags'?{models:['gemma4:12b','qwen4-quality:ud-q4_k_xl','embeddinggemma'].map(name=>({name}))}:req.url==='/api/ps'?{models:[]}:req.url==='/api/embed'?{embeddings:[[1,0,0]]}:{done:true}));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const host='http://127.0.0.1:'+server.address().port;
const state=migrateWorkspace();state.settings=normalizeSettings({pcAssistantEnabled:false,ollamaUrl:host,comfyUrl:host,setupDone:true,ollamaAutoStart:false,numCtx:8192});
await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
let app;const errors=[];const runs=[];
try{
  app=await electron.launch({...(process.env.NEBULA_CALCULATOR_EXECUTABLE?{executablePath:process.env.NEBULA_CALCULATOR_EXECUTABLE,args:[]}:{args:[resolve('desktop.mjs')]}),
    env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'outputs'),OLLAMA_HOST:host}});
  const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
  await page.locator('#prompt').waitFor({state:'visible'});
  for(const model of ['gemma4:12b','qwen4-quality:ud-q4_k_xl']){
    await page.evaluate(model=>window.workspace.saveSettings({model,useCpuModel:false,useFast:false}),model);
    await page.reload();await page.locator('#prompt').fill('Calculate 17 * 23 + 19.');
    await page.getByRole('button',{name:'Send',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('410')&&document.querySelector('#stop').hidden);
    const saved=await page.evaluate(()=>window.workspace.load());
    assert.equal(saved.messages.at(-1).content,'410');assert.equal(saved.messages.at(-1).model,model);
    assert.equal(saved.folder,'');assert.ok(saved.tools.some(tool=>tool.name==='calculate'));
    assert.deepEqual(saved.events.filter(e=>e.type==='tool'&&e.name!=='chat_ready'&&!e.name.startsWith('context_')).map(e=>e.name),['calculate']);
    assert.equal(await page.locator('.approval').count(),0);
    assert.equal(await page.locator('#prompt').getAttribute('placeholder'),model.startsWith('qwen')?'Message Qwen…':'Message Gemma…');
    assert.ok((await page.locator('#messages').textContent()).includes('410'));
    await page.screenshot({path:join(output,model.startsWith('qwen')?'qwen.png':'gemma.png')});
    runs.push({model,answer:'410',tools:['calculate'],workspace:saved.folder,approvals:0});
    await page.evaluate(()=>window.workspace.newChat());await page.reload();
  }
  assert.equal(requests.length,4);
  // Auto model selection: arithmetic alone is answered by the calculator, with no model request or load at all.
  const before=urls.length;
  await page.evaluate(()=>localStorage.setItem('nebula.adaptive','true'));await page.reload();
  await page.locator('#prompt').waitFor({state:'visible'});
  assert.equal(await page.locator('#agent-adaptive').isChecked(),true);
  await page.locator('#prompt').fill('Calculate 17 * 23 + 19.');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('= 410')&&document.querySelector('#stop').hidden);
  const auto=await page.evaluate(()=>window.workspace.load());
  assert.equal(auto.messages.at(-1).content,'17 * 23 + 19 = 410');
  assert.deepEqual(auto.events.filter(e=>e.type==='tool'&&e.name!=='chat_ready'&&!e.name.startsWith('context_')).map(e=>[e.name,e.result?.ok]),[['calculate',true]]);
  const during=urls.slice(before);
  assert.deepEqual(during.filter(url=>url==='/api/chat'||url==='/api/generate'),[],'no model request or preload: '+during.join(' '));
  assert.equal(requests.length,4);
  await page.screenshot({path:join(output,'auto-calculator.png')});
  runs.push({model:'calculator',answer:auto.messages.at(-1).content,tools:['calculate'],modelRequests:0});
  assert.deepEqual(errors,[]);
  await writeFile(join(output,process.env.NEBULA_CALCULATOR_EXECUTABLE?'packaged-ui.json':'source-ui.json'),JSON.stringify({ok:true,profile,runs,errors},null,2));
  console.log('Gemma/Qwen calculator, no shell/approval/workspace, tool registration, and model placeholder passed.');
}finally{await app?.close();server.closeAllConnections();server.close();}

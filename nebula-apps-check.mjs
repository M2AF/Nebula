import {_electron as electron} from 'playwright';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile,readFile,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import {appIds,appPaths} from './nebula-apps.mjs';
import { checkDir } from './check-output.mjs';
const out=checkDir('addons'),variant=process.env.NEBULA_PC_EXECUTABLE?'packaged':'source';await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'nebula-apps-check-'));let inference=0;
const server=createServer(async(req,res)=>{for await(const chunk of req){}if(req.url==='/api/chat')inference++;res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url==='/api/version'?{version:'0.40.21'}:req.url==='/api/tags'?{models:[{name:'gemma4:12b'}]}:req.url==='/api/ps'?{models:[]}:{done:true}));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const host='http://127.0.0.1:'+server.address().port,state=migrateWorkspace();state.settings=normalizeSettings({pcAssistantEnabled:false,setupDone:true,ollamaAutoStart:false,ollamaUrl:host,comfyUrl:host,swarmWorkers:0});
state.chats[0].messages=[{role:'assistant',content:'Add-on check ready',at:Date.now()}];
await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
let app;const errors=[];
async function launch(){app=await electron.launch({...(process.env.NEBULA_PC_EXECUTABLE?{executablePath:process.env.NEBULA_PC_EXECUTABLE,args:[]}:{args:[resolve('desktop.mjs')]}),env:{...process.env,NEBULA_APPS_ONLY:'1',GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'output'),OLLAMA_HOST:host}});const page=await app.firstWindow();page.on('pageerror',error=>errors.push(error.message));await page.getByText('Add-on check ready',{exact:true}).waitFor({timeout:60000});await app.evaluate(({dialog})=>{dialog.showMessageBoxSync=()=>1;});return page;}
async function choose(file){await app.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]});},file);}
async function settings(page){await page.locator('#open-settings').click();await page.locator('[data-settings-tab="addons"]').click();await page.locator('[data-nebula-app="margin-pdf"]').waitFor();}
try{
  let page=await launch();
  for(const id of ['margin','pdf','office'])assert.equal(await page.locator('#toggle-'+id).evaluate(el=>!el.hidden),false);
  await assert.rejects(page.evaluate(()=>window.workspace.pdfNew()),/Settings.*Add-ons/);
  await settings(page);assert.equal(await page.locator('[data-nebula-app]').count(),3);
  for(const width of [930,1440]){await page.setViewportSize({width,height:900});await page.screenshot({path:join(out,variant+'-addons-'+width+'.png')});assert.equal(await page.locator('#settings-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+2),true);}
  const bad=join(profile,'bad.nbaddon');await writeFile(bad,'bad');await choose(bad);await page.getByRole('button',{name:'Install app file…',exact:true}).click();await page.getByRole('status').filter({hasText:'Invalid Nebula add-on file'}).waitFor();
  for(const id of appIds){await choose(join(out,id+'-1.0.0.nbaddon'));await page.getByRole('button',{name:'Install app file…',exact:true}).click();await page.locator(`[data-nebula-app="${id}"] .chip`).filter({hasText:'Install ready'}).waitFor({timeout:60000});}
  assert.equal(await page.locator('#toggle-pdf').evaluate(el=>!el.hidden),false,'Runtime stays unchanged until restart');
  await app.close();app=null;page=await launch();
  for(const id of ['margin','pdf','office'])assert.equal(await page.locator('#toggle-'+id).evaluate(el=>!el.hidden),true);
  await page.locator('#toggle-apps').click().then(()=>page.locator('#toggle-margin').click());const frame=page.frameLocator('#margin-frame');await frame.locator('#editor').waitFor();await frame.locator('#editor').fill('# Add-on recovery\n\nKeep this draft.');await frame.locator('#preview h1').filter({hasText:'Add-on recovery'}).waitFor();
  const pdf=await page.evaluate(()=>window.workspace.pdfNew());assert.equal(pdf.pages,1);
  const render=await page.evaluate(id=>window.workspace.pdfAction({id,action:'render',value:{page:0,scale:1}}),pdf.id);assert.ok(render.image.startsWith('data:image/png;base64,'));
  const docx=await page.evaluate(id=>window.workspace.pdfExportFormat({id,format:'docx'}),pdf.id);assert.match(docx.name,/\.docx$/);
  await page.locator('#toggle-apps').click().then(()=>page.locator('#toggle-pdf').click());await page.locator('#pdf img[alt="PDF page"]').waitFor({timeout:20000});
  const office=await page.evaluate(()=>window.workspace.officeStatus());assert.ok(office.dir,'Office runtime is discoverable');
  await app.close();app=null;page=await launch();await page.locator('#toggle-apps').click().then(()=>page.locator('#toggle-margin').click());assert.equal(await page.frameLocator('#margin-frame').locator('#editor').inputValue(),'# Add-on recovery\n\nKeep this draft.');
  const recovered=await page.evaluate(()=>window.workspace.pdfList());assert.equal(recovered.length,1);assert.equal(recovered[0].recovered,true);
  await settings(page);for(const id of appIds){await page.locator(`[data-nebula-app="${id}"]`).getByRole('button',{name:'Remove',exact:true}).click();await page.locator(`[data-nebula-app="${id}"] .chip`).filter({hasText:'Removal ready'}).waitFor();}
  await app.close();app=null;page=await launch();assert.equal(await page.locator('#toggle-pdf').evaluate(el=>!el.hidden),false);assert.equal(await page.locator('#toggle-margin').evaluate(el=>!el.hidden),false);
  assert.ok((await stat(join(profile,'pdf-workspace',pdf.id+'.pdf'))).size>0,'Removal preserves PDF recovery');
  await app.close();app=null;assert.equal(inference,0);assert.deepEqual(errors,[]);
  await writeFile(join(out,variant+'-check.json'),JSON.stringify({ok:true,profile,emptyStartup:true,signedInstall:true,tamperRejected:true,restart:true,markdown:true,pdfRender:true,docx:true,recovery:true,removalKeepsData:true,inference,errors},null,2));console.log(variant+' add-on lifecycle passed');
}finally{if(app)await app.close().catch(()=>{});await new Promise(r=>server.close(r));}

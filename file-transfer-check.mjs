import {_electron as electron,chromium} from 'playwright';
import {expect} from 'playwright/test';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {PNG} from 'pngjs';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import { checkDir, checkChromium } from './check-output.mjs';
const out=checkDir('file-transfer');await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'nebula-file-transfer-')),folder=join(profile,'workspace');await mkdir(folder);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),original=PNG.sync.write({width:3,height:2,data:Buffer.from([255,0,0,255,0,255,0,128,0,0,255,0,11,22,33,255,44,55,66,100,77,88,99,0])});
const input=join(profile,'original.png'),text=Buffer.from('Phone attachment: café and original bytes.'),binary=Buffer.from([0,255,7,18,29,30]),large=Buffer.alloc(2*1024*1024+17,173);await writeFile(input,original);await writeFile(join(folder,'result.txt'),'Generated output on PC.');
let app,browser,page,desktop;const errors=[],requests=[];
const fake=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const data=body?JSON.parse(body):{};res.setHeader('content-type','application/json');
 if(req.url==='/api/chat'){requests.push(data);res.end(JSON.stringify({model:data.model,message:{role:'assistant',content:'Received the files. [Download result](result.txt)'},done:true,prompt_eval_count:100,eval_count:10})+'\n');return;}
 const inputs=Array.isArray(data.input)?data.input:[data.input];res.end(JSON.stringify(req.url==='/api/version'?{version:'0.40.21'}:req.url==='/api/tags'?{models:[{name:'gemma4:12b'},{name:'embeddinggemma'}]}:req.url==='/api/ps'?{models:[]}:req.url==='/api/embed'?{embeddings:inputs.map(()=>[1,0,0])}:{done:true}));
});await new Promise(r=>fake.listen(0,'127.0.0.1',r));const host='http://127.0.0.1:'+fake.address().port,port=48000+Math.floor(Math.random()*700)*2;
const state=migrateWorkspace();state.chats[0].folder=folder;state.chats[0].title='File transfer checks';state.phone={enabled:true,keepAwake:false};state.settings=normalizeSettings({setupDone:true,pcAssistantEnabled:false,ollamaAutoStart:false,comfyAutoStart:false,ollamaUrl:host,comfyUrl:host,swarmWorkers:0,numCtx:8192});await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
const variant=process.env.NEBULA_PC_EXECUTABLE?'packaged':'source';
const launch=async()=>{app=await electron.launch({...(process.env.NEBULA_PC_EXECUTABLE?{executablePath:process.env.NEBULA_PC_EXECUTABLE,args:[]}:{args:[resolve('desktop.mjs')]}),env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'outputs'),GEMMA_PHONE_HOST:'127.0.0.1',GEMMA_PHONE_PORT:String(port)}});desktop=await app.firstWindow();desktop.on('pageerror',e=>errors.push(e.message));await desktop.waitForFunction(()=>!!window.workspace);await desktop.waitForFunction(async()=> (await window.workspace.phoneStatus()).running);};
const browserDownload=async(button,name)=>{const pending=page.waitForEvent('download');await button.click();const download=await pending,path=join(out,variant+'-'+name);await download.saveAs(path);return readFile(path);};
try{
 await launch();const pairing=await desktop.evaluate(()=>window.workspace.phonePair());
 browser=await chromium.launch({headless:true,executablePath:checkChromium()});const context=await browser.newContext({viewport:{width:384,height:800},isMobile:true,hasTouch:true});await context.addInitScript(()=>{const NativeSocket=window.WebSocket;window.WebSocket=class extends NativeSocket{constructor(...args){super(...args);window.testSocket=this;}};});page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.goto(pairing.address+'/app#pair='+new URL(pairing.link).searchParams.get('c'));await expect(page.locator('#link-state')).toContainText('Connected');
 await page.locator('#open-assistant').click();
 await page.evaluate(()=>new Promise(resolve=>{window.testSocket.addEventListener('close',resolve,{once:true});window.testSocket.close();}));
 await page.locator('#assistant-file').setInputFiles({name:'phone-original.png',mimeType:'image/png',buffer:original});await expect(page.locator('#assistant-files')).toContainText('phone-original.png');await expect(page.locator('#assistant-send')).toBeEnabled();
 await page.locator('#assistant-prompt').fill('Upscale 2x nearest');await page.locator('#assistant-send').click();await expect(page.locator('#assistant-messages')).toContainText('Upscaled 1 image 2x',{timeout:60000});
 let snapshot=await desktop.evaluate(()=>window.workspace.assistantState());const reply=snapshot.messages.at(-1),upload=snapshot.messages.at(-2).attachments[0],output=reply.outputs[0];assert.equal(output.processing.engine,'SpriteLift');
 const outputBytes=await readFile(join(profile,'outputs','converted file outputs',output.name)),upscaled=PNG.sync.read(outputBytes),source=PNG.sync.read(original);assert.equal(upscaled.width,6);assert.equal(upscaled.height,4);for(let y=0;y<4;y++)for(let x=0;x<6;x++)assert.deepEqual(upscaled.data.subarray((y*6+x)*4,(y*6+x)*4+4),source.data.subarray((Math.floor(y/2)*3+Math.floor(x/2))*4,(Math.floor(y/2)*3+Math.floor(x/2))*4+4));
 const outputCard=page.locator('#assistant-messages .file-card').filter({has:page.locator('strong').filter({hasText:output.name})});assert.equal(hash(await browserDownload(outputCard.getByRole('button',{name:'Download',exact:true}),'mobile-output.png')),hash(outputBytes));
 const sourceCard=page.locator('#assistant-messages .file-card').filter({has:page.locator('strong').filter({hasText:'phone-original.png'})});assert.equal(hash(await browserDownload(sourceCard.getByRole('button',{name:'Download',exact:true}),'mobile-original.png')),hash(original));
 const pcSaved=join(out,variant+'-pc-saved.png');await app.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path});},pcSaved);await desktop.evaluate(ref=>window.workspace.fileSave(ref),{kind:'conversion',id:output.id});assert.equal(hash(await readFile(pcSaved)),hash(outputBytes));
 assert.equal(requests.length,0,'Image processing does not need LLM inference');await page.screenshot({path:join(out,variant+'-assistant.png')});
 // Native desktop file picker joins the same registry and is downloadable from the phone.
 await app.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]});},input);const pcInput=(await desktop.evaluate(()=>window.workspace.assistantPickFiles()))[0];await desktop.evaluate(async id=>window.workspace.assistantAsk('Convert to PNG',{fileIds:[id]}),pcInput.id);await expect(page.locator('#assistant-messages')).toContainText('Converted 1 file to PNG');
 const pcCard=page.locator('#assistant-messages .file-card').filter({has:page.locator('strong').filter({hasText:/^original\.png$/})}).first();assert.equal(hash(await browserDownload(pcCard.getByRole('button',{name:'Download',exact:true}),'pc-upload-on-phone.png')),hash(original));
 await page.locator('#assistant-close').click();
 await page.locator('#file').setInputFiles([{name:'notes.txt',mimeType:'text/plain',buffer:text},{name:'binary.zip',mimeType:'application/zip',buffer:binary},{name:'reference.png',mimeType:'image/png',buffer:original}]);await expect(page.locator('#chips .chip')).toHaveCount(3);await expect(page.locator('#send')).toBeEnabled();
 await page.locator('#prompt').fill('Use the attached files and link the generated result.');await page.locator('#send').click();await expect(page.locator('#messages')).toContainText('Received the files.',{timeout:60000});
 const main=await desktop.evaluate(()=>window.workspace.load());const user=main.messages.findLast(m=>m.role==='user');assert.equal(user.uploadedFiles.length,3);assert.ok(requests.some(r=>r.messages?.some(m=>m.content?.includes('Phone attachment: café'))),'Text reaches model context');assert.ok(requests.some(r=>r.messages?.some(m=>m.images?.length)),'Image reaches vision model');
 await page.locator('#menu').click();await page.locator('#open-chat-files').click();await expect(page.locator('#chat-file-list')).toContainText('binary.zip');await expect(page.locator('#chat-file-list')).toContainText('result.txt');
 const binaryCard=page.locator('#chat-file-list .file-card').filter({hasText:'binary.zip'});assert.deepEqual(await browserDownload(binaryCard.getByRole('button',{name:'Download',exact:true}),'binary.zip'),binary);
 const resultCard=page.locator('#chat-file-list .file-card').filter({hasText:'result.txt'});assert.equal((await browserDownload(resultCard.getByRole('button',{name:'Download',exact:true}),'result.txt')).toString(),'Generated output on PC.');await page.screenshot({path:join(out,variant+'-chat-files.png')});await page.locator('#chat-files-close').click();
 // The desktop regular-chat picker retains any file, not just text/image extensions.
 await desktop.locator('#attach-input').setInputFiles({name:'desktop-binary.dat',mimeType:'application/octet-stream',buffer:large});await expect(desktop.locator('#attachments')).toContainText('desktop-binary.dat');await expect(desktop.locator('#ask')).toBeEnabled();
 await desktop.locator('#prompt').fill('Use this desktop attachment and link the output.');await desktop.locator('#ask').click();await expect(desktop.locator('#messages')).toContainText('Received the files.',{timeout:60000});await desktop.waitForFunction(async()=>!(await window.workspace.load()).running);
 await page.locator('#menu').click();await page.locator('#open-chat-files').click();await expect(page.locator('#chat-file-list')).toContainText('desktop-binary.dat');const desktopCard=page.locator('#chat-file-list .file-card').filter({hasText:'desktop-binary.dat'});assert.deepEqual(await browserDownload(desktopCard.getByRole('button',{name:'Download',exact:true}),'desktop-binary.dat'),large);
 // Registry and native desktop selections survive a full app restart without pairing again.
 await app.close();app=null;await launch();await page.reload();await expect(page.locator('#link-state')).toContainText('Connected');await page.locator('#open-assistant').click();await expect(page.locator('#assistant-messages')).toContainText('Upscaled 1 image');
 await desktop.evaluate(async id=>window.workspace.assistantAsk('Convert to PNG',{fileIds:[id]}),pcInput.id);snapshot=await desktop.evaluate(()=>window.workspace.assistantState());assert.ok(snapshot.messages.at(-1).outputs.length);assert.equal(hash(await readFile(input)),hash(original));
 const safe=await desktop.evaluate(async id=>{try{await window.workspace.fileInfo({kind:'workspace',chatId:id,path:'../workspace-v2.json'});return false;}catch{return true;}},main.id);assert.equal(safe,true);assert.deepEqual(errors,[]);
 await writeFile(join(out,variant+'.json'),JSON.stringify({ok:true,profile,originalSha:hash(original),outputSha:hash(outputBytes),errors,checks:['phone Assistant upload','real SpriteLift nearest RGBA','browser original/output downloads','PC Save as','PC Assistant input downloadable on phone','main text and vision context','arbitrary binary uploads both devices','main output download','full restart and pairing','traversal refusal']},null,2));console.log(variant+' cross-device file transfers passed');
}catch(error){if(page){console.log('page errors',errors);console.log('assistant status',await page.locator('#assistant-status').textContent());await page.screenshot({path:join(out,variant+'-failure.png')});}throw error;}
finally{await browser?.close();await app?.close();await new Promise(r=>fake.close(r));}

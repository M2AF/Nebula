import {_electron as electron} from 'playwright';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile,rm,cp} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import {checkDir} from './check-output.mjs';
const out=checkDir('advanced-layout');await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'nebula-advanced-layout-'));
if(process.env.NEBULA_PC_EXECUTABLE)for(const id of ['margin-markdown','margin-photoshoot'])await cp(join(process.env.APPDATA,'Gemma Harness','addons',id),join(profile,'addons',id),{recursive:true});
const server=createServer(async(req,res)=>{for await(const _ of req){}if(req.url==='/fixture'){res.setHeader('content-type','text/html');res.end('<title>Dock fixture</title><h1>Live dock browser</h1><input id="draft" value="Browser state retained">');return;}res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url==='/api/version'?{version:'0.40.21'}:req.url==='/api/tags'?{models:[]}:req.url==='/api/ps'?{models:[]}:{done:true}));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const host='http://127.0.0.1:'+server.address().port;
const state=migrateWorkspace();state.settings=normalizeSettings({pcAssistantEnabled:false,setupDone:true,ollamaAutoStart:false,ollamaUrl:host,comfyUrl:host,swarmWorkers:0});await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(state));
const launch=()=>electron.launch({...(process.env.NEBULA_PC_EXECUTABLE?{executablePath:process.env.NEBULA_PC_EXECUTABLE,args:[]}:{args:[resolve('desktop.mjs')]}),env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,GEMMA_HARNESS_OUTPUT_ROOT:join(profile,'generated'),OLLAMA_HOST:host}});
let app;const errors=[];const variant=process.env.NEBULA_PC_EXECUTABLE?'packaged':'source';
async function ready(){const p=await app.firstWindow();p.on('pageerror',e=>errors.push(e.message));await p.waitForFunction(()=>document.getElementById('chat-list').children.length>0);return p;}
async function appearance(p){await p.locator('#open-settings').click();await p.locator('[data-settings-tab=appearance]').click();}
async function closeSettings(p){await p.getByRole('button',{name:'Close settings',exact:true}).click();}
async function movePanel(p,title,region){await p.getByRole('button',{name:'Move '+title+' to panel',exact:true}).click();await p.getByRole('menu',{name:title+' panel position',exact:true}).getByRole('menuitemradio',{name:'Move to '+region,exact:true}).click();}
async function centeredComposer(p){const boxes=await p.evaluate(()=>Object.fromEntries(['chat','composer','runtime'].map((key,i)=>[key,document.querySelector(['.chat','#composer','#runtime-strip'][i]).getBoundingClientRect().toJSON()])));assert.ok(Math.abs(boxes.composer.x+boxes.composer.width/2-boxes.chat.x-boxes.chat.width/2)<2,JSON.stringify(boxes));assert.ok(Math.abs(boxes.runtime.x-boxes.composer.x)<2,JSON.stringify(boxes));assert.ok(Math.abs(boxes.runtime.width-boxes.composer.width)<2,JSON.stringify(boxes));}
try {
  app=await launch();let page=await ready();await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,940));await page.setViewportSize({width:1440,height:940});
  assert.equal(await page.locator('main').evaluate(el=>el.classList.contains('advanced-layout')),false);
  await appearance(page);await page.locator('#advanced-customization').check();await closeSettings(page);
  await centeredComposer(page);
  await page.locator('#toggle-chats').click();await centeredComposer(page);
  await page.screenshot({path:join(out,variant+'-aligned-chat.png')});
  await page.locator('#toggle-chats').click();
  await page.locator('#prompt').fill('Draft chat message');
  await page.locator('#toggle-browser').click();await page.locator('#url').fill(host+'/fixture');await page.locator('#open').click();
  await page.waitForFunction(()=>document.querySelector('#browser-tabs')?.textContent.includes('Dock fixture'));
  await movePanel(page,'Browser','bottom');
  await page.locator('#toggle-code').click();await movePanel(page,'Code','right');
  assert.equal(await page.locator('#browser').isVisible(),true);assert.equal(await page.locator('#code').isVisible(),true);
  // Browser native bounds follow its actual surface while another app has focus.
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const native=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children.map(v=>({url:v.webContents.getURL(),bounds:v.getBounds()}))));
  const browser=native.find(v=>v.url.endsWith('/fixture'));assert.ok(browser);const surface=await page.locator('#web-surface').boundingBox();assert.ok(Math.abs(browser.bounds.y-surface.y)<3,JSON.stringify({browser,surface}));
  // Native panels retain the same page across moves.
  await movePanel(page,'Browser','top');
  await movePanel(page,'Chat','left');
  assert.equal(await page.locator('#prompt').inputValue(),'Draft chat message');
  await page.locator('#toggle-terminal').click();await movePanel(page,'Terminal','bottom');
  // Drop directly on the other tab; destinations must not shift during the drag.
  const chatTab=await page.locator('[data-dock-tab=chat]').boundingBox(),codeTab=await page.locator('[data-dock-tab=code]').boundingBox();
  await page.mouse.move(codeTab.x+codeTab.width/2,codeTab.y+codeTab.height/2);await page.mouse.down();await page.mouse.move(codeTab.x+codeTab.width/2-12,codeTab.y+codeTab.height/2,{steps:3});
  await page.waitForFunction(()=>document.getElementById('advanced-workspace').classList.contains('dock-dragging'));
  const during=await page.locator('[data-dock-tab=chat]').boundingBox();assert.deepEqual(during,chatTab,'The destination tab stays still');
  assert.equal(await page.locator('.dock-drop-target').count(),0);
  await page.mouse.move(chatTab.x+chatTab.width-3,chatTab.y+chatTab.height/2,{steps:12});
  await page.screenshot({path:join(out,variant+'-merge-hover.png')});await page.mouse.up();
  await page.waitForFunction(()=>document.querySelector('#code').closest('[data-region]').dataset.region==='left');
  assert.equal(await page.locator('#code').isVisible(),true);assert.equal(await page.locator('.chat').isVisible(),false);
  await page.locator('[data-dock-tab=chat]').click();assert.equal(await page.locator('#prompt').inputValue(),'Draft chat message');
  // Real iframe editor state survives moving across regions and standard-mode restoration.
  await page.locator('#toggle-apps').click();await page.locator('#toggle-margin').click();
  const frame=page.frameLocator('#margin-frame');await frame.locator('#editor').fill('# Retained unsaved draft');
  await frame.locator('#editor').evaluate(el=>{window.dockIdentity='same iframe document';});
  await page.locator('[data-dock-tab=margin]').dragTo(page.locator('[data-dock-tab=browser]'),{targetPosition:{x:5,y:12}});
  assert.deepEqual(await page.locator('[data-region=top] [data-dock-tab]').evaluateAll(tabs=>tabs.map(tab=>tab.dataset.dockTab)),['margin','browser']);
  assert.equal(await frame.locator('#editor').evaluate(()=>window.dockIdentity),'same iframe document');
  await page.locator('[data-dock-tab=browser]').dragTo(page.locator('[data-dock-tab=margin]'),{targetPosition:{x:5,y:12}});
  assert.deepEqual(await page.locator('[data-region=top] [data-dock-tab]').evaluateAll(tabs=>tabs.map(tab=>tab.dataset.dockTab)),['browser','margin']);
  // A compact edge target still creates a separate panel without reflowing any tabs.
  const marginTab=await page.locator('[data-dock-tab=margin]').boundingBox();
  await page.mouse.move(marginTab.x+marginTab.width/2,marginTab.y+marginTab.height/2);await page.mouse.down();await page.mouse.move(marginTab.x+marginTab.width/2+12,marginTab.y+marginTab.height/2,{steps:3});
  const edge=page.locator('.dock-edge-target[data-region=right]');await edge.waitFor();const edgeBox=await edge.boundingBox();
  await page.mouse.move(edgeBox.x+edgeBox.width/2,edgeBox.y+edgeBox.height/2,{steps:10});await page.mouse.up();
  assert.equal(await page.locator('#margin').evaluate(el=>el.closest('[data-region]').dataset.region),'right');
  await movePanel(page,'Margin','right');
  await movePanel(page,'Margin','bottom');
  assert.equal(await frame.locator('#editor').inputValue(),'# Retained unsaved draft');
  assert.equal(await frame.locator('#editor').evaluate(()=>window.dockIdentity),'same iframe document');
  await page.locator('[data-dock-tab=terminal]').click();
  // Details is independent of other app panels, including its close action.
  await page.locator('#toggle-dock').click();await movePanel(page,'Details','left');
  await page.locator('[data-dock-tab=browser]').click();await page.getByRole('button',{name:'Close Details',exact:true}).click();
  assert.equal(await page.locator('#browser').isVisible(),true);assert.equal(await page.locator('#work-panel').isVisible(),false);
  await page.locator('[data-dock-tab=chat]').click();
  const grip=page.getByRole('separator',{name:'Resize top panel',exact:true});await grip.focus();await page.keyboard.press('ArrowDown');
  assert.equal(await grip.getAttribute('aria-valuenow'),'36');
  // Portrait: chat above two side-by-side apps, another tab group below.
  await page.locator('[data-dock-tab=chat]').click();await movePanel(page,'Chat','top');
  await page.locator('[data-dock-tab=code]').click();await movePanel(page,'Code','left');
  await page.locator('[data-dock-tab=margin]').click();await movePanel(page,'Margin','right');
  await page.locator('[data-dock-tab=browser]').click();await movePanel(page,'Browser','bottom');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1080,1920));await page.setViewportSize({width:1080,height:1920});
  await centeredComposer(page);
  const vertical=page.locator('.dock-grip[aria-orientation=vertical]:visible');assert.equal(await vertical.count(),1,'One divider owns the shared app boundary');
  const widths=()=>page.evaluate(()=>['left','right'].map(region=>document.querySelector('.dock-group[data-region='+region+']').getBoundingClientRect().width));
  const dragDivider=async(offset,distance)=>{const box=await vertical.boundingBox();await page.mouse.move(box.x+box.width/2+offset,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+offset+distance,box.y+box.height/2,{steps:12});await page.mouse.up();};
  const before=await widths();await dragDivider(-2,160);const wider=await widths();assert.ok(wider[0]>before[0]+150);assert.ok(wider[1]<before[1]-150);
  await dragDivider(2,-220);const narrower=await widths();assert.ok(narrower[0]<wider[0]-210);assert.ok(narrower[1]>wider[1]+210);
  assert.equal(await frame.locator('#editor').inputValue(),'# Retained unsaved draft');
  assert.equal(await frame.locator('#editor').evaluate(()=>window.dockIdentity),'same iframe document');
  assert.equal(await page.locator('.dock-app-header,select.dock-move').count(),0);
  assert.equal(await page.getByRole('button',{name:'Close Margin',exact:true}).count(),1);
  assert.equal(await frame.getByRole('button',{name:'Close Margin',exact:true}).count(),0,'Hide the duplicate original while dock controls are present');
  assert.deepEqual(await page.locator('[data-region=right] .dock-actions:not([hidden])>button').evaluateAll(buttons=>buttons.map(button=>button.getAttribute('aria-label'))),['Move Margin to panel','Minimize Margin','Close Margin']);
  await frame.locator('#margin-expand').waitFor({state:'hidden'});
  const layoutBeforeExpand=await widths();await frame.locator('#margin-expand').evaluate(el=>el.click());
  assert.equal(await page.locator('main').evaluate(el=>el.classList.contains('panel-expanded')),false);
  assert.deepEqual(await widths(),layoutBeforeExpand);
  // Original editor buttons target that editor even while another app was last focused.
  await page.locator('[data-dock-tab=browser]').click();await page.getByRole('button',{name:'Minimize Margin',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('[data-dock-tab=margin]'));
  assert.equal(await page.locator('#margin').isVisible(),false);assert.equal(await page.locator('#browser').isVisible(),true);
  await page.locator('#toggle-apps').click();await page.locator('#toggle-margin').click();
  assert.equal(await frame.locator('#editor').evaluate(()=>window.dockIdentity),'same iframe document');
  await page.screenshot({path:join(out,variant+'-portrait.png')});
  await page.getByRole('separator',{name:'Resize left panel',exact:true}).focus();await page.keyboard.press('ArrowRight');
  const persistedSplit=JSON.parse(await page.evaluate(()=>localStorage.getItem('nebula.advancedLayout'))).sizes.left;assert.ok(persistedSplit>15);
  await movePanel(page,'Code','bottom');await movePanel(page,'Margin','bottom');
  const horizontal=page.locator('.dock-grip[aria-orientation=horizontal]:visible');assert.equal(await horizontal.count(),1,'Stacked panels also share one boundary');
  const heights=()=>page.evaluate(()=>['top','bottom'].map(region=>document.querySelector('.dock-group[data-region='+region+']').getBoundingClientRect().height));
  const stackedBefore=await heights(),horizontalBox=await horizontal.boundingBox();
  await page.mouse.move(horizontalBox.x+horizontalBox.width/2,horizontalBox.y+horizontalBox.height/2);await page.mouse.down();await page.mouse.move(horizontalBox.x+horizontalBox.width/2,horizontalBox.y+horizontalBox.height/2+180,{steps:12});await page.mouse.up();
  const stackedAfter=await heights();assert.ok(stackedAfter[0]>stackedBefore[0]+170);assert.ok(stackedAfter[1]<stackedBefore[1]-170);
  await page.locator('[data-dock-tab=code]').click();await movePanel(page,'Code','left');
  await page.locator('[data-dock-tab=margin]').click();await movePanel(page,'Margin','right');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,940));await page.setViewportSize({width:1440,height:940});
  await page.screenshot({path:join(out,variant+'-wide.png')});
  await page.setViewportSize({width:930,height:740});await page.screenshot({path:join(out,variant+'-narrow.png')});
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);assert.equal(overflow,false);
  // Disable and reenable without losing the composer draft or existing browser page.
  await appearance(page);await page.locator('#advanced-customization').uncheck();await closeSettings(page);
  await frame.locator('#margin-expand').waitFor({state:'visible'});
  assert.equal(await page.locator('.chat').evaluate(el=>el.parentElement.tagName),'MAIN');assert.equal(await page.locator('#prompt').inputValue(),'Draft chat message');
  await appearance(page);await page.locator('#advanced-customization').check();await closeSettings(page);
  await frame.locator('#margin-expand').waitFor({state:'hidden'});
  assert.equal(await page.locator('.chat').evaluate(el=>el.closest('[data-region]').dataset.region),'top');
  assert.equal(await frame.locator('#editor').evaluate(()=>window.dockIdentity),'same iframe document');
  await page.locator('#toggle-browser').click();
  await page.locator('#toggle-apps').click();await page.locator('#toggle-photoshoot').click();
  const photo=page.frameLocator('#photoshoot-frame');await photo.locator('#ps-close').waitFor({state:'attached'});
  await photo.locator('#ps-expand').waitFor({state:'hidden'});
  assert.equal(await page.getByRole('button',{name:'Close Photoshoot',exact:true}).count(),1);
  await photo.locator('#ps-close').waitFor({state:'hidden'});
  await page.locator('[data-dock-tab=browser]').click();await page.getByRole('button',{name:'Close Photoshoot',exact:true}).click();
  await page.waitForFunction(()=>document.getElementById('photoshoot-frame').getAttribute('src')==='about:blank');
  assert.equal(await page.locator('#browser').isVisible(),true);
  await page.locator('[data-dock-tab=margin]').click();
  await page.locator('[data-dock-tab=browser]').click();await page.getByRole('button',{name:'Close Margin',exact:true}).click();
  await page.waitForFunction(()=>document.getElementById('margin-frame').getAttribute('src')==='about:blank');
  assert.equal(await page.locator('#browser').isVisible(),true);
  await app.evaluate(({dialog})=>{dialog.showMessageBoxSync=()=>1;});
  await app.close();app=null;app=await launch();page=await ready();assert.equal(await page.locator('main').evaluate(el=>el.classList.contains('advanced-layout')),true);
  assert.equal(await page.locator('.chat').evaluate(el=>el.closest('[data-region]').dataset.region),'top');
  assert.equal(JSON.parse(await page.evaluate(()=>localStorage.getItem('nebula.advancedLayout'))).sizes.left,persistedSplit);
  await appearance(page);await page.locator('#advanced-layout-reset').click();await closeSettings(page);
  assert.equal(await page.locator('.chat').evaluate(el=>el.closest('[data-region]').dataset.region),'center');
  assert.deepEqual(errors,[]);console.log(variant+' advanced layout passed');
} catch(error) { if(app){const p=await app.firstWindow();console.log(await p.evaluate(()=>({errors:document.getElementById('chat-state').textContent,code:[document.getElementById('code'),document.getElementById('code')?.parentElement,document.getElementById('code')?.parentElement.parentElement].map(e=>({id:e.id,cls:e.className,hidden:e.hidden,display:getComputedStyle(e).display,rect:e.getBoundingClientRect().toJSON()}))})));console.log(errors);await p.screenshot({path:join(out,variant+'-failure.png')}).catch(()=>{});}throw error;
} finally {if(app){await app.evaluate(({dialog})=>{dialog.showMessageBoxSync=()=>1;}).catch(()=>{});await app.close();}await new Promise(r=>server.close(r));await rm(profile,{recursive:true,force:true});}

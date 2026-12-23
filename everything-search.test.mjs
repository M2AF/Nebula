import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {EverythingSearch} from './everything-search.mjs';import {DesktopApps} from './desktop-apps.mjs';import {simplePcPlan,pcCandidate,executePcPlan,launchReceipt} from './pc-assistant.mjs';
test('Nexus launcher requests never query the game catalog',async()=>{
 for(const text of ['Launch The Nexus','open nexus','Launch the app "the nexus"','Please start The Nexus launcher']){
  const plan=simplePcPlan(text);assert.equal(plan.actions[0].tool,'app_open_by_name');assert.equal(plan.actions[0].arguments.name,'The Nexus');
  const names=[];const tools=[{risk:'read',definition:{function:{name:'app_search',parameters:{type:'object'}}},run:async()=>({data:{apps:[{id:'nexus',name:'The Nexus'}]}})},{risk:'exec',definition:{function:{name:'app_open',parameters:{type:'object'}}},run:async()=>({data:{opened:true,name:'The Nexus'}})}];
  const result=await executePcPlan(plan,{tools,approve:async()=>true,record:async e=>names.push(e.name)});assert.match(result.answer,/Opened The Nexus/);assert.deepEqual(names,['app_search','app_open']);
 }
});
test('indexed searches reject content/operators, bound results and cannot open invented IDs or scripts',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'nebula-index-unit-')),doc=join(dir,'Report.txt'),script=join(dir,'Danger.cmd');await writeFile(doc,'test');await writeFile(script,'echo should-not-run');const opened=[];
 const search=new EverythingSearch({native:{everythingSearch:async()=>({available:true,total:2,results:[{path:doc,kind:'file'},{path:script,kind:'file'}]})},openPath:async p=>(opened.push(p),'')});
 await assert.rejects(search.search('content:password'),/without Everything/);await assert.rejects(search.search('*'),/without Everything/);
 const data=await search.search('Report');await assert.rejects(search.open(doc),/Search/);await assert.rejects(search.open(data.results[1].id),/execute code/);await search.open(data.results[0].id);assert.deepEqual(opened,[doc]);
});
test('Everything missing is an unavailable index, not a false no-results answer',async()=>{
 const search=new EverythingSearch({native:{everythingSearch:async()=>({available:false,detail:'Everything is not running.'}),everythingStatus:async()=>({available:false})}});await assert.rejects(search.search('Report'),/not running/);assert.equal((await search.status()).available,false);
});
test('known portable launcher and indexed app fallback resolve actual paths',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'nebula-app-index-')),nexus=join(dir,'The Nexus.exe'),editor=join(dir,'PortableEditor.exe');await writeFile(nexus,'');await writeFile(editor,'');let opened;
 const apps=await new DesktopApps({roots:[],known:[{name:'The Nexus',path:nexus}],indexedSearch:async()=>({results:[{path:editor}]}),openPath:async p=>(opened=p,'')}).init();
 assert.equal((await apps.search('The Nexus'))[0].name,'The Nexus');const result=await apps.search('PortableEditor');await apps.open(result[0].id);assert.equal(opened,editor);
});
test('file/folder requests stay local and false model/shell success is not a launch receipt',()=>{
 assert.equal(pcCandidate('Find the folder Reports'),true);assert.equal(simplePcPlan('Open file Report.pdf').actions[0].tool,'pc_open_by_name');
 assert.match(launchReceipt([{type:'tool',name:'shell_run',result:{ok:false,error:'failed'}}]),/could not verify/);
 assert.equal(launchReceipt([{type:'tool',name:'app_open',result:{ok:true,opened:true,name:'Editor'}}]),'Opened Editor.');
});

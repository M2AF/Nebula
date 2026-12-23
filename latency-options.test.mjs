import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSettings,chatSettings,defaultSettings} from './ollama.mjs';
import {retainPreviousChatModel} from './model-warmth.mjs';
import {canCompactChatContext} from './chat-context.mjs';
import {SkillLibrary} from './skills.mjs';
test('existing settings retain context and all latency options are opt-in',()=>{
 const s=normalizeSettings({numCtx:65536,useFast:true});
 assert.equal(chatSettings(s).numCtx,65536);
 for(const key of ['keepModelsWarm','preloadOnStart','compactChatContext'])assert.equal(s[key],false);
 assert.equal(defaultSettings.fastContext,0);
});
test('Fast context is independent without changing Smart or CPU contexts',()=>{
 const s=normalizeSettings({numCtx:65536,fastContext:32768,useFast:true});
 assert.equal(chatSettings(s).numCtx,32768);assert.equal(s.numCtx,65536);
 assert.equal(chatSettings({...s,useFast:false}).numCtx,65536);
 assert.equal(chatSettings({...s,useCpuModel:true,cpuContext:8192}).numCtx,8192);
 for(const value of [8192,16384,32768,45000,65536,131072])assert.equal(normalizeSettings({fastContext:value}).fastContext,value);
 for(const value of [null,-1,8191,131073,2.5,'32768',NaN])assert.equal(normalizeSettings({fastContext:value}).fastContext,0);
});
test('Fast placement override preserves Smart and CPU placement',()=>{
 const s=normalizeSettings({numGpu:999,fastNumGpu:8,useFast:true});
 assert.equal(chatSettings(s).numGpu,8);assert.equal(chatSettings({...s,useFast:false}).numGpu,999);
 assert.equal(chatSettings({...s,useCpuModel:true}).numGpu,0);
 for(const value of [-1,1000,'8',NaN])assert.equal(normalizeSettings({fastNumGpu:value}).fastNumGpu,null);
 assert.equal(chatSettings(normalizeSettings({numGpu:999,useFast:true})).numGpu,999);
});
test('warm retention is bounded to configured same-host Ollama chat models',()=>{
 const s=normalizeSettings({keepModelsWarm:true});
 const a=chatSettings(s),b=chatSettings({...s,useFast:true});
 assert.equal(retainPreviousChatModel(a,b,s),true);
 assert.equal(retainPreviousChatModel(a,b,{...s,keepModelsWarm:false}),false);
 for(const change of [{model:'external-user-model'},{cpuOnly:true},{inferenceBackend:'unsloth'},{qualityMode:true},{host:'http://127.0.0.1:9999'}])
  assert.equal(retainPreviousChatModel(a,{...b,...change},s),false,JSON.stringify(change));
});
test('compact guidance keeps tool tasks, uploads, history and explicit skills on the full path',()=>{
 for(const task of ['What is the capital of Australia?','Write a haiku about rain.','Rewrite this politely: "send the report now".','List three primary colours.'])
  assert.equal(canCompactChatContext({task}),true,task);
 for(const delta of [{folder:'C:/chosen'},{images:1},{attachedText:'data'},{skills:1},{forced:true},{imageMode:true},{hasHistory:true},{recalled:1}])
  assert.equal(canCompactChatContext({task:'Write a haiku about rain.',...delta}),false);
 for(const task of ['Delete notes.txt','Open Word','Save a document','Run this command','Research the latest news','Fix this code'])
  assert.equal(canCompactChatContext({task}),false,task);
});
test('task skills and explicit router requests never receive compact policy',()=>{
 const lib=new SkillLibrary();const body='Full policy '.repeat(500);
 lib.set({'skill-library':{content:'---\nname: skill-library\n---\n'+body},coding:{content:'---\nname: coding\n---\nCode safely.'}});
 assert.equal(lib.withRoutingSkill()[0].body.trim(),body.trim());
 assert.ok(lib.withRoutingSkill([],{compact:true})[0].body.length<400);
 assert.equal(lib.withRoutingSkill([{name:'coding',body:'Task'}],{compact:true})[0].body.trim(),body.trim());
 assert.equal(lib.withRoutingSkill([{name:'skill-library',body:'Explicit'}],{compact:true})[0].body.trim(),body.trim());
});

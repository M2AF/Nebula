import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalPlanner,eventInstant,clockNow} from './local-planner.mjs';
import {DesktopApps} from './desktop-apps.mjs';
import {DesktopAudio} from './desktop-audio.mjs';
import {desktopTools} from './desktop-tools.mjs';
import {runAgent} from './agent.mjs';
import {NexusClient} from './nexus-client.mjs';
const temp=()=>mkdtemp(join(tmpdir(),'nebula-desktop-unit-'));
test('calendar preserves named-zone instants and rejects ambiguous DST times',async()=>{
 assert.equal(clockNow('America/Halifax',Date.parse('2026-12-05T20:00Z')).local,'2026-12-05T16:00:00-04:00[America/Halifax]');
 assert.throws(()=>eventInstant('2026-11-01T01:30','America/Halifax'),/ambiguous/);
 assert.throws(()=>eventInstant('2026-03-08T02:30','America/Halifax'),/ambiguous/);
 const file=join(await temp(),'calendar.json'),p=await new LocalPlanner({file}).init();
 const e=await p.upsert({title:'Meeting',start:'2026-12-10T15:00',time_zone:'America/Halifax'});
 assert.equal(e.start,Date.parse('2026-12-10T19:00Z'));assert.equal((await new LocalPlanner({file}).init().then(p=>p.list()))[0].id,e.id);
 await p.upsert({id:e.id,title:'Moved',start:'2026-12-11T15:00',time_zone:'America/Halifax'});assert.equal((await p.list())[0].title,'Moved');
 await p.remove(e.id);assert.equal((await p.list()).length,0);
});
test('timers persist, cancel, reconcile missed reminders once, and serialize competing ticks',async()=>{
 let now=100000;const file=join(await temp(),'planner.json'),notifications=[];
 const p=await new LocalPlanner({file,now:()=>now,notify:e=>notifications.push(e)}).init();
 const timer=await p.timer({title:'Cancel',seconds:1});await p.cancelTimer(timer.id);
 await p.timer({title:'Tea',seconds:2});now+=100000;
 await Promise.all([p.tick(),p.tick(),p.tick()]);assert.equal(notifications.length,1);assert.equal(notifications[0].missed,true);
 const restarted=await new LocalPlanner({file,now:()=>now,notify:e=>notifications.push(e)}).init();await restarted.tick();assert.equal(notifications.length,1);assert.equal((await restarted.timers()).length,0);
});
test('permanent reminder deletion cancels upcoming sources and survives restart',async()=>{
 let now=Date.parse('2026-12-05T20:00Z');const file=join(await temp(),'delete.json'),delivered=[];
 let p=await new LocalPlanner({file,now:()=>now,notify:n=>delivered.push(n)}).init();
 const timer=await p.timer({title:'Cancel me',seconds:30}),event=await p.upsert({title:'Cancel event',start:'2026-12-05T20:01',time_zone:'UTC',reminder_minutes:0});
 await p.deleteReminder('timer',timer.id);await p.deleteReminder('event',event.id);now+=120000;await p.tick();assert.equal(delivered.length,0);
 await p.timer({title:'Old timer',seconds:1});now+=2000;await p.tick();const n=(await p.notifications())[0];await p.deleteReminder('notification',n.id);assert.equal(p.state.timers.length,0);
 await p.timer({title:'Clear history',seconds:1});now+=2000;await p.tick();await p.deleteReminder('history');p=await new LocalPlanner({file,now:()=>now,notify:n=>delivered.push(n)}).init();assert.deepEqual(await p.notifications(),[]);assert.deepEqual(await p.timers(),[]);assert.equal(p.state.timers.length,0);await p.tick();assert.equal(delivered.length,2);
});
test('corrupt calendar is preserved and never overwritten by a mutation',async()=>{
 const file=join(await temp(),'bad.json');await writeFile(file,'bad');const p=await new LocalPlanner({file}).init();await assert.rejects(p.timer({title:'Test',seconds:2}),/preserved/);assert.equal(await readFile(file,'utf8'),'bad');
});
test('app discovery excludes scripts, remembers chosen apps and launches only a known ID',async()=>{
 const dir=await temp(),root=join(dir,'Start');await mkdir(root);await writeFile(join(root,'Editor.lnk'),'');await writeFile(join(root,'Script.lnk'),'');await writeFile(join(root,'Bad.cmd'),'');const exe=join(dir,'Chosen.exe');await writeFile(exe,'');const opened=[];
 const options={roots:[root],file:join(dir,'apps.json'),openPath:async path=>{opened.push(path);return '';},pick:async()=>exe,readShortcut:path=>({target:path.includes('Script')?'C:/evil.ps1':'C:/Editor.exe'})};
 const apps=await new DesktopApps(options).init();await apps.discover();assert.deepEqual(apps.list().map(a=>a.name),['Editor']);
 await assert.rejects(apps.open('C:/Editor.exe'),/not found/);const chosen=await apps.choose();await apps.open(chosen.id);assert.deepEqual(opened,[exe]);
 const restarted=await new DesktopApps(options).init();assert.equal(restarted.list()[0].id,chosen.id);
 const editor=apps.list('Editor')[0];assert.ok(apps.details(editor.id).permissionIdentity);assert.match(apps.details(editor.id).detail,/Editor.exe/);
});
test('audio validates requests before starting any process',async()=>{
 const a=new DesktopAudio('does-not-exist');await assert.rejects(a.request({volume:101}),/0 to 100/);await assert.rejects(a.request({muted:'true'}),/true or false/);await assert.rejects(a.request({command:'anything'}),/Unknown/);assert.equal(a.child,undefined);
});
test('desktop tools work through discovery in compact contexts without a workspace',async()=>{
 const planner=await new LocalPlanner({file:join(await temp(),'calendar.json')}).init();let turns=0;
 const answer=await runAgent({task:'What time is it?',settings:{numCtx:8192},extraTools:desktopTools({planner,apps:{},audio:{}}),infer:async(_messages,tools)=>{
  turns++;if(turns===1)return {tool_calls:[{function:{name:'tool_search',arguments:{query:'clock current time'}}}]};if(turns===2){assert.ok(tools.some(t=>t.function.name==='clock_now'));return {tool_calls:[{function:{name:'clock_now',arguments:{time_zone:'UTC'}}}]};}return {content:'Clock checked.'};
 },record:()=>{}});assert.equal(answer,'Clock checked.');
});
test('trusted terminal actions return their receipt without another model call',async()=>{
 let inferred=0,ran=0;const tool={terminal:true,risk:'exec',definition:{type:'function',function:{name:'game_launch',description:'Launch game',parameters:{type:'object',properties:{},additionalProperties:false}}},run:async()=>{ran++;return {data:{launched:true},final:'Opened Test Game.'};}};
 const answer=await runAgent({task:'Launch game',extraTools:[tool],record:()=>{},approve:async()=>true,infer:async()=>{inferred++;assert.equal(inferred,1);return {tool_calls:[{function:{name:'game_launch',arguments:{}}}]};}});assert.equal(answer,'Opened Test Game.');assert.equal(ran,1);
});
test('terminal actions reject a mixed batch before launching',async()=>{
 let inferred=0,ran=0;const tool={terminal:true,risk:'exec',definition:{type:'function',function:{name:'game_launch',description:'Launch game',parameters:{type:'object',properties:{},additionalProperties:false}}},run:async()=>{ran++;return {data:{},final:'Launched'};}};
 await runAgent({task:'Launch',extraTools:[tool],record:()=>{},approve:async()=>true,infer:async()=>++inferred===1?{tool_calls:[{function:{name:'game_launch',arguments:{}}},{function:{name:'calculate',arguments:{expression:'2+2'}}}]}:{content:'Retry alone.'}});assert.equal(ran,0);
});
test('Nexus launch failure restores the model after releasing GPU memory',async()=>{
 const client=new NexusClient('unused');client.knownGames.set('game:1',{name:'Test Game'});let released=0,restored=0;
 client.call=async(name)=>{if(name==='search_library')return {games:[{id:'game:1',name:'Test Game'}]};throw Error('Launcher failed');};
 const tool=client.tools({releaseGpu:async()=>{released++;},restoreGpu:async()=>{restored++;}}).find(t=>t.definition.function.name==='nexus_launch_game');
 await assert.rejects(tool.run({id:'game:1'}),/Launcher failed/);assert.equal(released,1);assert.equal(restored,1);
 await assert.rejects(tool.run({id:'unknown'}),/Search/);assert.equal(released,1);
});
test('an app shortcut changed during approval cannot launch under the old permission',async()=>{
 let identity='before',opened=false,turns=0;const tools=desktopTools({planner:{},audio:{},apps:{details:()=>({title:'Open Test',detail:'target',permissionIdentity:identity}),open:async()=>{opened=true;}}}).map(t=>({...t,hidden:false}));
 await runAgent({task:'Open Test',extraTools:tools,record:()=>{},approve:async card=>{assert.equal(card.permissionIdentity,'before');identity='after';return true;},infer:async()=>++turns===1?{tool_calls:[{function:{name:'app_open',arguments:{id:'test'}}}]}:{content:'Shortcut changed.'}});assert.equal(opened,false);
});
test('registered Windows apps are discovered and activated only by a catalog ID',async()=>{
 let opened='';const apps=await new DesktopApps({roots:[],packaged:async()=>({apps:[{name:'Store App',aumid:'Example.App_123!App'},{name:'Invalid',aumid:'shell:evil'}]}),openPackaged:async id=>{opened=id;}}).init();
 await apps.discover();const found=apps.list();assert.equal(found.length,1);assert.equal(found[0].name,'Store App');assert.match(apps.details(found[0].id).detail,/Example.App_123!App/);
 await assert.rejects(apps.open('Example.App_123!App'),/not found/);await apps.open(found[0].id);assert.equal(opened,'Example.App_123!App');
});

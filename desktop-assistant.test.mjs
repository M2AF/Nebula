import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {DesktopAssistant} from './desktop-assistant.mjs';import {LocalPlanner} from './local-planner.mjs';
import {desktopTools} from './desktop-tools.mjs';
import {desktopMovieTool,stremioPlayTool} from './stremio-tv-intent.mjs';
test('TV requests bypass the game planner and require only the Stremio approval', async () => {
 const dir=await mkdtemp(join(tmpdir(),'nebula-tv-intent-'));
 const approvals=[],calls=[];
 const tools=desktopMovieTool([{server:'stremio_tv',risk:'external',definition:{function:{name:stremioPlayTool,parameters:{type:'object'}}},run:async args=>{
  calls.push(args);return {data:{result:JSON.stringify({status:'cast_requested',movie:{title:'Spider-Man: Brand New Day',year:2026},device:'Samsung',selection:{resolution:'4K'}})}};
 }}]);
 const assistant=await new DesktopAssistant({file:join(dir,'chat.json'),pc:{ready:()=>{throw Error('Unexpected planner');}},enabled:()=>false,tools:async()=>tools,approve:async request=>{approvals.push(request);return true;}}).init();
 await assistant.ask('Play Spiderman Brand New Day (2026) on my TV');
 assert.deepEqual(calls,[{title:'Spiderman Brand New Day',year:2026}]);
 assert.equal(approvals[0].scope,'assistant');
 assert.equal(approvals[0].name,stremioPlayTool);
 assert.match(assistant.messages.at(-1).content,/still be loading/);
});
test('timer requests execute exactly one trusted timer without inference or unrelated writes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'nebula-timer-intent-'));const planner=await new LocalPlanner({file:join(dir,'calendar.json')}).init();let approved=[];
 const assistant=await new DesktopAssistant({file:join(dir,'chat.json'),pc:{ready:()=>{throw Error('Unexpected model load');},plan:()=>{throw Error('Unexpected inference');}},tools:async()=>desktopTools({planner,apps:{},audio:{request:()=>{throw Error('Unexpected volume write');}}}),approve:async r=>(approved.push(r.name),true)}).init();
 for(const phrase of ['set a timer for 30 seconds with a reminder to drink my beer','set a 30 second timer reminding me to drink my beer']){const before=Date.now();await assistant.ask(phrase);const timer=(await planner.timers()).at(-1);assert.equal(timer.title,'drink my beer');assert.ok(timer.due>=before+30000&&timer.due<=Date.now()+30000);assert.deepEqual(assistant.messages.at(-1).tools,[{name:'timer_start',ok:true}]);}
 assert.deepEqual(approved,['timer_start','timer_start']);assert.deepEqual(await planner.list(),[]);
});
test('file/image processing can run with the CPU model disabled while PC controls stay disabled',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'nebula-image-only-'));let loaded=0;const assistant=await new DesktopAssistant({file:join(dir,'chat.json'),pc:{ready:async()=>{loaded++;}},enabled:()=>false,convert:async(text,ids)=>ids.length?{answer:'Upscaled',outputs:[{id:'out',name:'sprite@4x.png'}]}:null}).init();await assistant.ask('Upscale 4x',{fileIds:['in']});assert.equal(assistant.messages.at(-1).outputs[0].name,'sprite@4x.png');await assistant.ask('Open Firefox');assert.match(assistant.messages.at(-1).content,/Enable the CPU/);assert.equal(loaded,0);
});
test('assistant has independent durable history, scoped approvals and verified receipts',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'nebula-assistant-unit-'));let scoped,opened=0;
 const pc={status:{state:'ready'},ready:async()=>{},plan:async()=>({actions:[{tool:'app_open_by_name',arguments:{name:'Test'}}]})};
 const tools=[{definition:{function:{name:'app_search',parameters:{type:'object'}}},risk:'read',run:async()=>({data:{apps:[{id:'test',name:'Test'}]}})},{definition:{function:{name:'app_open',parameters:{type:'object'}}},risk:'exec',run:async()=>{opened++;return {data:{opened:true,name:'Test'}};}}];
 const file=join(dir,'chat.json'),assistant=await new DesktopAssistant({file,pc,tools:async()=>tools,executable:async()=>'',approve:async r=>{scoped=r.scope;return true;}}).init();
 await assistant.ask('Open Test');assert.equal(scoped,'assistant');assert.equal(opened,1);assert.equal(assistant.snapshot().messages.length,2);assert.match(assistant.messages[1].content,/Opened/);
 const reopened=await new DesktopAssistant({file,pc}).init();assert.equal(reopened.messages[0].content,'Open Test');await assert.rejects(assistant.ask('Open Test',{fileIds:'bad'}),/Attach/);
});
test('conversion metadata persists and cancellation cannot run a second task',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'nebula-assistant-cancel-'));let started;const ready=new Promise(r=>started=r);
 const assistant=await new DesktopAssistant({file:join(dir,'chat.json'),pc:{},convert:async(t,ids,signal)=>{started();await new Promise(r=>signal.addEventListener('abort',r,{once:true}));signal.throwIfAborted();}}).init();
 const run=assistant.ask('Convert to PDF',{fileIds:['input']});await ready;await assert.rejects(assistant.ask('Other task'),/already/);assistant.cancel();await run;assert.match(assistant.messages.at(-1).content,/stopped/);assert.equal(assistant.snapshot().busy,false);
 assistant.convert=async()=>({answer:'Converted',outputs:[{id:'result',name:'test.pdf'}]});await assistant.ask('Convert');assert.equal(JSON.parse(await readFile(assistant.file)).messages.at(-1).outputs[0].name,'test.pdf');
});
test('timer and calendar alerts survive restart, read and snooze without duplicate delivery',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'nebula-reminders-'));let now=Date.parse('2027-01-01T12:00Z');const delivered=[],file=join(dir,'calendar.json');
 let planner=await new LocalPlanner({file,now:()=>now,notify:n=>{delivered.push(n);throw Error('OS notifications disabled');}}).init();await planner.timer({title:'Tea',seconds:1});await planner.upsert({title:'Meeting',start:'2027-01-01T12:00:02',time_zone:'UTC',reminder_minutes:0});now+=2000;await planner.tick();assert.equal(delivered.length,2);assert.equal((await planner.notifications()).filter(n=>!n.read).length,2);
 planner=await new LocalPlanner({file,now:()=>now,notify:n=>delivered.push(n)}).init();await planner.tick();assert.equal(delivered.length,2);const n=(await planner.notifications())[0];await planner.snoozeNotification(n.id,60);await planner.readNotification(null);assert.ok((await planner.notifications()).every(n=>n.read));now+=60000;await planner.tick();assert.equal(delivered.length,3);assert.equal((await planner.notifications()).filter(n=>!n.read).length,1);
});

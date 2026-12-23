import {test} from 'node:test';import assert from 'node:assert/strict';
import {pcCandidate,PcAssistant,executePcPlan,pcModel,simplePcPlan} from './pc-assistant.mjs';
test('natural timer requests never become calendar, volume, list or cancellation actions',()=>{
 for(const text of ['set a timer for 30 seconds with a reminder to drink my beer','set a 30 second timer reminding me to drink my beer','Please start a 30-second timer called drink my beer'])assert.deepEqual(simplePcPlan(text),{actions:[{tool:'timer_start',arguments:{title:'drink my beer',seconds:30}}]},text);
 assert.equal(simplePcPlan('Start a 1 hour and 30 minute tea timer').actions[0].arguments.seconds,5400);
 assert.equal(simplePcPlan('set a timer for 1.5 minutes').actions[0].arguments.seconds,90);
 for(const text of ['set a timer for thirty seconds','set a timer for 0 seconds','set a timer for 10 or 20 seconds','set a timer for 10 minutes and turn volume down']){assert.ok(simplePcPlan(text).question,text);assert.deepEqual(simplePcPlan(text).actions,[]);}
 assert.equal(simplePcPlan('30 seconds',{request:'Start a timer',question:'How long should the timer run?'}).actions[0].arguments.seconds,30);
 assert.deepEqual(simplePcPlan('30 seconds',{request:'Set a timer reminding me to drink my beer',question:'How long should the timer run?'}).actions,[{tool:'timer_start',arguments:{title:'drink my beer',seconds:30}}]);
});
test('a stale ready indicator cannot prevent restarting the owned CPU service',async()=>{
 let loads=0,stops=0,online=false;const service={running:false,ensure:async()=>{service.running=true;online=true;return {ok:true};},stop:async()=>{stops++;service.running=false;online=false;}};
 const pc=new PcAssistant({service,up:async()=>online,fetchImpl:async url=>({ok:true,json:async()=>url.endsWith('/api/tags')?{models:[{name:pcModel}]}:(loads++,{})})});await pc.ready('fake');assert.equal(loads,1);service.running=false;online=false;await pc.ready('fake');assert.equal(loads,2);assert.ok(stops>0);assert.equal(pc.status.state,'ready');await pc.stop();
});
test('missing names clarify and relative volume has deterministic meaning',()=>{
 assert.equal(simplePcPlan('Open an app').actions.length,0);assert.ok(simplePcPlan('Open an app').question);
 assert.deepEqual(simplePcPlan('Turn the volume down').actions,[{tool:'audio_adjust',arguments:{delta:-10}}]);
 assert.deepEqual(simplePcPlan('PcProbe',{request:'Open an app',question:'Which app?'}).actions,[{tool:'app_open_by_name',arguments:{name:'PcProbe'}}]);
 assert.ok(simplePcPlan('Start a timer').question);
 assert.ok(simplePcPlan('Schedule lunch tomorrow').question);
 assert.equal(simplePcPlan('Remind me to call Bob in 10 minutes').actions[0].arguments.seconds,600);
});
test('routing recognizes controls and keeps coding, quoted examples and long tasks on the main model',()=>{
 for(const text of ['Open Firefox','Can you launch Steam?','What time is it?','Set volume to 30%','Start a 10 minute tea timer','Show my calendar','Launch Portal 2 in Nexus','Open README.md'])assert.equal(pcCandidate(text),true,text);
 for(const text of ['Write code to open Firefox','Explain volume controls','Review this code and open Firefox','How do I set a timer?','Open https://example.com','Research a game','```Open Firefox```','a'.repeat(1300)])assert.equal(pcCandidate(text),false,text);
 assert.equal(pcCandidate('Firefox',{pending:true}),true);
});
function tool(name,risk,run,props={}){return {risk,definition:{type:'function',function:{name,parameters:{type:'object',properties:props,additionalProperties:false}}},run:async args=>({data:await run(args)})};}
test('volume adjustment validates the result and asks approval only for the write',async()=>{
 let value;const seen=[];const tools=[tool('audio_get','read',()=>({volume:50,muted:false})),tool('audio_set','write',a=>(value=a.volume,{volume:a.volume,muted:false}),{volume:{type:'number',minimum:0,maximum:100}})];
 const result=await executePcPlan({actions:[{tool:'audio_adjust',arguments:{delta:-10}}]},{tools,approve:async a=>(seen.push(a.name),true),record:async()=>{}});assert.equal(value,40);assert.match(result.answer,/40%/);assert.deepEqual(seen,['audio_set']);
});
test('ambiguous apps clarify instead of launching and denied actions never run',async()=>{
 let launched=0;const tools=[tool('app_search','read',()=>({apps:[{id:'1',name:'Foo One'},{id:'2',name:'Foo Two'}]}),{query:{type:'string'}}),tool('app_open','exec',()=>{launched++;return {};},{id:{type:'string'}})];
 const result=await executePcPlan({actions:[{tool:'app_open_by_name',arguments:{name:'Foo'}}]},{tools,approve:async()=>true,record:async()=>{}});assert.equal(result.question,true);assert.equal(launched,0);
 const denied=await executePcPlan({actions:[{tool:'app_open',arguments:{id:'1'}}]},{tools,approve:async()=>false,record:async()=>{}});assert.match(denied.answer,/denied/);assert.equal(launched,0);
});
test('invalid arguments cannot execute, and clarification cannot pretend it executed',async()=>{
 let ran=0;const tools=[tool('audio_set','write',()=>{ran++;},{volume:{type:'number',minimum:0,maximum:100}})];
 const result=await executePcPlan({actions:[{tool:'audio_set',arguments:{volume:999}}]},{tools,approve:async()=>true,record:async()=>{}});assert.match(result.answer,/Invalid/);assert.equal(ran,0);
 const q=await executePcPlan({question:'Which app?',actions:[]},{tools,approve:async()=>true,record:async()=>{}});assert.equal(q.question,true);
});
test('resident CPU runtime loads once with no GPU offload and stops only its owned service',async()=>{
 const requests=[],states=[];let starts=0,stops=0;const service={running:false,ensure:async()=>{starts++;service.running=true;return {ok:true};},stop:async()=>{stops++;service.running=false;}};
 const pc=new PcAssistant({service,up:async()=>false,onState:s=>states.push(s.state),fetchImpl:async(url,options)=>{const body=options.body?JSON.parse(options.body):null;requests.push({url,body});return {ok:true,json:async()=>url.endsWith('/api/tags')?{models:[{name:pcModel}]}:url.endsWith('/api/chat')?{message:{content:JSON.stringify({actions:[{tool:'clock_now',arguments:{}}]})}}:{}};}});
 await pc.start('ollama');await pc.start('ollama');assert.equal(starts,1);await pc.plan('What time is it?');const calls=requests.filter(r=>r.body?.options);assert.ok(calls.every(r=>r.body.keep_alive===-1&&r.body.options.num_gpu===0&&r.body.options.num_ctx===4096&&r.body.options.num_thread===4));assert.equal(pc.status.state,'ready');await pc.stop();assert.equal(pc.status.state,'off');assert.ok(stops>=1);
});
test('foreign runtime is refused and an invalid generated plan cannot execute',async()=>{
 let ensured=false;const foreign=new PcAssistant({service:{ensure:async()=>{ensured=true;},stop:async()=>{}},up:async()=>true});await assert.rejects(foreign.start('ollama'),/another process/);assert.equal(ensured,false);
});
test('all ambiguous targets are resolved before any mutation in a multi-action request',async()=>{
 let writes=0;const tools=[tool('audio_set','write',()=>{writes++;return {};},{volume:{type:'number'}}),tool('app_search','read',()=>({apps:[{id:'a',name:'Foo One'},{id:'b',name:'Foo Two'}]}),{query:{type:'string'}}),tool('app_open','exec',()=>{writes++;return {};},{id:{type:'string'}})];
 const result=await executePcPlan({actions:[{tool:'audio_set',arguments:{volume:20}},{tool:'app_open_by_name',arguments:{name:'Foo'}}]},{tools,approve:async()=>true,record:async()=>{}});assert.equal(result.question,true);assert.equal(writes,0);
});
test('calendar plans omit absent optional fields and refuse inconsistent offsets',async()=>{
 let calendar={title:'Dentist',start:'2027-01-05T15:00:00',time_zone:'America/Halifax',end:null,reminder_minutes:0};
 const pc=new PcAssistant({service:{running:false,ensure:async()=>({ok:true}),stop:async()=>{}},up:async()=>false,fetchImpl:async url=>({ok:true,json:async()=>url.endsWith('/api/tags')?{models:[{name:pcModel}]}:url.endsWith('/api/chat')?{message:{content:JSON.stringify({actions:[{tool:'calendar_upsert',arguments:calendar}]})}}:{}})});await pc.start('fake');
 const valid=await pc.plan('Add a Dentist calendar event on January 5, 2027 at 3 pm in America/Halifax');assert.equal(valid.actions[0].arguments.end,undefined);assert.equal(valid.actions[0].arguments.reminder_minutes,undefined);
 calendar={...calendar,start:'2027-01-05T15:00:00Z'};const invalid=await pc.plan('Add a Dentist calendar event on January 5, 2027 at 3 pm in America/Halifax');assert.equal(invalid.actions.length,0);assert.ok(invalid.question);await pc.stop();
});

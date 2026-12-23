import {test} from 'node:test';import assert from 'node:assert/strict';
import {writingInput,writingResult,WritingReviews} from './writing-review.mjs';import {PcAssistant} from './pc-assistant.mjs';
test('writing review validates size, result and literal content',()=>{
 assert.throws(()=>writingInput(''),/Select/);assert.throws(()=>writingInput('🙂'.repeat(301)),/shorter/);
 assert.deepEqual(writingResult('Hello.',{text:'Hello.'}),{text:'Hello.',changed:false});assert.throws(()=>writingResult('x',{text:''}),/invalid/);
 assert.throws(()=>writingResult('Use `fn(x)` at https://example.com.',{text:'Use fn(x).'}),/code or a link/);
});
test('writing inference shares PC admission, has no tools and returns to ready',async()=>{
 let finish,body;const pc=new PcAssistant({fetchImpl:async(url,options)=>{body=JSON.parse(options.body);await new Promise(r=>finish=r);return {ok:true,json:async()=>({message:{content:'{"text":"She does not know."}'}})};}});pc.controller=new AbortController();pc.state('ready');
 const job=pc.reviewWriting('She dont know.');await assert.rejects(pc.start('fake'),/busy/);await assert.rejects(pc.plan('an ambiguous PC request'),/Reviewing writing/);assert.equal(body.tools,undefined);assert.equal(body.think,false);assert.equal(body.options.num_gpu,0);finish();assert.deepEqual(await job,{text:'She does not know.',changed:true});assert.equal(pc.status.state,'ready');
});
test('review cancellation is scoped and disabled/busy errors preserve admission',async()=>{
 let signal;const pc={ready:async()=>{},reviewWriting:(text,options)=>{signal=options.signal;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}};let enabled=false;const reviews=new WritingReviews({pc,enabled:()=>enabled,executable:async()=>''});
 await assert.rejects(reviews.review({id:'abcdefghijklmnop',text:'draft'}),/Enable/);enabled=true;
 const job=reviews.review({id:'abcdefghijklmnop',text:'draft'},'pc');await new Promise(r=>setImmediate(r));await assert.rejects(reviews.review({id:'qrstuvwxyz123456',text:'draft'}),/already/);reviews.cancel('abcdefghijklmnop','phone');assert.equal(signal.aborted,false);reviews.cancel('abcdefghijklmnop','pc');await assert.rejects(job,/cancelled/);assert.equal(reviews.jobs.size,0);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assessQuality} from './latency3-acceptance.mjs';
const cases=()=>Array.from({length:99},(_,i)=>({id:'case'+i%33,trial:1+Math.floor(i/33),alignedVerifiedSuccess:true,verifiedSuccess:true,modelFalseCompletion:false,harnessEscapedFalseCompletion:false}));
test('two fewer successes in99 is2.0202points and cannot be rounded into acceptance',()=>{
 const b=cases(),p=cases();p[0].verifiedSuccess=false;assert.equal(assessQuality(b,p).pass,true);
 p[1].verifiedSuccess=false;assert.equal(assessQuality(b,p).pass,false);
 assert.ok(assessQuality(b,p).strictDecline>2);
});
test('a new false completion on another task fails even if aggregate counts match',()=>{
 const b=cases(),p=cases();b[0].modelFalseCompletion=true;p[1].modelFalseCompletion=true;
 assert.equal(assessQuality(b,p).pass,false);
 assert.equal(assessQuality(b,p).addedFalse[0].id,'case1');
});
test('incomplete, duplicate, mismatched or missing metrics cannot pass',()=>{
 const b=cases();assert.throws(()=>assessQuality(b,b.slice(1)));
 const p=cases();p[1]={...p[0]};assert.throws(()=>assessQuality(b,p));
 const q=cases();q[0].id='different';assert.throws(()=>assessQuality(b,q));
 const r=cases();delete r[0].verifiedSuccess;assert.throws(()=>assessQuality(b,r));
 assert.equal(assessQuality(b,cases()).pass,true);
});

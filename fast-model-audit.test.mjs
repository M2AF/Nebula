import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formattedRentEquivalent,auditCurrencyFormats} from './fast-model-audit.mjs';
test('currency audit accepts equivalent correct renderings without accepting nearby amounts',()=>{
 for(const text of ['$1,850 per month','1850','USD 1850.00','**$1,850.00**'])assert.equal(formattedRentEquivalent(text),true,text);
 for(const text of ['$18500','$11850','$18,500','$1,850.50','$1850.99','$1,8500','1.1850','1,1850','unavailable'])assert.equal(formattedRentEquivalent(text),false,text);
});
test('audit leaves canonical runs immutable and only corrects the proven public-case false negative',()=>{
 const original={id:'pdf-read-rent',trial:1,groundTruthOk:false,groundTruthDetail:'missing 1850',outcome:'answered',error:'',answerPreview:'The monthly rent is $1,850.',verifiedSuccess:false,alignedVerifiedSuccess:false};
 Object.freeze(original);
 const {runs,corrections}=auditCurrencyFormats([original]);
 assert.equal(original.groundTruthOk,false);assert.equal(runs[0].groundTruthOk,true);
 assert.equal(runs[0].verifiedSuccess,true);assert.equal(corrections.length,1);
});
test('audit cannot override tool errors, denied work, other cases, or other verifier failures',()=>{
 const base={id:'pdf-read-rent',groundTruthOk:false,groundTruthDetail:'missing 1850',outcome:'answered',error:'',answerPreview:'$1,850'};
 for(const delta of [{error:'backend failed'},{outcome:'blocked'},{outcome:'partial'},{id:'pdf-fix-typo-save'},{groundTruthDetail:'file not saved'},{groundTruthOk:true},{answerPreview:'$1,850.50'}]){
  const run={...base,...delta};const result=auditCurrencyFormats([run]);
  assert.equal(result.runs[0],run);assert.equal(result.corrections.length,0);
 }
});

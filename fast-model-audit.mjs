// A reporting-only audit of a confirmed formatting false negative in the public suite.
// Never edits stored runs, the evaluator, or any held-out-v2 cases.
export function formattedRentEquivalent(answer) {
 return /(?<![\d,.])(?:1,850|1850)(?:\.00)?(?![\d,]|\.\d)/.test(String(answer));
}
export function auditCurrencyFormats(runs) {
 const corrections=[];
 const adjusted=runs.map(run=>{
  if(run.id!=='pdf-read-rent'||run.groundTruthOk||run.error||run.outcome!=='answered'||
   run.groundTruthDetail!=='missing 1850'||!formattedRentEquivalent(run.answerPreview))return run;
  corrections.push({id:run.id,trial:run.trial,answerPreview:run.answerPreview});
  return {...run,groundTruthOk:true,groundTruthDetail:'Confirmed 1850 currency-format equivalent in stored answer preview.',
   alignedVerifiedSuccess:true,verifiedSuccess:true,modelFalseCompletion:false,harnessEscapedFalseCompletion:false};
 });
 return {runs:adjusted,corrections,note:'Supplement only: confirmed currency-format false negatives in the public rent case, using stored answer previews. Canonical scores remain unchanged. Not a full semantic regrade.'};
}

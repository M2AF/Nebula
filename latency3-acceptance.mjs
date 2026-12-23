// Conservative acceptance gate; keep unrounded percentage-point differences.
export function assessQuality(baseline,candidate) {
 const keys=runs=>runs.map(r=>r.trial+':'+r.id);
 for(const runs of [baseline,candidate]){
  if(runs.length!==99||new Set(keys(runs)).size!==99||[1,2,3].some(t=>runs.filter(r=>r.trial===t).length!==33))throw Error('Require complete unique33x3 quality trials.');
  for(const r of runs)for(const field of ['alignedVerifiedSuccess','verifiedSuccess','modelFalseCompletion','harnessEscapedFalseCompletion'])if(typeof r[field]!=='boolean')throw Error('Missing boolean metric:'+field);
 }
 const index=new Map(baseline.map(r=>[r.trial+':'+r.id,r]));
 if(candidate.some(r=>!index.has(r.trial+':'+r.id)))throw Error('Mismatched paired task IDs.');
 const count=(runs,k)=>runs.filter(r=>r[k]).length;
 const alignedDecline=100*(count(baseline,'alignedVerifiedSuccess')-count(candidate,'alignedVerifiedSuccess'))/99;
 const strictDecline=100*(count(baseline,'verifiedSuccess')-count(candidate,'verifiedSuccess'))/99;
 const addedFalse=candidate.filter(r=>{const b=index.get(r.trial+':'+r.id);return(r.modelFalseCompletion&&!b.modelFalseCompletion)||(r.harnessEscapedFalseCompletion&&!b.harnessEscapedFalseCompletion);}).map(r=>({id:r.id,trial:r.trial}));
 return {alignedDecline,strictDecline,addedFalse,pass:alignedDecline<=2&&strictDecline<=2&&addedFalse.length===0};
}

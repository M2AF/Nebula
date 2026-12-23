// Aggregate only completed, identical-protocol cohorts. No inference or defaults changes.
import {readdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {checkDir} from './check-output.mjs';
import {summarizeRuns,stats} from './evals/representative-runner.mjs';
import {memorySamples,parseBackendMemory} from './fast-model-memory.mjs';
import {auditCurrencyFormats} from './fast-model-audit.mjs';
const root=checkDir('fast-model'),groups=new Map(),incomplete=[];
for(const name of await readdir(root)){
 if(!name.endsWith('-suite.json'))continue;
 const value=JSON.parse(await readFile(join(root,name),'utf8'));
 if(value.incomplete || !Object.hasOwn(value,'finalMemory') || !Array.isArray(value.resident) || value.runs?.length!==33*value.trials){incomplete.push({name,runs:value.runs?.length,error:value.error});continue}
 const key=JSON.stringify([value.model,value.numCtx,value.phase,value.heldOutSha256]);
 if(!groups.has(key))groups.set(key,[]);
 groups.get(key).push({...value,file:name});
}
const phaseHashes=new Map();
for(const cohorts of groups.values())for(const c of cohorts){
 const hash=JSON.stringify(c.sourceHashes),prior=phaseHashes.get(c.phase);
 if(prior&&prior!==hash)throw Error('Code drift between models in phase '+c.phase);
 phaseHashes.set(c.phase,hash);
}
const aggregate=[];
for(const cohorts of groups.values()){
 const first=cohorts[0],runs=cohorts.flatMap(c=>c.runs),trialIds=runs.map(r=>r.trial+':'+r.id);
 if(new Set(trialIds).size!==trialIds.length)throw Error('Duplicate task/trial: '+first.model);
 const sameCode=cohorts.every(c=>JSON.stringify(c.sourceHashes)===JSON.stringify(first.sourceHashes));
 const sameRuntime=cohorts.every(c=>JSON.stringify(c.environment)===JSON.stringify(first.environment)&&JSON.stringify(c.settings)===JSON.stringify(first.settings)&&JSON.stringify(c.server)===JSON.stringify(first.server));
 if(!sameRuntime)throw Error('Runtime protocol drift within model phase: '+first.model);
 if(!sameCode)throw Error('Code drift within model phase: '+first.model);
 const perTrial=[...new Set(runs.map(r=>r.trial))].sort().map(trial=>{
  const items=runs.filter(r=>r.trial===trial),calls=items.reduce((s,r)=>s+r.toolCalls,0),repeats=items.reduce((s,r)=>s+r.unproductiveRepeats,0);
  return {trial,n:items.length,groundTruth:items.filter(r=>r.groundTruthOk).length,
   aligned:items.filter(r=>r.alignedVerifiedSuccess).length,strict:items.filter(r=>r.verifiedSuccess).length,
   calls,repeats,repeatPct:calls?100*repeats/calls:0};
 });
 const memory=[];
 for(const c of cohorts){
  const logName=c.file.replace(/-t(\d+)n\d+-suite\.json$/, '-t$1-suite-server-error.log');
  let native;try{native=parseBackendMemory(await readFile(join(root,logName),'utf8'))}catch{native=null}
  memory.push({file:c.file,windows:memorySamples(c.baselineMemory,c.finalMemory,c.hardware?.gpu?.vram),native});
 }
 const currencyAudit=auditCurrencyFormats(runs);
 const vram=cohorts.flatMap(c=>[...(c.coldLoad?.models||[]),...(c.allocationSamples||[]).flatMap(s=>s.models)].filter(m=>m.name===first.model).map(m=>m.size_vram));
 aggregate.push({model:first.model,numCtx:first.numCtx,phase:first.phase,completeThreeTrials:perTrial.length===3&&perTrial.every(t=>t.n===33),
  everyTrialUnderFive:perTrial.length===3&&perTrial.every(t=>t.repeatPct<5),perTrial,summary:summarizeRuns(runs),auditedCurrencySummary:summarizeRuns(currencyAudit.runs),currencyFormatCorrections:currencyAudit.corrections,currencyAuditNote:currencyAudit.note,
  coldBackendLoadMs:stats(cohorts.map(c=>c.coldLoad?.backendLoadMs)),coldWallLoadMs:stats(cohorts.map(c=>c.coldLoad?.wallMs)),
  apiReportedVramBytes:stats(vram),apiVramWarning:'ROCm /api/ps substantially underreports allocation; use Windows and native observations.',memory,files:cohorts.map(c=>c.file),sourceHashes:first.sourceHashes,heldOutSha256:first.heldOutSha256});
}
const report={created:new Date().toISOString(),aggregate,incomplete};
await writeFile(join(root,'aggregate.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));

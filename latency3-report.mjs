import {readdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {checkDir} from './check-output.mjs';
import {stats,summarizeRuns} from './evals/representative-runner.mjs';
import {assessQuality} from './latency3-acceptance.mjs';
const root=checkDir('latency3'),groups=new Map(),quality=new Map(),partial=[];
for(const name of await readdir(root)){
 if(/^app-latency-(old|defaults|optins)-(smart|fast)-t[123]\.json$/.test(name)){
  const r=JSON.parse(await readFile(join(root,name),'utf8')),m=name.match(/^app-latency-(old|defaults|optins)-(smart|fast)-t([123])/);
  if(r.runs.length!==10){partial.push(name);continue;}
  const key=m[1]+'/'+m[2];if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push({trial:Number(m[3]),...r});
 }
 if(/^quality-(baseline|pair)-fast-t[123]\.json$/.test(name)){
  const r=JSON.parse(await readFile(join(root,name),'utf8'));
  if(r.incomplete||r.runs.length!==33){partial.push(name);continue;}
  if(!quality.has(r.condition))quality.set(r.condition,[]);quality.get(r.condition).push(r);
 }
}
const latency=[];
for(const [key,cohorts]of groups){
 const all=cohorts.flatMap(c=>c.runs);
 for(const thermalState of ['cold','warm']){
  const runs=all.filter(r=>r.thermalState===thermalState);
  latency.push({condition:key,state:thermalState,n:runs.length,trials:cohorts.map(c=>c.trial),correct:runs.filter(r=>r.correct).length,firstAnswerTokenMs:stats(runs.map(r=>r.firstTokenMs)),fullReplyMs:stats(runs.map(r=>r.wallMs)),firstAnyTokenMs:stats(runs.map(r=>Math.min(...r.requests.filter(q=>q.firstDeltaMs!==null).map(q=>(q.requestFromSubmitMs||0)+q.firstDeltaMs)))),missingVisibleToken:runs.filter(r=>r.firstTokenMs==null).length});
 }
}
const qualitySummary=[...quality].map(([condition,cohorts])=>({condition,trials:cohorts.length,summary:summarizeRuns(cohorts.flatMap(c=>c.runs))}));
let gate=null;
if(quality.get('baseline')?.length===3&&quality.get('pair')?.length===3){
 const base=quality.get('baseline').flatMap(c=>c.runs),pair=quality.get('pair').flatMap(c=>c.runs);
 gate=assessQuality(base,pair);
}
const paired=[];
for(const role of ['smart','fast'])for(const condition of ['defaults','optins'])for(const state of ['cold','warm']){
 const baseline=groups.get('old/'+role)||[],candidate=groups.get(condition+'/'+role)||[];
 const before=new Map(baseline.flatMap(c=>c.runs.map(r=>[c.trial+':'+r.trial,{...r,cohort:c.trial}])));
 const matches=candidate.flatMap(c=>c.runs.filter(r=>r.thermalState===state).map(r=>({before:before.get(c.trial+':'+r.trial),after:r,trial:c.trial}))).filter(p=>p.before);
 if(!matches.length)continue;
 if(matches.some(p=>p.before.prompt!==p.after.prompt||p.before.thermalState!==p.after.thermalState))throw Error('Mismatched paired stimulus');
 const metric=key=>{
  const b=stats(matches.map(p=>p.before[key])),a=stats(matches.map(p=>p.after[key]));
  return {baseline:b,candidate:a,medianReductionPct:100*(1-a.median/b.median),p75ReductionPct:100*(1-a.p75/b.p75),pairedReductionPct:stats(matches.map(p=>100*(1-p.after[key]/p.before[key])))};
 };
 paired.push({role,condition,state,n:matches.length,trials:[...new Set(matches.map(p=>p.trial))],firstAnswerToken:metric('firstTokenMs'),fullReply:metric('wallMs')});
}
const qualityByTrial=[...quality].flatMap(([condition,cohorts])=>cohorts.map(c=>({condition,trial:c.trial,summary:summarizeRuns(c.runs)})));
const answerFailures=[...groups].flatMap(([condition,cohorts])=>cohorts.flatMap(c=>c.runs.filter(r=>!r.correct).map(r=>({condition,trial:c.trial,id:r.id,answer:r.answer}))));
const report={created:new Date().toISOString(),latency,paired,quality:qualitySummary,qualityByTrial,gate,answerFailures,partial};
await writeFile(join(root,'summary.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));

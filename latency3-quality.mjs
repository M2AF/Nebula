import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {normalizeSettings} from './ollama.mjs';
import {runOneTask,summarizeRuns} from './evals/representative-runner.mjs';
import {REPRESENTATIVE_TASKS,heldOutDigest} from './evals/representative-suite.mjs';
const pair=process.env.LATENCY3_CONDITION==='pair',trial=Number(process.env.LATENCY3_TRIAL),host='http://127.0.0.1:11459';
const settings=normalizeSettings({model:'gemma4:e4b-it-q4_K_M',numCtx:pair?16384:65536,numGpu:pair?8:999});
const runs=[],residency=[],file=join(process.env.LATENCY3_ROOT,process.env.LATENCY3_LABEL+'.json');
async function ps(){return(await(await fetch(host+'/api/ps')).json()).models||[];}
async function save(incomplete=false){await writeFile(file,JSON.stringify({source:'ce6ac9d',profile:'app',condition:pair?'pair':'baseline',trial,settings,heldOutSha256:heldOutDigest(),runs,residency,summary:summarizeRuns(runs),incomplete},null,2));}
try{
 for(const task of REPRESENTATIVE_TASKS){
  runs.push(await runOneTask({task,trial,host,settings}));
  const models=await ps();residency.push({id:task.id,models});
  if(pair && (!models.some(m=>m.name==='gemma4:12b'&&m.context_length===65536)||!models.some(m=>m.name===settings.model&&m.context_length===16384)))throw Error('Pair residency or context lost.');
  await save(true);const r=runs.at(-1);console.log(JSON.stringify({id:r.id,trial,gt:r.groundTruthOk,verified:r.verifiedSuccess,aligned:r.alignedVerifiedSuccess,repeat:r.unproductiveRepeats,ms:r.wallMs}));
 }
 await save(false);
}catch(e){await save(true);throw e;}

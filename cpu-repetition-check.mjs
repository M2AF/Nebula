// Reproducible CPU-only representative comparison. Requires an already-owned,
// private Ollama endpoint; never starts/stops services or uses the GPU.
import { parseArgs } from 'node:util';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { checkDir } from './check-output.mjs';
import { runOneTask, summarizeRuns } from './evals/representative-runner.mjs';
import { REPRESENTATIVE_TASKS, heldOutDigest } from './evals/representative-suite.mjs';
import { normalizeSettings } from './ollama.mjs';
const {values}=parseArgs({options:{url:{type:'string'},label:{type:'string',default:'candidate'},
 trials:{type:'string',default:'3'},help:{type:'boolean'}}});
if(values.help){
 console.log('node cpu-repetition-check.mjs --url http://127.0.0.1:PRIVATE_PORT --label before|after --trials 3');
 console.log('qwen3.5:2b-q4_K_M; context8192; GPU0; threads4; temperature0; think=false; maxSteps12; numPredict1024.');
}else{
 const endpoint=new URL(values.url||'http://invalid');
 if(!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname) ||
  ['','11434','8188','8888','4317'].includes(endpoint.port) || endpoint.protocol!=='http:' ||
  endpoint.pathname!=='/' || endpoint.username || endpoint.password)throw Error('Use an explicit private loopback Ollama endpoint, not a live service.');
 const trials=Number(values.trials);
 if(!Number.isSafeInteger(trials)||trials<1)throw Error('Trials must be a positive integer.');
 if(!/^[a-z0-9_-]{1,50}$/i.test(values.label))throw Error('Label must be a simple filename label.');
 const settings=normalizeSettings({model:'qwen3.5:2b-q4_K_M',numCtx:8192,numGpu:0,numThread:4,
  temperature:0,think:false,maxSteps:12,numPredict:1024});
 const sourceHashes={};
 for(const name of ['agent.mjs','workspace-tools.mjs','word-agent-tools.mjs','evals/representative-suite.mjs','evals/representative-runner.mjs']){
  sourceHashes[name]=createHash('sha256').update(await readFile(new URL(name,import.meta.url))).digest('hex');
 }
 const metadata={schema:1,started:new Date().toISOString(),host:endpoint.origin,settings,trials,
  heldOutSha256:heldOutDigest(),node:process.version,sourceHashes};
 const output=join(checkDir('cpu-repetition'),values.label+'.json'),runs=[];
 for(let trial=1;trial<=trials;trial++)for(const task of REPRESENTATIVE_TASKS){
  const result=await runOneTask({task,trial,host:endpoint.origin,settings});
  runs.push(result);
  await writeFile(output,JSON.stringify({...metadata,runs,summary:summarizeRuns(runs)},null,2));
  console.log(trial+' '+task.id+' gt='+result.groundTruthOk+' repeats='+result.unproductiveRepeats);
 }
 const summary=summarizeRuns(runs);
 console.log(JSON.stringify({groundTruth:summary.groundTruthOk+'/'+runs.length,
  repetitions:summary.repetitions,report:output}));
}

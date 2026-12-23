import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {checkDir} from './check-output.mjs';
const host='http://127.0.0.1:11459',root=checkDir('latency2'),results=[],start=Date.now();
async function api(path,body){const r=await fetch(host+path,{...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(180000)});const data=await r.json();if(!r.ok||data.error)throw Error(JSON.stringify(data));return data;}
const options={num_ctx:65536,num_gpu:999};
try{
 const initial=await api('/api/ps');if(initial.models.length)throw Error('Private server not empty.');
 const at=Date.now();await api('/api/generate',{model:'gemma4:12b',stream:false,keep_alive:'30m',options});
 const loadMs=Date.now()-at;console.log(JSON.stringify({loadMs,resident:await api('/api/ps')}));
 const steady=Date.now();
 for(let i=0;i<7;i++){
  const t=Date.now(),r=await api('/api/chat',{model:'gemma4:12b',stream:false,think:false,keep_alive:'30m',options:{...options,temperature:0,num_predict:8},messages:[{role:'user',content:'Reply with OK.'}]});
  results.push({i,at:new Date().toISOString(),wallMs:Date.now()-t,answer:r.message?.content,resident:await api('/api/ps')});
  await writeFile(join(root,'stability.json'),JSON.stringify({loadMs,elapsedMs:Date.now()-start,results},null,2));console.log(JSON.stringify(results.at(-1)));
  if(i<6)await new Promise(resolve=>setTimeout(resolve,30000));
 }
 console.log('PASS single-model stability probes across '+Math.round((Date.now()-steady)/1000)+'seconds; display stutter still requires user observation.');
}catch(e){await writeFile(join(root,'STOP-GPU'),String(e.stack||e));throw e;}

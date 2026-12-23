import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const host='http://127.0.0.1:11459',root=process.env.LATENCY3_ROOT;
const model=process.env.LATENCY3_MODEL,ctx=Number(process.env.LATENCY3_CONTEXT),gpu=Number(process.env.LATENCY3_GPU);
async function request(path,body){const r=await fetch(host+path,{...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(180000)});const d=await r.json();if(!r.ok||d.error)throw Error(JSON.stringify(d));return d;}
const samples=[],started=Date.now();
try{
 const load=Date.now();await request('/api/generate',{model,stream:false,keep_alive:'30m',options:{num_ctx:ctx,num_gpu:gpu}});
 const coldLoadMs=Date.now()-load;
 const n=process.env.LATENCY3_FULL_GATE==='1'?7:2;
 for(let i=0;i<n;i++){
  const at=Date.now(),r=await request('/api/chat',{model,stream:false,think:false,keep_alive:'30m',options:{num_ctx:ctx,num_gpu:gpu,num_predict:8,temperature:0},messages:[{role:'user',content:'Reply with OK.'}]});
  if(!/OK/i.test(r.message?.content||''))throw Error('Gate reply failed.');
  samples.push({at:new Date().toISOString(),wallMs:Date.now()-at,resident:(await request('/api/ps')).models});
  await writeFile(join(root,process.env.LATENCY3_LABEL+'-gate.json'),JSON.stringify({coldLoadMs,samples,elapsedMs:Date.now()-started},null,2));
  if(i+1<n)await new Promise(r=>setTimeout(r,n===7?30000:3000));
 }
 console.log('STABILITY PASS '+model+' ctx'+ctx+' coldLoadMs='+coldLoadMs);
}catch(e){await writeFile(join(root,'STOP-GPU'),String(e.stack||e));throw e;}

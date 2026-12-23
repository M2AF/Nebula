import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QualityRuntime } from './quality-runtime.mjs';
import { modelSampling, modelThinking, preserveThinking, qualityHost } from './model-profiles.mjs';
import { chatSettings, normalizeSettings, streamChat } from './ollama.mjs';
import { runAgent } from './agent.mjs';
import { registerSetup } from './desktop-setup.mjs';
import { ollamaHost,setOllamaHost } from './ollama-host.mjs';
import { tmpdir } from 'node:os';

test('quality and CPU fallback have independent context, output and placement', () => {
  const base = normalizeSettings({ qualityMode: true, useCpuModel: true, cpuContext: 8192, qwenContext: 65536 });
  const quality = chatSettings(base);
  assert.equal(quality.host, qualityHost); assert.equal(quality.numCtx, 65536);
  assert.equal(quality.numPredict, 16384); assert.equal(quality.cpuOnly, false); assert.equal(quality.numGpu, 999);
  assert.equal(chatSettings({...base,cpuModel:'qwen3.5:27b-q4_K_M'}).numGpu,null,'large dense models need automatic GPU/RAM placement');
  const cpu = chatSettings({ ...base, qualityMode: false });
  assert.equal(cpu.cpuOnly, true); assert.equal(cpu.numCtx, 8192); assert.equal(cpu.numGpu, 0);
  const remote = chatSettings({ ...base, useCpuModel: false, ollamaUrl: 'https://example.test' });
  assert.notEqual(remote.host, qualityHost);
});
test('author sampling and reasoning settings reach the Ollama wire', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push(JSON.parse(init.body)); return new Response('{"done":true,"message":{"content":"410"}}\n'); };
  try {
    for (const [model, think] of [['qwen4:35b-a3b-q4_K_M',true],['qwen4-quality:ud-q4_k_xl',false],['gemma4:12b',true]])
      await streamChat({ messages: [], settings: { model, think, numCtx:65536, numPredict:16384 } });
    assert.equal(calls[0].think, 'high'); assert.equal(calls[0].options.draft_num_predict,2);
    assert.equal(calls[0].options.temperature,1); assert.equal(calls[0].options.top_p,.95);
    assert.equal(calls[1].think,false); assert.equal(calls[1].options.temperature,.7);
    assert.equal(calls[1].options.presence_penalty,1.5); assert.equal(calls[1].options.top_p,.8);
    assert.equal(calls[2].options.top_k,64);
    assert.equal(modelThinking({ model:'qwen4:35b',qwenReasoningEffort:'xhigh' }),'xhigh');
    assert.equal(modelThinking({ model:'qwen4:35b',qwenReasoningEffort:'medium' }),'high');
    assert.equal(modelThinking({ model:'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL' }),'xhigh');
    assert.equal(modelThinking({ model:'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL',qwenReasoningEffort:'medium' }),'medium');
    assert.equal(modelThinking({ model:'C:\\Users\\user\\.ollama\\models\\Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL',qwenReasoningEffort:'low' }),'low');
    assert.equal(modelThinking({ model:'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL',think:false }),false);
    assert.deepEqual(modelSampling({ model:'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL' }),{ temperature:1,top_p:0.95,top_k:64 });
    assert.deepEqual(preserveThinking('unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL',{ thinking:'step' }),{ thinking:'step' });
    assert.equal(modelSampling({ model:'gemma4:12b',temperature:0 }).temperature,0);
  } finally { globalThis.fetch = original; }
});
test('picker uses the managed runtime policy for quality Qwen and guards imported tags on old ordinary servers',async()=>{
  const oldFetch=globalThis.fetch,oldHost=ollamaHost();setOllamaHost('http://127.0.0.1:11434');
  const tag='qwen4-quality:ud-q4_k_xl';
  globalThis.fetch=async url=>new Response(JSON.stringify(String(url).endsWith('/api/version')?{version:'0.40.13'}:
    {models:[tag,'gemma4:e4b-it-q4_K_M'].map(name=>({name}))}));
  try {
    for(const qualityMode of [false,true]) {
      const handlers=new Map(),state={settings:normalizeSettings({qualityMode})};
      registerSetup({handle:(name,fn)=>handlers.set(name,fn),send:()=>{},getState:()=>state,save:async()=>{},runtimeDir:tmpdir(),
        readHardware:async()=>({gpu:{name:'test',vram:16*2**30},ram:32*2**30}),ollamaExecutable:async()=>null,
        ollamaUp:async()=>true,comfyUp:async()=>false});
      const select=()=>handlers.get('setup-install')('models',{smart:tag,fast:'gemma4:e4b-it-q4_K_M',cpu:tag});
      if(!qualityMode)await assert.rejects(select(),/0.40.21/);
      else {await select();assert.equal(state.settings.model,tag);}
    }
  }finally{globalThis.fetch=oldFetch;setOllamaHost(oldHost);}
});

function fixture(infer = async () => ({ content:'410' })) {
  const calls=[], profiles=[];
  const service={ running:true, ensure:async()=>{profiles.push({...service.environment});return {ok:true};},stop:async()=>calls.push('stop') };
  const runtime=new QualityRuntime({ service, up:async()=>false,version:async()=>({version:'0.40.21'}),
    infer: async request => { calls.push('infer:'+request.settings.model); assert.deepEqual(request.tools,[]); assert.equal(request.messages.length,2); return infer(request); },
    unload: async model => calls.push('unload:'+model), preload: async model => calls.push('preload:'+model) });
  const primary={ model:'gemma4:12b',numCtx:65536 },peer={ model:'qwen4:35b-a3b-q4_K_M',numCtx:65536,numPredict:16384 };
  runtime.profile='plain';
  return { runtime,calls,profiles,primary,peer,ask: extra => runtime.consult({ primary,peer,question:'Calculate 17*23+19',...extra }) };
}
test('second opinions switch and restore in both directions without sharing primary history',async()=>{
  const f=fixture(); await f.ask();
  assert.deepEqual(f.calls.filter(call=>call!=='stop'),['unload:'+f.primary.model,'infer:'+f.peer.model,'unload:'+f.peer.model,'preload:'+f.primary.model]);
  assert.equal(f.calls.filter(call=>call==='stop').length,2,'cache and dense profiles require separate server configurations');
  assert.deepEqual(f.profiles.map(env=>env.LLAMA_ARG_MOE_CACHE_MIB),['8192','0'],'Gemma must not inherit the Qwen cache flag');
  f.calls.length=0; await f.ask({primary:f.peer,peer:f.primary});
  assert.equal(f.calls.at(-1),'preload:'+f.peer.model);
});
test('peer failure restores primary; cancellation releases our runtime without a reload',async()=>{
  const failed=fixture(async()=>{throw Error('peer failed');});
  await assert.rejects(failed.ask(),/peer failed/); assert.equal(failed.calls.at(-1),'preload:'+failed.primary.model);
  const abort=new AbortController(); const stopped=fixture(async()=>{abort.abort();throw abort.signal.reason;});
  await assert.rejects(stopped.ask({signal:abort.signal}),{name:'AbortError'});
  assert.equal(stopped.calls.at(-1),'stop'); assert.ok(!stopped.calls.some(call=>call.startsWith('preload')));
  assert.equal(stopped.runtime.busy,false);
});
test('quality reviews accept larger complete evidence while rejecting an oversized request before switching',async()=>{
  const evidence='relevant code excerpt\n'.repeat(1000);
  const f=fixture(async request=>{assert.ok(request.messages.at(-1).content.endsWith(evidence));return {content:'Reviewed.'};});
  await f.ask({context:evidence});
  const rejected=fixture();await assert.rejects(rejected.ask({context:'文'.repeat(64000)}),/No supplied text was truncated/);
  assert.deepEqual(rejected.calls,[]);
});
test('quality runtime refuses another owner and same-model review',async()=>{
  const runtime=new QualityRuntime({service:{running:false},up:async()=>true});
  await assert.rejects(runtime.prepare({settings:{}}),/occupied/);
  const f=fixture(); await assert.rejects(f.ask({peer:f.primary}),/different/); assert.deepEqual(f.calls,[]);
});
test('quality preparation rejects an outdated runtime and releases only its owned service',async()=>{
  const calls=[];
  const runtime=new QualityRuntime({service:{running:false,ensure:async()=>({ok:true}),stop:async()=>calls.push('stop')},
    up:async()=>false,version:async()=>({version:'0.40.13'})});
  await assert.rejects(runtime.prepare({settings:{},releaseOther:async()=>calls.push('release')}),/0.40.21/);
  assert.deepEqual(calls,['release','stop']);
});
test('thinking is retained for tool turns and Qwen history, without leaking across model switches',async()=>{
  for (const model of ['qwen4:35b-a3b-q4_K_M','gemma4:12b']) {
    let step=0,finished;
    await runAgent({ task:'Verify a value',record:async()=>{},settings:{model},history:[{role:'assistant',model,content:'old',reasoning:'earlier thought'},
      {role:'assistant',model:'different',content:'other',reasoning:'other thought'}],
      extraTools:[{risk:'read',definition:{type:'function',function:{name:'check_value',parameters:{type:'object'}}},run:async()=>({data:410})}],
      infer:async messages=>{
        if (!step++) { assert.equal(messages[1].thinking,model.startsWith('qwen')?'earlier thought':undefined); assert.equal(messages[2].thinking,undefined);
          return {thinking:'tool thought',content:'',tool_calls:[{function:{name:'check_value',arguments:{}}}]}; }
        assert.equal(messages.find(entry=>entry.tool_calls)?.thinking,'tool thought');
        return {content:'410',thinking:'final thought'};
      },hooks:{onFinish:info=>{finished=info;}} });
    assert.equal(finished.thinking,model.startsWith('qwen')?'final thought':undefined);
  }
  assert.deepEqual(preserveThinking('gemma4:12b',{thinking:'past'}),{});
});

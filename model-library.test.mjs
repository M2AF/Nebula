import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { sharedEndpoint, sharedCatalog, readModelLibrary, restoreLayer } from './model-library.mjs';
import { UnslothClient } from './unsloth.mjs';
import { unslothLoadProfile } from './unsloth-runtime.mjs';
import { studioStarter } from './studio-service.mjs';

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'nebula-library-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
  const blobs=join(dir,'blobs');
  await mkdir(blobs);
  async function put(text,kind,missing=false) {
    const digest='sha256:'+createHash('sha256').update(text).digest('hex');
    if (!missing) await writeFile(join(blobs,digest.replace(':','-')),text);
    return {mediaType:'application/vnd.ollama.image.'+kind,digest,size:text.length};
  }
  async function tag(name,v2,manifest) {
    const folder=join(dir,...(v2?['manifests-v2','ollama.com']:['manifests','registry.ollama.ai']),'library',name);
    await mkdir(folder,{recursive:true});
    await writeFile(join(folder,'latest'),JSON.stringify(manifest));
  }
  const config=await put('{"model_format":"gguf","file_type":"Q4_K_M"}','config');
  const model=await put('GGUFchat','model');
  return {dir,blobs,tag,put,config,model};
}

test('both backends reuse the same model, preserving the Studio alias and existing metadata',async t=>{
  const {dir,tag,config,model}=await fixture(t);
  await tag('gemma4',false,{config,layers:[model],preserve:true});
  await tag('gemma4',true,{config,layers:[model]});
  await tag('qwen4',true,{config,layers:[model]});
  const disk=await readModelLibrary(dir,{publishForStudio:true});
  assert.equal(disk.length,2);
  assert.deepEqual(sharedCatalog('ollama',disk).map(m=>m.name),['gemma4:latest','qwen4:latest']);
  const rows=sharedCatalog('unsloth',disk,[{name:'ollama/gemma4:latest',loaded:true}]);
  assert.equal(rows.length,2);
  assert.ok(rows[0].loaded);
  assert.equal(rows[0].quantization,'Q4_K_M');
  const legacy=join(dir,'manifests','registry.ollama.ai','library');
  assert.ok(JSON.parse(await readFile(join(legacy,'gemma4','latest'))).preserve);
  assert.deepEqual(JSON.parse(await readFile(join(legacy,'qwen4','latest'))).layers,[model]);
  assert.equal((await readdir(join(dir,'blobs'))).length,2);
  const id='ollama/qwen4-quality:ud-q4_k_xl';
  assert.equal(unslothLoadProfile({model:id}).body.model_path,id);
  assert.equal(unslothLoadProfile({model:id}).body.gguf_variant,undefined);
});

test('multi-platform manifests choose GGUF and missing weights never appear as installed',async t=>{
  const {dir,tag,put,config,model}=await fixture(t);
  const variant=await put(JSON.stringify({config,layers:[model]}),'manifest');
  await tag('gemma',true,{manifests:[{format:'mlx'},{...variant,format:'gguf'}]});
  await tag('broken',false,{config,layers:[await put('GGUFmissing','model',true)]});
  await tag('truncated',true,{config,layers:[{...model,size:1000}]});
  const rows=await readModelLibrary(dir);
  for(const backend of ['ollama','unsloth']){
    const prefix=backend==='ollama'?'':'ollama/';
    const merged=sharedCatalog(backend,rows,[{name:prefix+'broken:latest'}]);
    assert.deepEqual(merged.map(m=>m.name),[prefix+'gemma:latest']);
  }
});

test('repair requires the original digest and cannot overwrite an existing blob',async t=>{
  const {dir,tag,put,config,model}=await fixture(t);
  const projector=await put('GGUFpair','projector',true);
  await tag('vision',false,{config,layers:[model,projector]});
  const [row]=await readModelLibrary(dir);
  const layer=row.missing[0], source=join(dir,'source.gguf');
  assert.equal(layer.kind,'projector');
  await writeFile(source,'GGUFfake');
  await assert.rejects(restoreLayer(dir,layer,source),/Checksum mismatch/);
  await writeFile(source,'GGUFpair');
  await restoreLayer(dir,layer,source);
  assert.deepEqual((await readModelLibrary(dir))[0].missing,[]);
  await assert.rejects(restoreLayer(dir,layer,source),{code:'EEXIST'});
});

test('local discovery does not mix remote inventories or custom ports',()=>{
  assert.ok(sharedEndpoint('unsloth','http://localhost:8888'));
  assert.ok(sharedEndpoint('ollama','http://127.0.0.1:11434'));
  assert.ok(!sharedEndpoint('unsloth','http://remote:8888'));
  assert.ok(!sharedEndpoint('unsloth','http://localhost:9999'));
});

test('concurrent offline requests start the managed Studio once and retry after readiness',async()=>{
  let starts=0,ready=false;
  const ensure=studioStarter('runtime',{present:async()=>{},wait:async()=>{},
    launch:(exe,args)=>{ starts++; assert.ok(args.includes('--models-dir')); return Object.assign(new EventEmitter(),{unref(){}}); },
    probe:async()=>{ready=true;return new Response(null,{status:401});}
  });
  const client=new UnslothClient({url:'http://127.0.0.1:8888',ensure,fetchImpl:async()=>{
    if (!ready) throw Error('offline',{cause:{code:'ECONNREFUSED'}});
    return Response.json({data:[{id:'ollama/gemma4:12b'}]});
  }});
  await Promise.all([client.models(),client.models()]);
  assert.equal(starts,1);
  const denied=new UnslothClient({ensure,fetchImpl:async()=>new Response(null,{status:401})});
  await assert.rejects(denied.models(),/API key refused/);
  assert.equal(starts,1);
});

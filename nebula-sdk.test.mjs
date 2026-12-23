import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp,serveApp} from './sdk/nebula-app-sdk/cli.mjs';
import {buildApp,readProject,verifyPackage,defineManifest} from './sdk/nebula-app-sdk/index.mjs';
import {signPackage,rawPublicKey} from './sdk/nebula-app-sdk/format.mjs';
import {AppPublisherTrust} from './nebula-app-trust.mjs';
import {stageAppPackage,applyPendingApps,installedApp,appStatuses,downloadApp} from './nebula-apps.mjs';
import {NebulaSdkRuntime} from './nebula-sdk-runtime.mjs';
import {installSdkProtocol} from './nebula-sdk-protocol.mjs';
import {NativeAppHost,findInstalledBlender,supportsBlenderAdapter} from './native-apps.mjs';
import {NativeArtifacts} from './native-artifacts.mjs';

test('SDK 2 Blender requires its fixed signed entry, official signer, host support and reviewed grants',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-sdk2-'));
  try{
    const owned=generateKeyPairSync('ed25519').privateKey,foreign=generateKeyPairSync('ed25519').privateKey;
    const manifest={sdk:2,id:'nebula-blender',name:'Blender Studio',version:'0.1.0',description:'Blender Studio fixture',publisher:'Nebula',ui:{entry:'web/index.html'},files:['web','service'],permissions:{projectFiles:'user-granted'},native:{adapter:'blender',entry:'service/blender-service.mjs',protocol:1}};
    const files={'web/index.html':'YQ==','service/blender-service.mjs':'YQ=='};
    const file=join(root,'fixture.nbaddon');
    const build=(privateKey,selected=manifest)=>signPackage({manifest:selected,privateKey,files}).text;
    const key=rawPublicKey(owned);
    const trust=await new AppPublisherTrust(root,key,{supportsNative:descriptor=>descriptor.adapter==='blender'}).load();
    assert.throws(()=>signPackage({manifest,privateKey:owned,files:{'web/index.html':'YQ=='}}),/signed native app entry/);
    await writeFile(file,build(foreign));await assert.rejects(trust.inspect(file),/different key/);
    await writeFile(file,build(owned));
    const inactive=await new AppPublisherTrust(root,key).load();
    await assert.rejects(inactive.inspect(file),/does not support/);
    const reviewed=await trust.inspect(file);assert.equal(reviewed.review,true);
    await assert.rejects(stageAppPackage(root,file,trust.resolve),/permissions changed/);
    const asset = 'https://github.com/M2AF/nebula-addons/releases/download/blender-v0.1.0/nebula-blender-0.1.0.nbaddon';
    const fetcher = async url => url === asset ? new Response(build(owned)) :
      Response.json([{assets:[{name:'nebula-blender-0.1.0.nbaddon',browser_download_url:asset}]}]);
    assert.equal(await downloadApp(root,manifest.id,trust.resolve,{fetcher,review:async path=>{
      assert.equal((await trust.inspect(path)).review,true);
      return false;
    }}),null);
    assert.equal((await appStatuses(root,trust.resolve)).find(app=>app.id===manifest.id).pending,null);
    await downloadApp(root,manifest.id,trust.resolve,{fetcher,review:async path=>{
      await trust.approve(await trust.inspect(path));
      return true;
    }});
    assert.equal((await appStatuses(root,trust.resolve)).find(app=>app.id===manifest.id).pending,'install');
    await writeFile(file,build(owned,{...manifest,agent:{backend:'native',service:'blender'}}));
    assert.equal((await trust.inspect(file)).review,true);
    await assert.rejects(stageAppPackage(root,file,trust.resolve),/permissions changed/);
  }finally{await rm(root,{recursive:true,force:true});}
});
const pair=generateKeyPairSync('ed25519');
const manifest=(overrides={})=>({sdk:1,id:'acme-notes',name:'Notes',version:'0.1.0',publisher:'Acme',description:'SDK test app',ui:{entry:'web/index.html'},files:['web'],permissions:{storage:true},...overrides});
const signed=(m=manifest(),key=pair.privateKey)=>signPackage({manifest:m,privateKey:key,files:{'web/index.html':Buffer.from('<h1>Notes</h1>').toString('base64')}});
test('standalone scaffolds, declared assets, browser preview and signed package work without Nebula internals',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-sdk-scaffold-'));let server;try{
    const app=join(root,'app');await createApp(app,{id:'acme-agent',template:'agent'});const project=await readProject(app);assert.equal(project.manifest.agent.tools.length,2);
    const pkg=await buildApp(app,{privateKey:pair.privateKey});assert.equal(verifyPackage(pkg.text,pkg.publicKey).manifest.id,'acme-agent');
    assert.throws(()=>verifyPackage(pkg.text,generateKeyPairSync('ed25519').publicKey.export({format:'jwk'}).x),/different key/);
    server=await serveApp(app,{port:0});const base='http://127.0.0.1:'+server.address().port;assert.equal((await fetch(base+'/')).status,200);assert.equal((await fetch(base+'/nebula-sdk.js')).status,200);assert.equal((await fetch(base+'/package.json')).status,404);
    await writeFile(join(app,'web','private.pem'),'never publish');await assert.rejects(readProject(app),/keys|credentials/);
    assert.throws(()=>defineManifest(manifest({id:'margin-pdf'})),/reserved/);
    assert.throws(()=>defineManifest(manifest({permissions:{network:['https://example.com/path']}})),/HTTPS origins/);
  }finally{if(server)await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true});}
});
test('developer packages require explicit per-app trust; capabilities and publisher changes cannot auto-update',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-sdk-trust-'));try{
    const file=join(root,'app.nbaddon'),pkg=signed();await writeFile(file,pkg.text);const trust=await new AppPublisherTrust(root,'unused-pinned-key').load();
    await assert.rejects(stageAppPackage(root,file,trust.resolve),/not trusted/);const inspected=await trust.inspect(file);assert.equal(inspected.review,true);
    await trust.approve(inspected);await stageAppPackage(root,file,trust.resolve);await applyPendingApps(root,trust.resolve);assert.equal((await installedApp(root,'acme-notes',trust.resolve)).manifest.name,'Notes');
    assert.equal((await appStatuses(root,trust.resolve)).find(app=>app.id==='acme-notes').sdk,true);
    const upgraded=signed(manifest({version:'0.2.0',permissions:{storage:true,ai:true}}));await writeFile(file,upgraded.text);await assert.rejects(stageAppPackage(root,file,trust.resolve),/permissions changed/);assert.equal((await trust.inspect(file)).review,true);
    const other=signed(manifest({version:'0.2.0'}),generateKeyPairSync('ed25519').privateKey);await writeFile(file,other.text);await assert.rejects(stageAppPackage(root,file,trust.resolve),/different key/);assert.equal((await trust.inspect(file)).previousKeyId,inspected.release.keyId);
    // Corrupt trust must disable developer code without preventing the base app from starting.
    await writeFile(trust.file,'broken');const recovered=await new AppPublisherTrust(root,'pinned').load();assert.match(recovered.error,/disabled/);assert.equal((await installedApp(root,'acme-notes',recovered.resolve)).broken,true);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('SDK storage is isolated, serialized and quota checked; AI is opt-in and cancellable',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-sdk-data-'));let seen;
  const apps=[{id:'acme-notes',manifest:manifest()},{id:'acme-agent',manifest:manifest({id:'acme-agent',permissions:{ai:true,storage:true}})}];
  const runtime=new NebulaSdkRuntime({apps,dataRoot:root,send:()=>{},ai:(options,signal,id)=>{seen={options,id};return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}});
  try{
    await Promise.all(['one','two'].map(key=>runtime.call({appId:'acme-notes',method:'storage.set',payload:{key,value:key}})));assert.deepEqual(await runtime.call({appId:'acme-notes',method:'storage.keys'}),['one','two']);assert.equal(await runtime.call({appId:'acme-agent',method:'storage.get',payload:{key:'one'}}),null);
    await assert.rejects(runtime.call({appId:'acme-notes',method:'storage.set',payload:{key:'../other',value:1}}),/Invalid/);
    await assert.rejects(runtime.call({appId:'acme-notes',method:'storage.set',payload:{key:'big',value:'x'.repeat(66000)}}),/Invalid|64 KiB/);
    await assert.rejects(runtime.call({appId:'acme-notes',method:'ai.complete',payload:{prompt:'No permission'},id:randomUUID()}),/permission/);
    const id=randomUUID(),running=runtime.call({appId:'acme-agent',method:'ai.complete',payload:{prompt:'Only app text'},id});const rejected=assert.rejects(running,/cancelled/);assert.equal(runtime.aiBusy,true);assert.equal(seen.options.prompt,'Only app text');runtime.cancel('acme-agent',id);await rejected;assert.equal(runtime.aiBusy,false);
  }finally{runtime.close();await rm(root,{recursive:true,force:true});}
});
test('agent tools validate arguments, match replies to their app, and disappear in plan mode',async()=>{
  const m=manifest({agent:{tools:[{name:'add_note',description:'Add a note',parameters:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}}]}}),events=[];
  const runtime=new NebulaSdkRuntime({apps:[{id:m.id,manifest:m}],dataRoot:'unused',send:event=>events.push(event)}),tool=runtime.tools()[0];
  assert.equal(tool.risk,'external');assert.deepEqual(runtime.tools({planOnly:true}),[]);await assert.rejects(tool.run({text:3}),/Invalid/);
  const running=tool.run({text:'Hello'},new AbortController().signal),event=events[0];assert.equal(event.type,'sdk-tool-request');assert.equal(runtime.reply({appId:'other-app',id:event.id,value:'bad'}),false);runtime.reply({appId:m.id,id:event.id,value:{saved:true}});assert.deepEqual(await running,{data:{saved:true}});runtime.close();
});
test('app protocol serves only signed assets, uses declared network origins and blocks traversal',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-sdk-protocol-'));let handler;try{
    await mkdir(join(root,'web'));await writeFile(join(root,'web','index.html'),'<h1>App</h1>');await writeFile(join(root,'private.txt'),'not an asset');
    installSdkProtocol({handle:(scheme,callback)=>{assert.equal(scheme,'nebula-app');handler=callback;}},[{id:'acme-notes',manifest:manifest({permissions:{network:['https://api.example.com']}}),dir:root,assets:new Set(['web/index.html'])}]);
    const response=await handler({url:'nebula-app://acme-notes/web/index.html',method:'GET'});assert.equal(response.status,200);assert.match(response.headers.get('content-security-policy'),/connect-src 'self' https:\/\/api.example.com/);assert.match(response.headers.get('content-security-policy'),/script-src 'self'/);
    for(const path of ['private.txt','%2e%2e%2fprivate.txt','web/%5c..%5cprivate.txt'])assert.equal((await handler({url:'nebula-app://acme-notes/'+path,method:'GET'})).status,404);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('native host launches the signed MCP service and enforces its own inspection allowlist',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-native-host-'));
  let host;
  try{
    const key=generateKeyPairSync('ed25519').privateKey;
    const trust=await new AppPublisherTrust(root,rawPublicKey(key),{supportsNative:supportsBlenderAdapter}).load();
    const manifest={sdk:2,id:'nebula-blender',name:'Blender Studio',version:'0.1.0',description:'Host fixture',publisher:'Nebula',ui:{entry:'web/index.html'},files:['web','service'],agent:{backend:'native',service:'blender'},permissions:{projectFiles:'user-granted'},native:{adapter:'blender',entry:'service/blender-service.mjs',protocol:1}};
    const fixture=`
      import {createInterface} from 'node:readline';
      const schema={type:'object',properties:{},additionalProperties:false};
      const tools=[
        {name:'blender_capabilities',inputSchema:schema},
        {name:'blender_cached_preview',inputSchema:schema},
        {name:'blender_python',inputSchema:schema,annotations:{readOnlyHint:true}},
        {name:'blender_scene_info',inputSchema:schema}
      ];
      for await (const line of createInterface({input:process.stdin})) {
        const {id,method,params}=JSON.parse(line);
        if (id===undefined) continue;
        const results={
          initialize:{protocolVersion:params?.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'blender-fixture',version:'1'}},
          'tools/list':{tools},
          'tools/call':params?.name==='blender_cached_preview'
            ? {content:[],structuredContent:JSON.parse(await (await import('node:fs/promises')).readFile(process.argv[3]+'/fixture.json','utf8'))}
            : params?.name==='blender_scene_info'
              ? {isError:true,content:[],structuredContent:{ok:false,error:{code:'NO_SESSION',message:'No Blender session is running. Call blender_session_start.'}}}
              : {content:[{type:'text',text:'Fixture ready'}]}
        };
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result:results[method]})+'\\n');
      }
    `;
    const {text}=signPackage({manifest,privateKey:key,files:{'web/index.html':'YQ==','service/blender-service.mjs':Buffer.from(fixture).toString('base64')}});
    const source=join(root,'source.nbaddon');
    await writeFile(source,text);
    const dataDir=join(root,'data','nebula-blender'),jobId='fixture-job',filename='preview.png';
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS4sAAAAASUVORK5CYII=','base64');
    await mkdir(join(dataDir,'jobs',jobId),{recursive:true});
    await writeFile(join(dataDir,'jobs',jobId,filename),png);
    const receipt={jobId,filename,handle:'fixture-preview',kind:'png',bytes:png.length,sha256:createHash('sha256').update(png).digest('hex'),revision:3};
    await writeFile(join(dataDir,'fixture.json'),JSON.stringify({ok:true,result:{artifact:{...receipt,kind:'contact-sheet',mime:'image/png',relPath:'jobs/'+jobId+'/'+filename,meta:{views:['front','iso']}},stale:false}}));
    const artifacts=new NativeArtifacts({dataDir,appId:manifest.id});
    host=new NativeAppHost({addonsRoot:root,dataRoot:join(root,'data'),trust,artifacts,nodeRuntime:()=>({command:process.execPath})});
    await assert.rejects(host.startBlender(process.execPath),/Install and approve/);
    assert.deepEqual(host.agentInspectionTools(),[]);
    const installedPath='C:\Program Files\Blender Foundation\Blender 5.0\blender.exe';
    const offline=host.agentInspectionTools({installed:true,findBlender:async()=>[installedPath]});
    assert.deepEqual(offline.map(tool=>[tool.definition.function.name,tool.risk]),[['blender_connection_status','read']]);
    const offlineStatus=(await offline[0].run({})).data;
    assert.equal(offlineStatus.connected,false);
    assert.deepEqual(offlineStatus.installedBlender,[installedPath]);
    assert.match(offlineStatus.instructions,/Apps \(top bar\) > Blender Studio/);
    assert.match(offlineStatus.instructions,/"Connect with project folder"/);
    assert.ok(offlineStatus.instructions.includes(installedPath));
    assert.match(offlineStatus.instructions,/click Start/);
    assert.match(offlineStatus.instructions,/"Open \.blend"/);
    assert.match((await host.agentInspectionTools({installed:true,findBlender:async()=>[]})[0].run({})).data.instructions,/Download Blender 5\.0\.1/);
    await trust.approve(await trust.inspect(source));
    await stageAppPackage(root,source,trust.resolve);
    assert.deepEqual(await applyPendingApps(root,trust.resolve),[]);
    await host.startBlender(process.execPath);
    assert.deepEqual(host.listInspectionTools().map(tool=>tool.name),['blender_capabilities','blender_cached_preview','blender_scene_info']);
    assert.equal((await host.inspect('blender_capabilities')).content[0].text,'Fixture ready');
    const [inspection,preview] = host.agentInspectionTools();
    assert.equal(inspection.definition.function.name,'blender_capabilities');
    assert.equal(inspection.risk,'read');
    assert.deepEqual(await inspection.run({}),{data:{result:'Fixture ready'}});
    const connectedTools=host.agentInspectionTools({installed:true});
    assert.equal(connectedTools.at(-1).definition.function.name,'blender_connection_status');
    const connectedStatus=(await connectedTools.at(-1).run({})).data;
    assert.equal(connectedStatus.connected,true);
    assert.equal(connectedStatus.agentAccess,'inspect');
    assert.ok(connectedStatus.availableTools.includes('blender_scene_info'));
    assert.match(connectedStatus.instructions,/click Start/);
    assert.match(connectedStatus.instructions,/without a project folder/);
    assert.match(connectedStatus.instructions,/Edit scene/);
    const sceneInfo=connectedTools.find(tool=>tool.definition.function.name==='blender_scene_info');
    await assert.rejects(sceneInfo.run({}),error=>/No Blender session is running\./.test(error.message)&&!/Call blender_session_start/.test(error.message)&&/Blender Studio and click Start/.test(error.message));
    await assert.rejects(host.inspect('blender_python'),/unavailable/);
    assert.equal(host.agentInspectionTools().some(tool=>tool.definition.function.name==='blender_python'),false);
    host.setAgentMode('python');
    const python=host.agentInspectionTools().find(tool=>tool.definition.function.name==='blender_python');
    assert.equal(python.risk,'exec');
    assert.equal(python.describe().alwaysAsk,true);
    assert.equal(host.agentInspectionTools({planOnly:true}).some(tool=>tool.definition.function.name==='blender_python'),false);
    host.setAgentMode('inspect');
    await assert.rejects(python.run({}),/permissions changed/);
    await assert.rejects(host.inspect('blender_capabilities',{extra:true}),/Invalid/);
    const visual=await preview.run({});
    assert.deepEqual(visual.image,png);
    assert.equal(visual.data.artifacts[0].url,'nebula-app://nebula-blender/_artifacts/fixture-preview');
    assert.equal('filename' in visual.data.artifacts[0],false);
    assert.deepEqual(visual.data.artifacts[0].views,['front','iso']);
    assert.match(visual.data.observation,/same scene/);
    await host.stop();
    assert.equal(await artifacts.get(manifest.id,receipt.handle),null);
    await assert.rejects(host.inspect('blender_capabilities'),/disconnected/);
    assert.deepEqual(host.agentInspectionTools(),[]);
    assert.equal(host.agentInspectionTools({installed:true,findBlender:async()=>[]})[0].definition.function.name,'blender_connection_status');
    await writeFile(join(root,'nebula-blender','app','extra.mjs'),'extra');
    await assert.rejects(host.startBlender(process.execPath),/outside its signed package/);
  }finally{
    await host?.stop();
    await rm(root,{recursive:true,force:true});
  }
});

test('installed Blender detection lists Program Files Blender Foundation executables',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-blender-find-'));
  try{
    for(const version of ['Blender 4.2','Blender 5.0'])await mkdir(join(root,'Blender Foundation',version),{recursive:true});
    await writeFile(join(root,'Blender Foundation','Blender 5.0','blender.exe'),'');
    await writeFile(join(root,'Blender Foundation','Blender 4.2','blender.exe'),'');
    await mkdir(join(root,'Blender Foundation','Empty'));
    assert.deepEqual(await findInstalledBlender({roots:[root,root,undefined,join(root,'missing')]}),
      [join(root,'Blender Foundation','Blender 5.0','blender.exe'),join(root,'Blender Foundation','Blender 4.2','blender.exe')]);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('SDK 2 artifact route limits access to registered, intact files under the app job root',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-native-artifacts-'));
  try{
    const artifacts=new NativeArtifacts({dataDir:root,appId:'nebula-blender'});
    const dir=join(root,'jobs','job-one');
    await mkdir(dir,{recursive:true});
    const file=join(dir,'render.png');
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSioAAAAASUVORK5CYII=','base64');
    await writeFile(file,png);
    const receipt={jobId:'job-one',filename:'render.png',handle:'observation-one',kind:'png',bytes:png.length,sha256:createHash('sha256').update(png).digest('hex'),revision:5};
    const published=artifacts.register(receipt);
    assert.throws(()=>artifacts.register({...receipt,filename:'../render.png'}),/Invalid/);
    assert.throws(()=>artifacts.register({...receipt,revision:6}),/reassigned/);
    let handler;
    const apps=[{id:'nebula-blender',manifest:{sdk:2},assets:new Set()},{id:'acme-notes',manifest:{sdk:1},assets:new Set()}];
    installSdkProtocol({handle:(_name,callback)=>{handler=callback;}},apps,{nativeArtifacts:artifacts});
    const response=await handler({method:'GET',url:published.url});
    assert.equal(response.headers.get('content-type'),'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
    assert.equal((await handler({method:'GET',url:published.url.replace('nebula-blender','acme-notes')})).status,404);
    await writeFile(file,Buffer.alloc(png.length));
    assert.equal((await handler({method:'GET',url:published.url})).status,404);
    await writeFile(file,png);
    artifacts.clear();
    assert.equal((await handler({method:'GET',url:published.url})).status,404);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('native SDK methods delegate only for a version 2 app',async()=>{
  const apps=[{id:'nebula-blender',manifest:{sdk:2,name:'Blender'}},{id:'acme-notes',manifest:{sdk:1,name:'Notes'}}];
  const runtime=new NebulaSdkRuntime({apps,nativeCall:(app,method,payload)=>({app:app.id,method,payload})});
  assert.equal(runtime.context('nebula-blender').sdk,2);
  assert.deepEqual(await runtime.call({appId:'nebula-blender',method:'native.status'}),{app:'nebula-blender',method:'native.status',payload:{}});
  await assert.rejects(runtime.call({appId:'acme-notes',method:'native.connect'}),/no native adapter/);
});

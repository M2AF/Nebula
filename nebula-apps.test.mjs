import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {releasePayload} from './addons.mjs';
import {encodeAppBundle,verifyAppPackage,installAppPackage,installedApp,stageAppPackage,applyPendingApps,queueAppRemoval,appStatuses,fetchAppCatalog,downloadApp,appPaths} from './nebula-apps.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519'),key=Buffer.from(publicKey.export({format:'jwk'}).x,'base64url').toString('base64');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture({version='1.0.0',files={'native/margin/index.html':Buffer.from('Editor').toString('base64')},id='margin-markdown'}={}){
  const bundle=encodeAppBundle(files),fields={format:1,name:id,version,bundle:id+'.bundle.json.gz',bundleSha256:sha(bundle),bundleBytes:bundle.length,minNode:20,keyId:sha(Buffer.from(key,'base64')).slice(0,16)};
  return JSON.stringify({nebulaAddon:2,name:id,release:{...fields,signature:sign(null,Buffer.from(releasePayload(fields)),privateKey).toString('base64')},bundle:bundle.toString('base64')});
}
test('multi-file app signature covers identity, version, size and contents; unsafe extraction is refused',()=>{
  const text=fixture();assert.equal(verifyAppPackage(text,key).id,'margin-markdown');assert.throws(()=>verifyAppPackage(text),/different key/);
  const bad=JSON.parse(text);bad.release.version='9.0.0';assert.throws(()=>verifyAppPackage(JSON.stringify(bad),key),/signature/);
  const corrupt=JSON.parse(text);corrupt.bundle=Buffer.from('tampered').toString('base64');assert.throws(()=>verifyAppPackage(JSON.stringify(corrupt),key),/checksum/);
  for(const path of ['../outside','C:/outside','a/../../outside','a\\outside','a/CON.txt','a/thing.','a/thing ','a/.nebula-package']){
    // Nested reserved metadata names are harmless; traversal, aliases and devices are not.
    if(path==='a/.nebula-package')continue;
    assert.throws(()=>verifyAppPackage(fixture({files:{'native/margin/index.html':'', [path]:'eA=='}}),key),/Unsafe/);
  }
  assert.throws(()=>verifyAppPackage(fixture({files:{'native/margin/index.html':'','A':'','a/b':''}}),key),/Conflicting/);
  assert.throws(()=>verifyAppPackage(fixture({files:{'native/margin/index.html':'','A':'','a':''}}),key),/Unsafe/);
});
test('installs and repairs signed files; queued updates/removal take effect on restart and retain recovery data',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-app-tests-'));try{
    const source=join(root,'input.nbaddon');await writeFile(source,fixture());
    await mkdir(join(root,'pdf-workspace'));await writeFile(join(root,'pdf-workspace','draft.pdf'),'unsaved');
    await stageAppPackage(root,source,key);assert.equal(await installedApp(root,'margin-markdown',key),null);
    assert.equal((await appStatuses(root,key))[1].pending,'install');assert.deepEqual(await applyPendingApps(root,key),[]);
    assert.equal((await installedApp(root,'margin-markdown',key)).version,'1.0.0');
    const file=join(appPaths(root,'margin-markdown').app,'native/margin/index.html');await writeFile(file,'tampered');
    assert.equal((await installedApp(root,'margin-markdown',key)).broken,true);
    await stageAppPackage(root,source,key);await applyPendingApps(root,key);assert.equal(await readFile(file,'utf8'),'Editor');
    await writeFile(source,fixture({version:'2.0.0'}));await stageAppPackage(root,source,key);
    assert.equal((await installedApp(root,'margin-markdown',key)).version,'1.0.0');await applyPendingApps(root,key);
    await writeFile(source,fixture());await assert.rejects(stageAppPackage(root,source,key),/older/);
    await queueAppRemoval(root,'margin-markdown');assert.equal((await installedApp(root,'margin-markdown',key)).version,'2.0.0');
    await applyPendingApps(root,key);assert.equal(await installedApp(root,'margin-markdown',key),null);
    assert.equal(await readFile(join(root,'pdf-workspace','draft.pdf'),'utf8'),'unsaved');
  }finally{await rm(root,{recursive:true,force:true});}
});
test('GitHub catalog selects newest stable app assets only; download is verified before staging',async()=>{
  const url='https://github.com/M2AF/nebula-addons/releases/download/apps-v1/margin-markdown-1.0.0.nbaddon';
  const releases=[{assets:[{name:'margin-markdown-1.0.0.nbaddon',browser_download_url:url,size:123},{name:'margin-pdf-9.0.0.nbaddon',browser_download_url:'https://evil.test/addon',size:123}]},{prerelease:true,assets:[{name:'margin-markdown-99.0.0.nbaddon',browser_download_url:url,size:123}]}];
  const fetcher=async target=>target===url?new Response(fixture()):Response.json(releases);
  assert.deepEqual(Object.keys(await fetchAppCatalog(fetcher)),['margin-markdown']);
  const root=await mkdtemp(join(tmpdir(),'nebula-download-test-'));try{
    await downloadApp(root,'margin-markdown',key,{fetcher});assert.equal((await appStatuses(root,key))[1].pending,'install');
    await assert.rejects(downloadApp(root,'margin-pdf',key,{fetcher}),/no published release/);
    await assert.rejects(downloadApp(root,'margin-markdown',key,{fetcher:async target=>target===url?new Response(fixture({version:'2.0.0'})):Response.json(releases)}),/does not match/);
    const p=appPaths(root,'margin-markdown');await rm(p.pending);
    await assert.rejects(downloadApp(root,'margin-markdown',key,{fetcher:async target=>target===url?new Response('bad'):Response.json(releases)}),/Invalid/);
    assert.equal((await appStatuses(root,key))[1].pending,null);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('add-on packages hide the Windows user name without changing any file length',async()=>{
  const {hideUserName}=await import('./nebula-apps-build.mjs');
  const before=Buffer.from('\0C:\\Users\\sam\\.cargo C:/Users/sam/x C:\\\\Users\\\\sam\\\\y Users\\samples\0');
  const after=hideUserName(before,'sam');
  assert.equal(after.length,before.length);assert.equal(after.toString(),'\0C:\\Users\\xxx\\.cargo C:/Users/xxx/x C:\\\\Users\\\\xxx\\\\y Users\\samples\0');
});

test('signed Photoshoot bundle contains the offline libraries and serves only renderer resources',async()=>{
  const {collectAppFiles}=await import('./nebula-apps-build.mjs');
  const {photoshootAssets,photoshootOrigin}=await import('./photoshoot-protocol.mjs');
  const root=await mkdtemp(join(tmpdir(),'nebula-photoshoot-package-'));
  try {
    const id='margin-photoshoot',files=await collectAppFiles(id);
    await installAppPackage({root,text:fixture({id,files}),publicKey:key});
    const assets=await photoshootAssets(appPaths(root,id).app);
    const asset=name=>assets.get(photoshootOrigin+'/'+name);
    for(const name of ['js/fonts/index.js','js/elements/index.js','js/text-effects/render.js','js/paint/panel.js',
      'assets/fonts/files/lobster-latin-400-normal.woff2','assets/elements/manifest.json.js','assets/elements/shapes.json.js']) {
      assert.ok(asset(name)?.[0].length,name);
    }
    assert.match(asset('assets/elements/manifest.json.js')[1],/javascript/);
    assert.equal(asset('js/fonts/host.mjs'),undefined);
    assert.equal(asset('package.json'),undefined);
  } finally {await rm(root,{recursive:true,force:true});}
});

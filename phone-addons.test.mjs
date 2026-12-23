// Add-ons on the phone: the editor pages the bridge serves, and which SDK calls a phone may make.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {buildMarginPage} from './margin-protocol.mjs';
import {phoneEditorAssets,phoneAppAssets,checkPhoneSdkCall,phoneSdkAppIds} from './phone-addons.mjs';
const root=fileURLToPath(new URL('./',import.meta.url));
const scriptHashes=html=>[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>"'sha256-"+createHash('sha256').update(m[1].replace(/\r\n?/g,'\n')).digest('base64')+"'");

test('the desktop Margin page is unchanged; the phone page trusts only the phone origin',async()=>{
 const desktop=await buildMarginPage({root}),phone=await buildMarginPage({root,hostOrigin:'http://100.64.1.2:47821',imageSource:"'self'"});
 const desktopHtml=desktop.files.get('index.html')[0],phoneHtml=phone.files.get('index.html')[0];
 assert.match(desktopHtml,/event\.origin!=='null'/);assert.match(desktop.csp,/img-src nebula-margin: /);
 assert.doesNotMatch(phoneHtml,/event\.origin!=='null'/);assert.match(phoneHtml,/event\.origin!=='http:\/\/100\.64\.1\.2:47821'/);assert.match(phone.csp,/img-src 'self' /);
 for(const [html,csp] of [[desktopHtml,desktop.csp],[phoneHtml,phone.csp]])for(const hash of scriptHashes(html))assert.ok(csp.includes(hash),'every inline script is allowed by hash');
 assert.deepEqual([...phone.files.keys()],['index.html','mark.png','wordmark.png']);
 for(const bad of ['http://x/"','javascript:alert(1)','http://a b',"http://x'"])await assert.rejects(buildMarginPage({root,hostOrigin:bad}),/Invalid Margin host origin/);
});

test('the editors origin serves only the bundled Margin and Photoshoot files',async()=>{
 const asset=await phoneEditorAssets({markdownRoot:root,photoshootRoot:root,hostOrigin:'http://100.64.1.2:47821'});
 const margin=await asset('/margin/index.html');assert.match(margin.headers['Content-Type'],/text\/html/);assert.match(margin.headers['Content-Security-Policy'],/script-src 'sha256-/);
 assert.equal(await asset('/margin/'),margin);
 const photo=await asset('/photoshoot/index.html');assert.match(String(photo.body),/<html/i);assert.match(photo.headers['Content-Security-Policy'],/connect-src 'none'/);
 assert.ok(await asset('/photoshoot/js/app.js'));
 for(const path of ['/margin/../package.json','/package.json','/photoshoot/../desktop.mjs','/margin/missing.png'])assert.equal(await asset(path),null,path);
 const none=await phoneEditorAssets({hostOrigin:'http://100.64.1.2:47821'});assert.equal(await none('/margin/index.html'),null,'nothing when not installed');
});

test('SDK apps on the phone: official apps only, and never the calls that need a PC dialog',async t=>{
 assert.deepEqual(phoneSdkAppIds,['nebula-blender']);
 for(const method of ['context','native.status','native.sessionStatus','native.renderPreview','native.jobStatus','native.connectPortable'])assert.doesNotThrow(()=>checkPhoneSdkCall({appId:'nebula-blender',method}),method);
 assert.doesNotThrow(()=>checkPhoneSdkCall({appId:'nebula-blender',method:'native.setAgentMode',payload:{mode:'edit'}}));
 for(const method of ['native.connect','native.connectProject','native.connectPortableProject','native.openScene','native.saveCopy','native.installPortable'])assert.throws(()=>checkPhoneSdkCall({appId:'nebula-blender',method}),/on the PC/,method);
 assert.throws(()=>checkPhoneSdkCall({appId:'nebula-blender',method:'native.setAgentMode',payload:{mode:'python'}}),/on the PC/);
 assert.throws(()=>checkPhoneSdkCall({appId:'developer-app',method:'context'}),/only available on the PC/);
 assert.throws(()=>checkPhoneSdkCall({appId:'nebula-blender'}),/Invalid/);
 const dir=await mkdtemp(join(tmpdir(),'nebula-phone-apps-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await mkdir(join(dir,'web'));await writeFile(join(dir,'web','index.html'),'<h1>Studio</h1>');await writeFile(join(dir,'secret.txt'),'no');
 const apps=[{id:'nebula-blender',dir,assets:new Set(['web/index.html']),manifest:{sdk:2,ui:{entry:'web/index.html'}}},{id:'developer-app',dir,assets:new Set(['web/index.html']),manifest:{sdk:1,ui:{entry:'web/index.html'}}}];
 const artifacts={get:async(appId,handle)=>handle==='h1'?{data:Buffer.from('png'),mime:'image/png'}:null};
 const asset=phoneAppAssets({apps,nativeArtifacts:artifacts});
 assert.equal(String((await asset('/nebula-blender/web/index.html')).body),'<h1>Studio</h1>');
 assert.equal(String((await asset('/nebula-sdk.js')).body),await readFile(join(root,'sdk/nebula-app-sdk/browser.mjs'),'utf8'));
 assert.equal(String((await asset('/nebula-blender/_artifacts/h1')).body),'png');
 for(const path of ['/developer-app/web/index.html','/nebula-blender/secret.txt','/nebula-blender/../secret.txt','/nebula-blender/_artifacts/nope','/nebula-blender/'])assert.equal(await asset(path),null,path);
});

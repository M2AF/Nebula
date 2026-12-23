// Owner-run signing; no private keys or automatic publishing are part of Nebula.
import {createPrivateKey,createPublicKey,createHash,sign} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {appBundle} from './nebula-apps-build.mjs';
import {buildApp} from './sdk/nebula-app-sdk/index.mjs';
import {blenderNativeAppId,isVersion} from './sdk/nebula-app-sdk/manifest.mjs';
import {appIds,verifyAppPackage} from './nebula-apps.mjs';
import {releasePayload,agentWalletPublicKey} from './addons.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
export async function buildAppPackage(id,version,privateKey,options){
  if(!isVersion(version)||(!appIds.includes(id)&&id!==blenderNativeAppId))throw Error('Choose an app id and x.y.z version.');
  if(id===blenderNativeAppId){
    const dir=new URL('./apps/blender/',import.meta.url);
    const {text,release,manifest}=await buildApp(fileURLToPath(dir),{privateKey});
    if(manifest.version!==version)throw Error('Set the Blender app manifest to the requested release version.');
    return {text,release};
  }
  const bundle=await appBundle(id,options),raw=Buffer.from(createPublicKey(privateKey).export({format:'jwk'}).x,'base64url');
  const fields={format:1,name:id,version,bundle:id+'.bundle.json.gz',bundleSha256:sha(bundle),bundleBytes:bundle.length,minNode:20,keyId:sha(raw).slice(0,16)};
  const release={...fields,signature:sign(null,Buffer.from(releasePayload(fields)),privateKey).toString('base64')};
  const text=JSON.stringify({nebulaAddon:2,name:id,release,bundle:bundle.toString('base64')})+'\n';verifyAppPackage(text,raw.toString('base64'));return {text,release};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const args=process.argv.slice(2),opt=name=>args[args.indexOf(name)+1];
  if(!args.includes('--key'))throw Error('Use --key <owner-private.pem> --version x.y.z [--app id] [--out output/addons].');
  const privateKey=createPrivateKey(await readFile(opt('--key'))),raw=Buffer.from(createPublicKey(privateKey).export({format:'jwk'}).x,'base64url').toString('base64');
  if(raw!==agentWalletPublicKey)throw Error('The signing key does not match the publisher key pinned in Nebula.');
  const out=resolve(args.includes('--out')?opt('--out'):'output/addons');await mkdir(out,{recursive:true});
  for(const id of args.includes('--app')?[opt('--app')]:appIds){const {text,release}=await buildAppPackage(id,opt('--version'),privateKey);const file=join(out,`${id}-${release.version}.nbaddon`);await writeFile(file,text);await writeFile(join(out,`${id}.release.json`),JSON.stringify(release,null,2)+'\n');console.log(`${file} (${Buffer.byteLength(text)} bytes)`);}
}

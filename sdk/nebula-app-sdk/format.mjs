import {createHash,createPublicKey,verify,sign} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {builtinIds,isAppId,isVersion,safeAssetPath,manifestFile,validateManifest} from './manifest.mjs';
export const maxPackageBytes=128*1024*1024;
export const sha256=value=>createHash('sha256').update(value).digest('hex');
export const keyId=raw=>sha256(Buffer.from(raw,'base64')).slice(0,16);
export const rawPublicKey=key=>Buffer.from((key.type==='public'?key:createPublicKey(key)).export({format:'jwk'}).x,'base64url').toString('base64');
export function releasePayload(r){return 'magicmoney-addon-release/v1\n'+JSON.stringify({format:1,name:r.name,version:r.version,bundle:r.bundle,bundleSha256:r.bundleSha256,bundleBytes:r.bundleBytes,minNode:r.minNode,keyId:r.keyId});}
export const encodeBundle=files=>gzipSync(Buffer.from(JSON.stringify(files)),{level:9});
// Same language as /^[A-Za-z0-9+/]+={0,2}$/, but a negated-class scan is ~2x faster on 100 MB bundles (startup path).
export function isBase64(s){
  if(typeof s!=='string'||!s.length||/[^A-Za-z0-9+/=]/.test(s))return false;
  const pad=s.indexOf('=');return pad<0||(pad>0&&s.length-pad<=2&&(s.length-pad===1||s[pad+1]==='='));
}
export function packageHeader(input){
  if(typeof input!=='string'||Buffer.byteLength(input)>maxPackageBytes)throw Error('Add-on package is too large or invalid.');
  let pkg;try{pkg=JSON.parse(input);}catch{throw Error('Invalid Nebula add-on file.');}return pkg;
}
export function verifyPackage(input,publicKey){
  const pkg=packageHeader(input),r=pkg?.release;
  if(pkg?.nebulaAddon!==2||!isAppId(pkg.name)||['agent-wallet','agent-wallet-data'].includes(pkg.name)||!r||r.format!==1||r.name!==pkg.name||r.bundle!==pkg.name+'.bundle.json.gz'||!isVersion(r.version)||r.minNode!==20||!Number.isSafeInteger(r.bundleBytes)||r.bundleBytes<1||r.bundleBytes>maxPackageBytes||!/^[a-f0-9]{64}$/.test(r.bundleSha256)||typeof r.signature!=='string'||!isBase64(pkg.bundle))throw Error('Invalid Nebula app release.');
  const selected=typeof publicKey==='function'?publicKey({id:pkg.name,keyId:r.keyId,publicKey:pkg.publicKey}):publicKey;
  if(typeof selected!=='string')throw Error('This app publisher is not trusted. Install its signed package from Settings to review it.');
  const raw=Buffer.from(selected,'base64');if(raw.length!==32||r.keyId!==keyId(selected))throw Error('This add-on is signed by a different key.');
  const key=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:raw.toString('base64url')},format:'jwk'});
  if(!verify(null,Buffer.from(releasePayload(r)),key,Buffer.from(r.signature,'base64')))throw Error('The add-on signature is invalid.');
  const bundle=Buffer.from(pkg.bundle,'base64');if(bundle.length!==r.bundleBytes||sha256(bundle)!==r.bundleSha256)throw Error('The add-on does not match its signed checksum.');
  let files;try{files=JSON.parse(gunzipSync(bundle,{maxOutputLength:384*1024*1024}));}catch{throw Error('Invalid or oversized add-on contents.');}
  if(!files||Array.isArray(files)||typeof files!=='object'||!Object.keys(files).length||Object.keys(files).length>20000)throw Error('Invalid add-on file list.');
  const seen=new Set();let bytes=0;
  for(const [path,data] of Object.entries(files)){if(!safeAssetPath(path)||seen.has(path.toLowerCase())||typeof data!=='string'||(data&&!isBase64(data)))throw Error('Unsafe add-on file path or contents.');seen.add(path.toLowerCase());bytes+=Buffer.byteLength(data,'base64');if(bytes>256*1024*1024)throw Error('Expanded add-on is too large.');}
  for(const path of seen)for(let i=path.indexOf('/');i>=0;i=path.indexOf('/',i+1))if(seen.has(path.slice(0,i)))throw Error('Conflicting add-on paths.');
  let manifest=null;
  if(builtinIds.includes(pkg.name)){
    const entries={'agent-office':['server/index.js','mcp/office-mcp.mjs','package.json'],'margin-markdown':['native/margin/index.html'],'margin-pdf':['pdf-documents.mjs'],'margin-photoshoot':['native/margin-photoshoot/index.html'],'margin-video':['native/margin-video/index.html','native/margin-video/filmcraft_web_bg.wasm'],'margin-word':['native/margin-word/index.html','native/margin-word/wordcraft_web_bg.wasm'],'margin-ebooks':['native/margin-ebooks/index.html','native/margin-ebooks/foliate/view.js']}[pkg.name];
    if(entries.some(path=>!seen.has(path)))throw Error('The add-on entry point is missing.');
  }else{
    try{manifest=validateManifest(JSON.parse(Buffer.from(files[manifestFile]||'','base64').toString('utf8')));}catch(e){throw Error('Invalid app manifest: '+e.message);}
    if(manifest.id!==pkg.name||manifest.version!==r.version||!Object.hasOwn(files,manifest.ui.entry))throw Error('The manifest identity, version or UI entry does not match the signed package.');
    for(const entry of [manifest.native?.entry,manifest.skill?.entry].filter(Boolean)){
      if(!Object.hasOwn(files,entry)||!files[entry])throw Error('The signed native app entry is missing or empty: '+entry);
    }
  }
  return {id:pkg.name,release:r,files,manifest,publicKey:selected};
}
export function signPackage({manifest,files,privateKey}){
  validateManifest(manifest);const publicKey=rawPublicKey(privateKey),all={...files,[manifestFile]:Buffer.from(JSON.stringify(manifest,null,2)+'\n').toString('base64')};
  const bundle=encodeBundle(all),r={format:1,name:manifest.id,version:manifest.version,bundle:manifest.id+'.bundle.json.gz',bundleSha256:sha256(bundle),bundleBytes:bundle.length,minNode:20,keyId:keyId(publicKey)};
  const release={...r,signature:sign(null,Buffer.from(releasePayload(r)),privateKey).toString('base64')};
  const text=JSON.stringify({nebulaAddon:2,name:manifest.id,publicKey,release,bundle:bundle.toString('base64')})+'\n';verifyPackage(text,publicKey);return {text,release,publicKey};
}

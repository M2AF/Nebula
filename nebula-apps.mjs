// Signed, multi-file Nebula apps. Wallet's v1 package and trust key remain compatible.
import {createHash} from 'node:crypto';
import {encodeBundle,verifyPackage,maxPackageBytes} from './sdk/nebula-app-sdk/format.mjs';
import {blenderNativeAppId,isAppId} from './sdk/nebula-app-sdk/manifest.mjs';
import {mkdir, readFile, writeFile, rename, rm, mkdtemp, lstat, readdir, open} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {agentWalletPublicKey, releasePayload, newerVersion} from './addons.mjs';

export const nebulaApps = Object.freeze([
  {id:'agent-office', title:'Agent Office', description:'A shared office for coordinating coding agents.'},
  {id:'margin-markdown', title:'Margin Markdown', description:'Edit Markdown documents with live preview and agent tools.'},
  {id:'margin-pdf', title:'Margin PDF', description:'Read and edit PDFs, run offline OCR, fill forms, and sign documents.'},
  {id:'margin-photoshoot', title:'Margin Photoshoot', description:'Edit photos: quick looks and adjustments, text, shapes, layers, crop, brush and local background removal.'},
  {id:'margin-video', title:'Margin Videoshoot', description:'Edit video on a timeline: cuts, trims, transitions, effects, colour, audio mixing, captions and titles, with MP4 export.'},
  {id:'margin-word', title:'Margin Word', description:'Write and edit Word documents: styles, lists, tables, pictures, headers and footers, comments and track changes, with PDF export. Opens .docx, .odt, .rtf, Markdown and more.'},
  {id:'margin-ebooks', title:'Margin E-Books', description:'Read e-books (EPUB, MOBI, AZW3, FB2, CBZ comics, text) with a library, bookmarks and search, and have stories read aloud with natural Kokoro voices.'},
]);
export const appIds = nebulaApps.map(app=>app.id);
export const maxAppPackageBytes = maxPackageBytes;
export const appsReleaseApi = 'https://api.github.com/repos/M2AF/nebula-addons/releases?per_page=30';
const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
const validId = id=>{if(!isAppId(id)||['agent-wallet','agent-wallet-data'].includes(id))throw Error('Unknown Nebula app.');return id;};
export async function knownAppIds(root){return [...new Set([...appIds,blenderNativeAppId,...(await readdir(root,{withFileTypes:true}).catch(()=>[])).filter(entry=>entry.isDirectory()&&!entry.isSymbolicLink()).map(entry=>entry.name).filter(id=>isAppId(id)&&!['agent-wallet','agent-wallet-data'].includes(id))])];}
export const appPaths = (root,id)=>({base:join(root,validId(id)),app:join(root,id,'app'),pending:join(root,id,'pending.nbaddon'),remove:join(root,id,'remove-on-restart')});

export const encodeAppBundle=encodeBundle;
export function verifyAppPackage(input, publicKey=agentWalletPublicKey){const pkg=verifyPackage(input,publicKey);if(typeof publicKey==='function')publicKey.check?.(pkg);return pkg;}
export async function readAppPackage(file,key) {
  const info=await lstat(file);if(!info.isFile() || info.size>maxAppPackageBytes)throw Error('Invalid or oversized add-on file.');
  const text=await readFile(file,'utf8');return {text,...verifyAppPackage(text,key)};
}
/**
 * Unverified release header (id, version, bundleSha256) read from the first bytes of a package, without parsing or
 * verifying the bundle. Only ever used to SKIP a file that could not be installed anyway; anything that is installed
 * still goes through readAppPackage's full signature check. Returns null when the header cannot be read cheaply.
 */
export async function readAppPackageHeader(file) {
  let handle;
  try{
    handle=await open(file,'r');const buffer=Buffer.alloc(64*1024);const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
    const prefix=buffer.subarray(0,bytesRead).toString('utf8'),cut=prefix.lastIndexOf(',"bundle":"');if(cut<0)return null; // last: release.bundle also matches; base64 never holds '"'
    const pkg=JSON.parse(prefix.slice(0,cut)+'}'),r=pkg?.release;
    if(!isAppId(pkg?.name)||r?.name!==pkg.name||typeof r.version!=='string'||typeof r.bundleSha256!=='string')return null;
    return {id:pkg.name,version:r.version,bundleSha256:r.bundleSha256};
  }catch{return null;}finally{await handle?.close().catch(()=>{});}
}
export async function installAppPackage({root,text,publicKey}) {
  const pkg=verifyAppPackage(text,publicKey),p=appPaths(root,pkg.id);
  await mkdir(p.base,{recursive:true});
  const stage=await mkdtemp(join(p.base,'stage-')),old=join(p.base,'previous');
  try{
    for(const [path,data] of Object.entries(pkg.files)){const target=join(stage,path);await mkdir(dirname(target),{recursive:true});await writeFile(target,Buffer.from(data,'base64'),{flag:'wx'});}
    await writeFile(join(stage,'.nebula-package'),text);
    await rm(old,{recursive:true,force:true});
    const exists=await lstat(p.app).catch(()=>null);if(exists)await rename(p.app,old);
    try{await rename(stage,p.app);}catch(error){if(exists)await rename(old,p.app);throw error;}
    await rm(old,{recursive:true,force:true});return pkg.release;
  }finally{await rm(stage,{recursive:true,force:true});}
}
export async function installedApp(root,id,key) {
  const p=appPaths(root,id);let text;
  try{text=await readFile(join(p.app,'.nebula-package'),'utf8');}catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR')return null;throw e;}
  try{
    const pkg=verifyAppPackage(text,key);if(pkg.id!==id)throw Error('Add-on identity mismatch.');
    for(const [path,data] of Object.entries(pkg.files)){
      const target=join(p.app,path),info=await lstat(target),expected=Buffer.from(data,'base64');
      if(!info.isFile() || info.isSymbolicLink() || info.size!==expected.length || !(await readFile(target)).equals(expected))throw Error('Installed add-on files have changed. Install it again.');
    }
    const skillEntry = pkg.manifest?.skill?.entry;
    const signedSkill = skillEntry && Buffer.from(pkg.files[skillEntry], 'base64').toString('utf8');
    return {id,signedSkill,version:pkg.release.version,bundleSha256:pkg.release.bundleSha256,dir:p.app,manifest:pkg.manifest,keyId:pkg.release.keyId,publicKey:pkg.publicKey,assets:new Set(Object.keys(pkg.files))};
  }catch(e){return {id,broken:true,error:e.message};}
}
export async function stageAppPackage(root,file,key) {
  const pkg=await readAppPackage(file,key),p=appPaths(root,pkg.id);
  const current=await installedApp(root,pkg.id,key);
  if(current&&!current.broken&&newerVersion(current.version,pkg.release.version))throw Error('An older add-on cannot replace the installed version.');
  await mkdir(p.base,{recursive:true});await writeFile(p.pending+'.tmp',pkg.text);await rename(p.pending+'.tmp',p.pending);await rm(p.remove,{force:true});return pkg.release;
}
export async function applyPendingApps(root,key) {
  const notes=[];
  for(const id of await knownAppIds(root)){const p=appPaths(root,id);try{
    if(await lstat(p.remove).catch(()=>null)){await rm(p.app,{recursive:true,force:true});await rm(p.pending,{force:true});await rm(p.remove,{force:true});}
    else if(await lstat(p.pending).catch(()=>null)){const {text}=await readAppPackage(p.pending,key);await installAppPackage({root,text,publicKey:key});await rm(p.pending);}
  }catch(e){notes.push(`${id}: ${e.message}`);}}
  return notes;
}
export async function appStatuses(root,key,{preverified}={}) {
  return Promise.all((await knownAppIds(root)).map(async id=>{
    const p=appPaths(root,id),installed=preverified&&preverified.has(id)?preverified.get(id):await installedApp(root,id,key);let pending=null,manifest=installed?.manifest,pendingError;
    if(await lstat(p.remove).catch(()=>null))pending='remove';else if(await lstat(p.pending).catch(()=>null)){
      pending='install';if(!manifest&&!appIds.includes(id))try{manifest=(await readAppPackage(p.pending,key)).manifest;}catch(error){pendingError=error.message;}
    }
    const builtin=nebulaApps.find(app=>app.id===id);if(!builtin&&!installed&&!pending&&id!==blenderNativeAppId)return null;
    return {...(builtin||{id,title:manifest?.name||(id===blenderNativeAppId?'Blender Studio':id),description:manifest?.description||(id===blenderNativeAppId?'Connect installed Blender to Nebula.':'Developer app'),sdk:true,downloadable:id===blenderNativeAppId}),present:!!installed,installed:!!installed&&!installed.broken,version:installed?.version,error:installed?.error||pendingError,pending};
  })).then(items=>items.filter(Boolean));
}
export async function queueAppRemoval(root,id) {const p=appPaths(root,id);await mkdir(p.base,{recursive:true});await rm(p.pending,{force:true});await writeFile(p.remove,'');}

// The renderer supplies only an app id. Repository and asset URLs are chosen here.
export async function fetchAppCatalog(fetcher=fetch) {
  const response=await fetcher(appsReleaseApi,{headers:{Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error(`GitHub release check failed (${response.status}). Try again later or install an add-on file.`);
  const releases=await response.json();if(!Array.isArray(releases))throw Error('Invalid GitHub releases response.');
  const catalog={};
  for(const release of releases){if(release.draft||release.prerelease)continue;for(const asset of release.assets||[]){
    const match=/^(agent-office|margin-markdown|margin-pdf|margin-photoshoot|margin-video|margin-word|margin-ebooks|nebula-blender)-(\d+\.\d+\.\d+)\.nbaddon$/.exec(asset.name||'');
    if(!match||asset.size>maxAppPackageBytes)continue;
    const url=asset.browser_download_url;
    if(typeof url!=='string'||!url.startsWith('https://github.com/M2AF/nebula-addons/releases/download/'))continue;
    const [,id,version]=match;if(!catalog[id]||newerVersion(version,catalog[id].version))catalog[id]={version,url,size:asset.size};
  }}
  return catalog;
}
export async function downloadApp(root,id,key,{fetcher=fetch,review}={}) {
  validId(id);const asset=(await fetchAppCatalog(fetcher))[id];if(!asset)throw Error('This add-on has no published release yet. You can install a signed add-on file.');
  const response=await fetcher(asset.url,{signal:AbortSignal.timeout(180000)});if(!response.ok)throw Error(`Add-on download failed (${response.status}).`);
  if(Number(response.headers.get('content-length'))>maxAppPackageBytes)throw Error('Add-on download is too large.');
  const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>maxAppPackageBytes){await response.body.cancel?.().catch(()=>{});throw Error('Add-on download is too large.');}chunks.push(chunk);}
  const text=Buffer.concat(chunks).toString('utf8');
  const nativeReview=id===blenderNativeAppId&&review;
  const pkg=nativeReview?verifyPackage(text,key):verifyAppPackage(text,key);
  if(pkg.id!==id||pkg.release.version!==asset.version)throw Error('The download does not match the selected add-on.');
  const p=appPaths(root,id);await mkdir(p.base,{recursive:true});const temp=join(p.base,'download.nbaddon');
  try{await writeFile(temp,text);if(nativeReview&&!await nativeReview(temp))return null;return await stageAppPackage(root,temp,key);}finally{await rm(temp,{force:true});}
}

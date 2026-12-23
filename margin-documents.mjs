import {open,realpath,mkdir,rename,unlink,readFile} from 'node:fs/promises';import {createHash,randomUUID} from 'node:crypto';import {basename,dirname,extname,isAbsolute,join,relative,resolve,sep} from 'node:path';import {fileURLToPath} from 'node:url';
const extensions=new Set(['.md','.markdown','.mdown','.mkd']);export const markdownLimit=5*1024*1024;const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const within=(root,file)=>{const rel=relative(root,file);return rel===''||rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel);};
import { checkpointFileEffect } from './effect-intent.mjs';

export class MarginDocuments {
 constructor({folder,dialogs}){Object.assign(this,{folder,dialogs});this.opened=new Map();this.hashes=new Map();this.next=0;}
 remember(path,bytes){const id=randomUUID();this.opened.set(id,path);this.hashes.set(id,digest(bytes));while(this.opened.size>100){const old=this.opened.keys().next().value;this.opened.delete(old);this.hashes.delete(old);}return id;}
 path(id){return this.opened.get(id)||null;}
 // Whether the file still matches what was opened or last saved here (checked again when saving).
 async unchanged(id){const path=this.opened.get(id);if(!path)return false;try{return digest(await readFile(path))===this.hashes.get(id);}catch{return false;}}
 async read(path){
  if(typeof path!=='string'||!isAbsolute(path)||!extensions.has(extname(path).toLowerCase()))throw Error('Choose a Markdown file (.md, .markdown, .mdown or .mkd).');
  const canonical=await realpath(path);let file;try{file=await open(canonical,'r');const info=await file.stat();if(!info.isFile()||info.size>markdownLimit)throw Error('Choose a Markdown file smaller than 5 MiB.');const bytes=await file.readFile();if(bytes.length>markdownLimit||bytes.includes(0))throw Error('This is not a supported UTF-8 Markdown file.');const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);const id=this.remember(canonical,bytes);return {id,name:basename(canonical),path:canonical,text};}finally{await file?.close();}
 }
 async fromLink(target,{folder,roots=[],baseId}={}){
  if(typeof target!=='string'||target.length>4096||/[\x00-\x1f]/.test(target))throw Error('Invalid Markdown file link.');
  let path;if(/^file:/i.test(target)){let url;try{url=new URL(target);}catch{throw Error('Invalid local file link.');}if(url.hostname&&url.hostname!=='localhost')throw Error('Network file links are not supported.');url.hash='';path=fileURLToPath(url);}else{try{path=decodeURIComponent(target.replace(/#L?\d+(?:-L?\d+)?$/i,''));}catch{throw Error('Invalid file link encoding.');}if(/^[a-z][a-z\d+.-]*:/i.test(path)&&! /^[a-z]:[\\/]/i.test(path))throw Error('Only local Markdown files can open in Margin.');}
  if(path.startsWith('\\\\')||path.startsWith('//'))throw Error('Network file links are not supported.');
  const base=this.opened.get(baseId);const allowed=[...roots,folder,...(base?[dirname(base)]:[])].filter(Boolean);if(!allowed.length)throw Error('Select a workspace or use Margin’s Open .md button.');
  const candidate=resolve(base?dirname(base):folder||roots[0],path),actual=await realpath(candidate);
  const canonicalRoots=await Promise.all(allowed.map(root=>realpath(root).catch(()=>null)));if(!canonicalRoots.some(root=>root&&within(root,actual)))throw Error('This Markdown link is outside the selected workspace and generated Files folder. Use Open .md to choose it explicitly.');
  return this.read(actual);
 }
 async pick(){const result=await this.dialogs.open();return result.canceled||!result.filePaths?.[0]?null:this.read(result.filePaths[0]);}
 async saveAs({name,text}={}){
  if(typeof text!=='string'||Buffer.byteLength(text,'utf8')>markdownLimit||text.includes('\0')||typeof name!=='string'||name.length>240)throw Error('Use a Markdown document smaller than 5 MiB.');
  const folder=this.folder();await mkdir(folder,{recursive:true});const clean=basename(name.replaceAll('\\','/')).replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').replace(/[. ]+$/,'')||'untitled.md';
  const stem=basename(clean,extname(clean))||'untitled';let suggested=join(folder,stem+'-edited.md');
  for(let i=2;i<10000;i++){try{const f=await open(suggested,'r');await f.close();suggested=join(folder,stem+'-edited-'+i+'.md');}catch(e){if(e.code==='ENOENT')break;throw e;}}
  const result=await this.dialogs.save(suggested);if(result.canceled||!result.filePath)return null;let target=result.filePath;if(!extname(target))target+='.md';if(!extensions.has(extname(target).toLowerCase()))throw Error('Save the new copy with a Markdown extension.');
  let file;try{file=await open(target,'wx');await file.writeFile(text,'utf8');}catch(error){if(error.code==='EEXIST')throw Error('That file already exists. Choose a new filename to preserve the original.');throw error;}finally{await file?.close();}
  const id=this.remember(target,Buffer.from(text,'utf8'));return {id,name:basename(target),path:target};
 }
 // Save over a file Nebula opened. Refuses when the file changed on disk since it was opened or last saved here, so
 // edits made outside Nebula are never lost silently; writes a temporary file first and renames it into place.
 async save({id,text}={}){
  const path=typeof id==='string'?this.opened.get(id):null;if(!path)throw Error('This document has no file to save over. Use Save as.');
  if(typeof text!=='string'||Buffer.byteLength(text,'utf8')>markdownLimit||text.includes('\0'))throw Error('Use a Markdown document smaller than 5 MiB.');
  let current;try{current=await readFile(path);}catch(e){if(e.code==='ENOENT')throw Error('The original file was moved or deleted. Use Save as to keep your edits.');throw e;}
  if(digest(current)!==this.hashes.get(id))throw Error('The file changed outside Nebula since it was opened. Use Save as to keep both versions.');
  const bytes=Buffer.from(text,'utf8'),temp=join(dirname(path),'.'+basename(path)+'.'+randomUUID().slice(0,8)+'.tmp');
  await checkpointFileEffect(path,bytes,{previous:current});
  try{const file=await open(temp,'wx');try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}await rename(temp,path);}catch(e){await unlink(temp).catch(()=>{});throw e;}
  this.hashes.set(id,digest(bytes));return {id,name:basename(path),path};
 }
 // A new copy in the Files folder without a dialog (used by the agent); never overwrites an existing file.
 async saveCopy({name,text}={}){
  if(typeof text!=='string'||Buffer.byteLength(text,'utf8')>markdownLimit||text.includes('\0')||typeof name!=='string'||name.length>240)throw Error('Use a Markdown document smaller than 5 MiB.');
  const folder=this.folder();await mkdir(folder,{recursive:true});const clean=basename(name.replaceAll('\\','/')).replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').replace(/[. ]+$/,'')||'untitled.md',stem=basename(clean,extname(clean))||'untitled';
  for(let i=1;i<10000;i++){const target=join(folder,stem+(i>1?'-'+i:'')+'.md');if(!await checkpointFileEffect(target,text,{newFile:true}))continue;let file;try{file=await open(target,'wx');await file.writeFile(text,'utf8');}catch(e){if(e.code==='EEXIST')continue;throw e;}finally{await file?.close();}return {id:this.remember(target,Buffer.from(text,'utf8')),name:basename(target),path:target};}
  throw Error('Could not find a free filename.');
 }
}

import {mkdir,open,readFile,writeFile,rename,stat,realpath,unlink,readdir} from 'node:fs/promises';
import {basename,dirname,extname,join,relative,resolve,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';

export const uploadLimit=64*1024*1024, downloadLimit=256*1024*1024, transferChunk=384*1024;
const uuid=/^[a-f0-9-]{36}$/;
const textFile=/\.(txt|md|markdown|json|jsonl|csv|tsv|log|ya?ml|toml|ini|cfg|conf|xml|html?|css|scss|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|cs|c|h|cpp|hpp|php|lua|sh|ps1|bat|sql|graphql|proto|vue|svelte|tex|r|dart|swift)$/i;
export function safeTransferName(value){
 if(typeof value!=='string'||!value.trim()||value.length>500)throw Error('Choose a file with a valid name.');
 let name=basename(value.replaceAll('\\','/')).replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'_').replace(/[. ]+$/g,'').slice(0,180);
 if(!name||name==='.'||name==='..'||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))name='file-'+name.replace(/^\.+/,'');
 return name;
}
export function fileMime(name){return ({'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.pdf':'application/pdf','.txt':'text/plain','.md':'text/markdown','.json':'application/json','.csv':'text/csv','.zip':'application/zip','.mp3':'audio/mpeg','.wav':'audio/wav','.mp4':'video/mp4','.svg':'image/svg+xml'})[extname(name).toLowerCase()]||'application/octet-stream';}
const metadata=record=>({id:record.id,name:record.name,size:record.size,mime:fileMime(record.name),scope:record.scope,chatId:record.chatId});
export class FileTransfers {
 constructor({file,staging}){this.file=file;this.staging=resolve(staging);this.records=new Map();this.pending=new Map();this.queue=Promise.resolve();}
 async init(){
  try{const value=JSON.parse(await readFile(this.file,'utf8'));if(value.version!==1||!Array.isArray(value.files)||value.files.some(f=>!uuid.test(f.id)||typeof f.path!=='string'||!['chat','assistant','addon'].includes(f.scope)))throw Error('Invalid file transfer index.');for(const f of value.files)this.records.set(f.id,f);}catch(e){if(e.code!=='ENOENT')throw Error('Could not read uploaded files; original index preserved: '+e.message);}
  await mkdir(this.staging,{recursive:true});for(const name of await readdir(this.staging))if(/^[a-f0-9-]{36}\.part$/.test(name))await unlink(join(this.staging,name));return this;
 }
 async save(){const data=JSON.stringify({version:1,files:[...this.records.values()]});const job=this.queue.then(async()=>{await mkdir(dirname(this.file),{recursive:true});await writeFile(this.file+'.tmp',data);await rename(this.file+'.tmp',this.file);});this.queue=job.catch(()=>{});return job;}
 async begin(meta,folder){
  if(!meta||!['chat','assistant','addon'].includes(meta.scope)||!Number.isSafeInteger(meta.size)||meta.size<0||meta.size>uploadLimit)throw Error('Upload files up to 64 MB each.');
  if(meta.scope==='chat'&&typeof meta.chatId!=='string')throw Error('Choose a chat for this file.');
  if(this.pending.size>=16||[...this.pending.values()].reduce((n,f)=>n+f.size,0)+meta.size>640*1024*1024)throw Error('Finish or cancel the current uploads first.');
  const record={id:randomUUID(),name:safeTransferName(meta.name),size:meta.size,scope:meta.scope,...(meta.scope==='chat'?{chatId:meta.chatId}:{}),folder:resolve(folder),received:0};
  record.part=join(this.staging,record.id+'.part');record.handle=await open(record.part,'wx');record.busy=false;this.pending.set(record.id,record);return metadata(record);
 }
 async chunk(id,offset,base64){
  const record=this.pending.get(id);if(!record||record.busy||!Number.isSafeInteger(offset)||offset!==record.received)throw Error('Upload offset changed. Retry the file.');
  if(typeof base64!=='string'||base64.length>Math.ceil(transferChunk/3)*4||!base64.length||(base64.length%4!==0||! /^[A-Za-z0-9+/]*={0,2}$/.test(base64)))throw Error('Invalid upload chunk.');
  const bytes=Buffer.from(base64,'base64');if(!bytes.length||record.received+bytes.length>record.size)throw Error('Upload is larger than the selected file.');
  record.busy=true;try{let written=0;while(written<bytes.length){const result=await record.handle.write(bytes,written,bytes.length-written,record.received+written);if(!result.bytesWritten)throw Error('Could not write the uploaded file.');written+=result.bytesWritten;}record.received+=bytes.length;return {received:record.received};}finally{record.busy=false;}
 }
 async finish(id){
  const record=this.pending.get(id);if(!record||record.busy||record.received!==record.size)throw Error('The file upload is incomplete.');record.busy=true;
  try{await record.handle.close();const target=join(record.folder,record.id);await mkdir(target,{recursive:true});const path=join(target,record.name);await rename(record.part,path);const s=await stat(path);const stored={id:record.id,name:record.name,path,size:s.size,mtime:s.mtimeMs,scope:record.scope,chatId:record.chatId,owned:true};this.records.set(id,stored);await this.save();this.pending.delete(id);return metadata(stored);}catch(e){record.busy=false;throw e;}
 }
 async abort(id){const record=this.pending.get(id);if(!record)return;if(record.busy)throw Error('Wait for the current chunk before cancelling.');this.pending.delete(id);await record.handle.close().catch(()=>{});await unlink(record.part).catch(e=>{if(e.code!=='ENOENT')throw e;});}
 async registerLocal(path,{id=randomUUID(),scope='assistant',chatId}={}){const s=await stat(path);if(!uuid.test(id)||!s.isFile()||s.size>uploadLimit)throw Error('Choose files up to 64 MB each.');const record={id,name:safeTransferName(basename(path)),path:resolve(path),size:s.size,mtime:s.mtimeMs,scope,chatId};this.records.set(id,record);await this.save();return metadata(record);}
 async importLocal(path,folder,{scope='assistant',chatId}={}){
  if(typeof path!=='string')throw Error('Choose a local file.');const input=await open(path,'r');let pending;
  try{const before=await input.stat();if(!before.isFile()||before.size>uploadLimit)throw Error('Choose files up to 64 MB each.');pending=await this.begin({name:basename(path),size:before.size,scope,chatId},folder);const bytes=Buffer.alloc(transferChunk);for(let offset=0;offset<before.size;){const chunk=await input.read(bytes,0,Math.min(bytes.length,before.size-offset),offset);if(!chunk.bytesRead)throw Error('The source file changed during upload.');await this.chunk(pending.id,offset,bytes.subarray(0,chunk.bytesRead).toString('base64'));offset+=chunk.bytesRead;}const after=await input.stat();if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('The source file changed during upload.');return await this.finish(pending.id);}catch(error){if(pending)await this.abort(pending.id).catch(()=>{});throw error;}finally{await input.close();}
 }
 async source(id,{scope,chatId}={}){const f=this.records.get(id);if(!f||scope&&scope!==f.scope||chatId&&chatId!==f.chatId)throw Error('Uploaded file not found in this chat.');const s=await stat(f.path);if(!s.isFile()||s.size!==f.size||s.mtimeMs!==f.mtime)throw Error('The original file changed. Attach it again.');if(f.owned&&resolve(await realpath(f.path)).toLowerCase()!==resolve(f.path).toLowerCase())throw Error('Uploaded file location changed.');return f;}
 list({scope,chatId}={}){return [...this.records.values()].filter(f=>(!scope||f.scope===scope)&&(!chatId||f.chatId===chatId)).map(metadata);}
 async chatInputs(ids,chatId){
  if(!Array.isArray(ids)||ids.length>8||new Set(ids).size!==ids.length)throw Error('Attach up to 8 files.');const files=[],images=[],descriptors=[];
  for(const id of ids){const f=await this.source(id,{scope:'chat',chatId});descriptors.push(metadata(f));if(textFile.test(f.name)&&f.size<=1024*1024){const bytes=await readFile(f.path);try{const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(text.length&&text.length<=262144&&!text.includes('\0'))files.push({name:f.name,text});}catch{}}
   if(/\.(png|jpe?g|webp)$/i.test(f.name))images.push(f);
  }return {files,images,descriptors};
 }
 async close(){for(const id of [...this.pending.keys()])await this.abort(id).catch(()=>{});await this.queue;}
}
export async function scopedWorkspaceFile(root,target){
 if(typeof target!=='string'||!target||target.length>32768||target.includes('\0')||!root)throw Error('File is outside this chat folder.');
 const base=await realpath(root),path=await realpath(resolve(base,target)),rel=relative(base,path);
 if(!rel||rel.startsWith('..'+(process.platform==='win32'?'\\':'/'))||rel==='..'||isAbsolute(rel))throw Error('File is outside this chat folder.');return path;
}
export async function transferInfo(path,name=basename(path)){const s=await stat(path);if(!s.isFile()||s.size>downloadLimit)throw Error('Download files up to 256 MB each.');return {name:safeTransferName(name),size:s.size,mime:fileMime(name),version:s.size+':'+s.mtimeMs};}
export async function transferRead(path,offset,version){
 if(!Number.isSafeInteger(offset)||offset<0)throw Error('Invalid download offset.');const handle=await open(path,'r');try{const s=await handle.stat();if(!s.isFile()||s.size>downloadLimit||s.size+':'+s.mtimeMs!==version||offset>s.size)throw Error('The file changed during download. Retry the download.');const bytes=Buffer.alloc(Math.min(transferChunk,s.size-offset));const result=await handle.read(bytes,0,bytes.length,offset);return {base64:bytes.subarray(0,result.bytesRead).toString('base64'),next:offset+result.bytesRead,done:offset+result.bytesRead===s.size};}finally{await handle.close();}
}

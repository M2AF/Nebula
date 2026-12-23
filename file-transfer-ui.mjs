// Shared by desktop and phone; acknowledge each small chunk before reading the next.
const chunkSize=384*1024;
function encode(bytes){let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(text);}
function decode(value){const text=atob(value);return Uint8Array.from(text,c=>c.charCodeAt(0));}
export async function uploadFile(file,{api,scope,chatId,onProgress=()=>{},signal}={}){
 if(file.size>64*1024*1024)throw Error(file.name+' is over 64 MB.');signal?.throwIfAborted();const pending=await api.uploadBegin({name:file.name,size:file.size,scope,chatId},signal);
 try{for(let offset=0;offset<file.size;offset+=chunkSize){signal?.throwIfAborted();const data=new Uint8Array(await file.slice(offset,offset+chunkSize).arrayBuffer());await api.uploadChunk(pending.id,offset,encode(data));onProgress(Math.min(file.size,offset+data.length),file.size);}signal?.throwIfAborted();return await api.uploadFinish(pending.id);}catch(error){await api.uploadAbort(pending.id).catch(()=>{});throw error;}
}
export async function downloadFile(ref,{api,native,onProgress=()=>{},signal}={}){
 const info=await api.fileInfo(ref);signal?.throwIfAborted();
 const stream=!!native?.beginDownload,parts=[];let token;
 if(stream){token=native.beginDownload(info.name,info.mime,info.size);if(!token)throw Error('Could not create the phone download.');}
 try{let offset=0;while(offset<info.size){signal?.throwIfAborted();const result=await api.fileRead(ref,offset,info.version);if(result.next<=offset||result.next>info.size)throw Error('The download stopped unexpectedly.');if(stream){if(!native.writeDownload(token,result.base64))throw Error('Could not write the phone download.');}else parts.push(decode(result.base64));offset=result.next;onProgress(offset,info.size);}
  if(stream){if(!native.finishDownload(token))throw Error('Could not finish the phone download.');}
  else{const url=URL.createObjectURL(new Blob(parts,{type:info.mime})),link=document.createElement('a');link.href=url;link.download=info.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
  return info;
 }catch(error){if(stream)native.abortDownload(token);throw error;}
}
/** A PC file's bytes in memory (for editors on the phone that work on bytes, not downloads). */
export async function readFileBytes(ref,{api,limit=128*1024*1024,signal}={}){
 const info=await api.fileInfo(ref);if(info.size>limit)throw Error(info.name+' is too large to open here.');
 const bytes=new Uint8Array(info.size);let offset=0;
 while(offset<info.size){signal?.throwIfAborted();const result=await api.fileRead(ref,offset,info.version);if(result.next<=offset||result.next>info.size)throw Error('The transfer stopped unexpectedly.');bytes.set(decode(result.base64),offset);offset=result.next;}
 return bytes;
}

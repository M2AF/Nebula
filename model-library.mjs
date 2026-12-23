// Ollama owns the files. Both local engines discover them without a running server.
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { readFile, readdir, stat, open, link, rm, mkdir, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

export const modelsDirectory = () => process.env.OLLAMA_MODELS || join(homedir(), '.ollama', 'models');
export function sharedEndpoint(backend, address) {
  const u = new URL(address);
  return ['localhost','127.0.0.1','[::1]'].includes(u.hostname) &&
    u.protocol==='http:' && u.pathname==='/' && u.port===(backend==='unsloth'?'8888':'11434');
}
const digestPattern=/^sha256:[a-f0-9]{64}$/i;
const blob=(dir,digest)=>join(dir,'blobs',digest.replace(':','-'));
const key=name=>name.toLowerCase().replace(/:latest$/,'');
async function metadata(path) {
  if ((await stat(path)).size>4*1024*1024) throw Error('Invalid model metadata');
  return JSON.parse(await readFile(path,'utf8'));
}
async function inspectLayer(dir,layer,kind) {
  if (!digestPattern.test(layer.digest)) throw Error('Invalid layer digest');
  const path=blob(dir,layer.digest);
  try {
    const info=await stat(path);
    if (!info.isFile() || !info.size || (layer.size>0 && info.size!==layer.size)) return 'wrong size';
    if (kind==='model' || kind==='projector') {
      const handle=await open(path,'r');
      try {
        const {buffer}=await handle.read(Buffer.alloc(4),0,4,0);
        if (buffer.toString()!=='GGUF') return 'unsupported format';
      } finally {await handle.close();}
    }
    return '';
  } catch(error) { return error.code==='ENOENT'?'missing':'unreadable'; }
}

// This Studio version only indexes Ollama's original manifest tree. Publish a
// missing tag descriptor without overwriting existing metadata or copying weights.
async function publishTag(dir,parts,tag,manifest) {
  if (parts.some(part=>!/^\w[\w.-]*$/.test(part)) || !/^\w[\w.-]*$/.test(tag)) return;
  if (![manifest.config,...manifest.layers].every(l=>digestPattern.test(l?.digest))) return;
  const folder=join(dir,'manifests','registry.ollama.ai',...(parts.length===1?['library']:[]),...parts);
  const target=join(folder,tag);
  if (await stat(target).then(()=>true,()=>false)) return;
  const temp=join(dir,'blobs','manifest-'+randomUUID()+'.tmp');
  await mkdir(folder,{recursive:true});
  try {
    await writeFile(temp,JSON.stringify(manifest),{flag:'wx'});
    await link(temp,target).catch(error=>{ if (error.code!=='EEXIST') throw error; });
  } finally {await rm(temp,{force:true});}
}

export async function readModelLibrary(dir=modelsDirectory(),{publishForStudio=false}={}) {
  const entries=new Map();
  for (const sub of ['manifests-v2','manifests']) {
    const root=join(dir,sub);
    const files=await readdir(root,{recursive:true,withFileTypes:true}).catch(error=>{
      if (error.code==='ENOENT') return [];
      throw error;
    });
    for (const file of files) {
      if (!file.isFile() || !/^[\w.-]+$/.test(file.name)) continue;
      const parts=file.parentPath.slice(root.length+1).split(/[\\/]/);
      if (parts.length<3 || !['ollama.com','registry.ollama.ai'].includes(parts.shift())) continue;
      if (parts[0]==='library') parts.shift();
      const name=parts.join('/')+':'+file.name;
      if (!/^[\w.-]+(?:\/[\w.-]+)*:[\w.-]+$/.test(name) || entries.has(key(name))) continue;
      try {
        let manifest=await metadata(join(file.parentPath,file.name));
        const variant=manifest.manifests?.find(v=>v.format==='gguf' && digestPattern.test(v.digest));
        if (variant) manifest=await metadata(blob(dir,variant.digest));
        const layers=manifest.layers?.filter(l=>/\.image\.(model|projector|draft|adapter)$/.test(l.mediaType));
        if (!layers?.some(l=>l.mediaType.endsWith('.model'))) continue;
        const config=digestPattern.test(manifest.config?.digest)
          ? await metadata(blob(dir,manifest.config.digest)).catch(()=>({})) : {};
        const missing=[];
        for (const layer of layers) {
          const kind=layer.mediaType.split('.').at(-1);
          const problem=await inspectLayer(dir,layer,kind);
          if (problem) missing.push({kind,problem,digest:layer.digest,size:layer.size,
            file:/\.gguf$/i.test(layer.from || '') ? basename(layer.from) : ''});
        }
        const row={name,size:layers.reduce((sum,l)=>sum+Number(l.size || 0),0),
          quantization:config.file_type || '',parameterSize:config.model_type || '',missing,
          shared:true,task:/embed/i.test(name)?'embedding':'chat'};
        if (publishForStudio && sub==='manifests-v2' && !missing.length && config.model_format==='gguf') {
          try { await publishTag(dir,parts,file.name,manifest); }
          catch { row.indexError=true; }
        }
        entries.set(key(name),row);
      } catch { /* Skip malformed manifests and unavailable multi-platform variants. */ }
    }
  }
  return [...entries.values()].sort((a,b)=>a.name.localeCompare(b.name));
}

export function sharedCatalog(backend,library,online=[]) {
  const prefix=backend==='unsloth'?'ollama/':'';
  const result=new Map(), unavailable=new Set();
  for (const row of library) {
    const name=prefix+row.name;
    if (row.missing.length) { unavailable.add(key(name)); continue; }
    result.set(key(name),{...row,name});
  }
  for (const row of online) {
    const id=key(row.name);
    if (unavailable.has(id)) continue;
    const disk=result.get(id);
    result.set(id,{...disk,...row,...(disk?{size:disk.size||row.size,
      parameterSize:disk.parameterSize||row.parameterSize,quantization:disk.quantization||row.quantization}:{}),listed:true});
  }
  return [...result.values()];
}

// Repair a missing content-addressed file only after verifying the original digest.
// No replacement of a present file, even if another download completes first.
export async function restoreLayer(dir,layer,source,{signal,onProgress}={}) {
  if (!digestPattern.test(layer.digest) || layer.problem!=='missing') throw Error('Choose a missing model file.');
  if (layer.size && (await stat(source)).size!==layer.size) throw Error('File size differs from the original. Choose the exact model version.');
  const target=blob(dir,layer.digest), tmp=target+'.'+randomUUID()+'.part';
  const hash=createHash('sha256');
  let completed=0,last=0;
  try {
    const input=createReadStream(source);
    input.on('data',chunk=>{
      hash.update(chunk); completed+=chunk.length;
      if (Date.now()-last>200) {last=Date.now();onProgress?.({completed,total:layer.size});}
    });
    await pipeline(input,createWriteStream(tmp,{flags:'wx'}),{signal});
    if ('sha256:'+hash.digest('hex')!==layer.digest) throw Error('Checksum mismatch. Choose the original file with the same quantization.');
    signal?.throwIfAborted();
    await link(tmp,target);
  } finally {await rm(tmp,{force:true});}
}

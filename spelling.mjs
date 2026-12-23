import {Worker} from 'node:worker_threads';
export class Spelling {
 constructor(){this.pending=new Map();this.next=0;this.closed=false;}
 request(words,suggest){
  if(this.closed)return Promise.reject(Error('Spelling is closed.'));
  if(!Array.isArray(words)||words.length>256||words.some(w=>typeof w!=='string'||w.length>80))return Promise.reject(Error('Check short individual words only.'));
  if(!this.worker){const worker=new Worker(new URL('./spelling-worker.mjs',import.meta.url),{resourceLimits:{maxOldGenerationSizeMb:128}});this.worker=worker;worker.on('message',m=>{const item=this.pending.get(m.id);if(!item)return;this.pending.delete(m.id);clearTimeout(item.timer);m.error?item.reject(Error(m.error)):item.resolve(m.value);});const fail=error=>{if(this.worker!==worker)return;this.worker=null;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();};worker.on('error',fail);worker.on('exit',()=>fail(Error('Spelling worker stopped.')));}
  return new Promise((resolve,reject)=>{const id=++this.next,timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Spelling check timed out.'));},5000);this.pending.set(id,{resolve,reject,timer});this.worker.postMessage({id,words,suggest});});
 }
 check(word){return this.request([word],true);}
 misspelled(words){return this.request(words,false);}
 async close(){this.closed=true;await this.worker?.terminate();}
}

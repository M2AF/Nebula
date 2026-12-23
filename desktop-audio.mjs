import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
export class DesktopAudio {
 constructor(executable){this.executable=executable;this.pending=new Map();this.next=0;}
 start(){if(this.child)return;const child=spawn(this.executable,[],{stdio:['pipe','pipe','pipe'],windowsHide:true});this.child=child;
  const fail=error=>{if(this.child===child)this.child=null;for(const p of this.pending.values()){clearTimeout(p.timeout);p.reject(error);}this.pending.clear();};
  child.once('error',fail);child.once('exit',()=>fail(Error('Audio helper stopped.')));child.stderr.resume();
  createInterface({input:child.stdout}).on('line',line=>{try{const reply=JSON.parse(line),p=this.pending.get(reply.id);if(!p)return;this.pending.delete(reply.id);clearTimeout(p.timeout);if(reply.error)p.reject(Error(reply.error));else p.resolve(reply.data);}catch{/* Ignore invalid native output. */}});
 }
 async request(args={}){if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['volume','muted'].includes(k)))throw Error('Unknown audio field.');
  if(args.volume!==undefined&&(!Number.isFinite(args.volume)||args.volume<0||args.volume>100))throw Error('Volume must be 0 to 100.');
  if(args.muted!==undefined&&typeof args.muted!=='boolean')throw Error('Mute must be true or false.');
  return this.send(Object.keys(args).length?'set':'get',args);
 }
 apps(){return this.send('apps');}
 everythingStatus(){return this.send('everything_status');}
 everythingSearch(query,kind,limit){return this.send('everything_search',{query,kind,limit});}
 openApp(aumid){if(typeof aumid!=='string'||aumid.length>300||! /^[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/.test(aumid))return Promise.reject(Error('Invalid packaged application ID.'));return this.send('open_app',{aumid});}
 send(op,args={}){this.start();const id=++this.next;return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{this.pending.delete(id);reject(Error('Desktop control timed out.'));this.child?.kill();},15000);this.pending.set(id,{resolve,reject,timeout});this.child.stdin.write(JSON.stringify({id,op,...args})+'\n',error=>{if(error){clearTimeout(timeout);this.pending.delete(id);reject(error);}});});}
 stop(){this.child?.stdin.end();}
}

// SpriteLift integration; the pinned engine and its GPL-3.0 license ship in native/spritelift.
import {Worker} from 'node:worker_threads';
export class SpriteLiftRuntime {
 constructor({enginePath,normalizer,onProgress=()=>{}}){Object.assign(this,{enginePath,normalizer,onProgress});}
 async convert(inputs,options,signal){
  if(this.active||this.busy)throw Error('SpriteLift is already working.');this.busy=true;
  try{signal.throwIfAborted();this.onProgress('Preparing image pixels for SpriteLift...');const png=[];
   for(const input of inputs){const bytes=Buffer.from(input.base64,'base64');const sig=bytes.subarray(0,12);let type;
    if(sig.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))type='png';else if(sig[0]===255&&sig[1]===216)type='jpeg';else if(sig.toString('ascii',0,4)==='RIFF'&&sig.toString('ascii',8,12)==='WEBP')type='webp';else if(sig.toString('ascii',0,2)==='BM')type='bmp';else throw Error(input.name+': SpriteLift accepts PNG, JPEG, WebP and BMP images. Convert other formats to PNG first.');
    if(type==='webp')for(let p=12;p+8<=bytes.length;){const tag=bytes.toString('ascii',p,p+4),size=bytes.readUInt32LE(p+4);if(tag==='ANIM'||tag==='ANMF')throw Error('Use a static sprite sheet. Animated WebP is not flattened by SpriteLift.');if(size>bytes.length-p-8)throw Error('Invalid WebP chunk.');p+=8+size+size%2;}
    if(type==='png')png.push(input);else{this.onProgress('Decoding '+input.name+' to lossless PNG...');const result=await this.normalizer.convert([input],'png',signal);if(!Array.isArray(result)||result.length!==1)throw Error('Image decoder did not produce one static PNG.');png.push({...result[0],name:input.name});}
   }
   signal.throwIfAborted();this.onProgress('SpriteLift '+options.mode+' · '+options.scale+'x · grid '+options.cols+'×'+options.rows);
   const worker=new Worker(new URL('./spritelift-worker.mjs',import.meta.url),{workerData:{inputs:png,options,enginePath:this.enginePath},resourceLimits:{maxOldGenerationSizeMb:512}});this.active=worker;
   return await new Promise((resolve,reject)=>{let done=false;const finish=async(error,value)=>{if(done)return;done=true;signal.removeEventListener('abort',abort);await worker.terminate();if(this.active===worker)this.active=null;error?reject(error):resolve(value);};const abort=()=>void finish(signal.reason||Error('Stopped.'));worker.once('message',message=>void finish(message.error?Error(message.error):null,message.outputs));worker.once('error',error=>void finish(error));worker.once('exit',code=>{if(!done)void finish(Error('SpriteLift worker stopped before returning output (exit '+code+').'));});signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});
  }finally{this.busy=false;}
 }
 async close(){const active=this.active;this.active=null;if(active)await active.terminate();}
}

import {parentPort,workerData} from 'node:worker_threads';import {createRequire} from 'node:module';import {PNG} from 'pngjs';
const require=createRequire(import.meta.url);
try{
 const {inputs,options:o,enginePath}=workerData;
 if(!Array.isArray(inputs)||inputs.length>10||!Number.isInteger(o.scale)||o.scale<2||o.scale>8||!['hybrid','nearest','scale','linear','mitchell','lanczos'].includes(o.mode)||!Number.isInteger(o.cols)||!Number.isInteger(o.rows)||o.cols<1||o.rows<1||o.cols>256||o.rows>256)throw Error('Invalid SpriteLift settings.');
 const {upscale}=require(enginePath),outputs=[];let totalPixels=0,totalBytes=0;
 for(const input of inputs){const bytes=Buffer.from(input.base64,'base64');if(bytes.length<33||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('Input is not a PNG.');const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20),W=width*o.scale,H=height*o.scale;totalPixels+=W*H;
  if(!width||!height||W>16384||H>16384||totalPixels>64*1024*1024)throw Error('Output exceeds 64 megapixels per batch or 16,384 pixels per side. Use a smaller multiplier or fewer files.');
  if(bytes[24]>8)throw Error('SpriteLift uses 8-bit RGBA. This source has higher bit depth; keep the original or use file conversion to preserve its precision.');
  for(let p=8;p+12<=bytes.length;){const size=bytes.readUInt32BE(p),tag=bytes.toString('ascii',p+4,p+8);if(tag==='acTL')throw Error('Use a static sprite sheet. Animated PNG is not flattened by SpriteLift.');if(size>bytes.length-p-12)throw Error('Invalid PNG chunk.');p+=size+12;}
  if(width%o.cols||height%o.rows)throw Error('The sprite-sheet grid must divide image width and height exactly.');
  const decoded=PNG.sync.read(bytes),result=upscale(decoded.data,width,height,o.scale,o.mode,o.cols,o.rows,{linearLight:!!o.linearLight,antiRinging:!!o.antiRinging});
  const png=PNG.sync.write({width:result.width,height:result.height,data:Buffer.from(result.data)},{colorType:6,inputHasAlpha:true,deflateLevel:6});totalBytes+=png.length;if(totalBytes>256*1024*1024)throw Error('Upscaled output exceeds 256 MB.');
  outputs.push({name:input.name.replace(/\.[^.]+$/,'')+'@'+o.scale+'x.png',base64:png.toString('base64'),image:{engine:'SpriteLift',scale:o.scale,mode:o.mode,cols:o.cols,rows:o.rows,sourceWidth:width,sourceHeight:height,width:W,height:H}});
 }
 parentPort.postMessage({outputs});
}catch(e){parentPort.postMessage({error:e.message});}

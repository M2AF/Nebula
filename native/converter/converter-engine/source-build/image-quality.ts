import {MagickImageCollection,MagickFormat,MagickColor,AlphaAction,Quantum,CompressionMethod} from '@imagemagick/magick-wasm';
import {getHandler} from './src/handlers';
export async function qualityImage(file:{name:string;bytes:Uint8Array},target:string,policy:any){
 const aliases:Record<string,string>={jpg:'jpeg',tif:'tiff'};target=aliases[target]||target;
 const format=({png:MagickFormat.Png,webp:MagickFormat.WebP,jpeg:MagickFormat.Jpeg,tiff:MagickFormat.Tiff,bmp:MagickFormat.Bmp} as any)[target];
 if(!format||!(/\.(png|jpe?g|webp|bmp|tiff?)$/i.test(file.name)))return null;
 const handler=await getHandler('ImageMagick');if(!(handler as any).ready)await handler.init();
 const result=MagickImageCollection.use(images=>{images.read(file.bytes);if(images.length!==1)throw Error('This image is animated or multipage. A quality-preserving single-image conversion would discard frames; use the original or extract frames first.');const image=images[0],warnings:string[]=[];
  const sourceDepth=file.bytes[0]===137&&file.bytes.length>25?file.bytes[24]:image.depth;
  if(sourceDepth>Quantum.depth||sourceDepth>8&&['jpeg','webp','bmp'].includes(target))throw Error('This source has '+sourceDepth+'-bit channels. The selected route would reduce bit depth; keep the original PNG/TIFF or choose a compatible high-depth converter.');
  if(!image.isOpaque&&(target==='jpeg'||policy.flatten)){if(!policy.flatten)throw Error('JPEG cannot preserve transparency. Choose PNG/lossless WebP, or explicitly say “flatten on white” or “flatten on black” for JPEG.');image.backgroundColor=new MagickColor(policy.flatten);image.alpha(AlphaAction.Remove);warnings.push('Transparency was flattened on '+policy.flatten+'.');}
  image.quality=policy.quality??100;
  if(target==='webp'){image.settings.setDefine(MagickFormat.WebP,'lossless',policy.losslessWebp!==false);image.settings.setDefine(MagickFormat.WebP,'exact',true);image.settings.setDefine(MagickFormat.WebP,'alpha-quality',100);image.settings.setDefine(MagickFormat.WebP,'method',6);}
  if(target==='jpeg')image.settings.setDefine('jpeg:sampling-factor','1x1');
  if(target==='png'){image.settings.setDefine(MagickFormat.Png,'color-type',6);image.settings.setDefine(MagickFormat.Png,'bit-depth',sourceDepth>8?16:8);}
  if(target==='tiff')image.setCompression(CompressionMethod.Zip);
  let bytes:Uint8Array|undefined;image.write(format,value=>{bytes=new Uint8Array(value);});if(!bytes?.length)throw Error('Image encoder returned no bytes.');
  return {bytes,name:file.name.replace(/\.[^.]+$/,'')+'.'+(target==='jpeg'?'jpg':target),quality:{route:'direct ImageMagick',encoding:target==='jpeg'||target==='webp'&&policy.losslessWebp===false?'lossy':'lossless',sourceDepth,outputDepth:sourceDepth>8?16:8},warnings};
 });return result;
}

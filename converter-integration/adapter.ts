// Nebula adapter for p2r3/convert. Upstream source and GPL license ship with the engine.
import {ConversionOptions} from './src/main';
import {ConvertPathNode} from './src/FormatHandler';
import {detectFormats} from './src/detectFormat';
import {LoadingToolsText} from './src/ui/AppState';
import {ProgressStore} from './src/ui/ProgressStore';
import {qualityImage} from './nebula-image-quality';
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function ready(){for(let i=0;i<1200;i++){if(LoadingToolsText.value===undefined)return;if(LoadingToolsText.value==='Could not load formats.')throw Error('Conversion tools could not load.');await sleep(100);}throw Error('Conversion tools did not become ready.');}
function candidates(target:string){const aliases:Record<string,string>={jpg:'jpeg',tif:'tiff',text:'txt',markdown:'md',wave:'wav',word:'docx',excel:'xlsx',powerpoint:'pptx'};target=target.toLowerCase().replace(/^\./,'');target=aliases[target]||target;return [...ConversionOptions.entries()].filter(([f])=>f.to&&([f.extension,f.format].some(s=>s.toLowerCase()===target)||(target==='jpeg'&&f.extension==='jpg')));}
(window as any).nebulaConverter={
 async formats(){await ready();return [...new Set([...ConversionOptions.keys()].filter(f=>f.to).map(f=>f.extension))].sort();},
 async convert(inputs:{name:string;base64:string}[],target:string,policy:any={quality:100,losslessWebp:true}){
  await ready();const outputs=[];const targets=candidates(target);if(!targets.length)throw Error('Unsupported output format: '+target+'. Ask for a common extension such as PDF, PNG, JPG, MP3, MP4, DOCX or ZIP.');
  for(const input of inputs){ProgressStore.reset();const bytes=Uint8Array.from(atob(input.base64),c=>c.charCodeAt(0)),file={name:input.name,bytes};const highFidelity=await qualityImage(file,target,policy);if(highFidelity){let binary='';for(let i=0;i<highFidelity.bytes.length;i+=32768)binary+=String.fromCharCode(...highFidelity.bytes.subarray(i,i+32768));outputs.push({name:highFidelity.name,base64:btoa(binary),quality:highFidelity.quality,warnings:highFidelity.warnings});continue;}const sources=detectFormats(file,[...ConversionOptions.keys()].filter(f=>f.from));if(!sources.length)throw Error('Unrecognized input format: '+input.name);let result=null;
   for(const [to,handler]of targets){for(const from of sources){const sourceHandler=ConversionOptions.get(from)!;try{result=await window.tryConvertByTraversing([file],new ConvertPathNode(sourceHandler,from),new ConvertPathNode(handler,to),{settings:{quality:policy.quality??100,...(['mp3','aac','opus','ogg'].includes(target)?{audioBitrate:policy.audioBitrate??320}:{})}});}catch(e){console.warn(e);}if(result)break;}if(result)break;}
   if(!result?.files.length)throw Error('No working conversion path from '+input.name+' to '+target+'. The original file is unchanged.');
   for(const f of result.files){if(!f.bytes?.length)throw Error('Converter produced an empty output.');let binary='';for(let i=0;i<f.bytes.length;i+=32768)binary+=String.fromCharCode(...f.bytes.subarray(i,i+32768));outputs.push({name:f.name,base64:btoa(binary),quality:{route:'format graph',encoding:'best-available'}});}
  }return outputs;
 }
};

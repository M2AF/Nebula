import {basename,extname} from 'node:path';
import {transparencyRequested} from './image-transparency.mjs';

export function backgroundRemovalRequest(text){
  if(/\b(?:do not|don't|never)\s+(?:remove|erase|strip|cut\s+out)\b/i.test(text))return null;
  if(!(transparencyRequested(text)||/\b(?:remove|erase|strip)\s+(?:(?:the|all|these|their)\s+)?backgrounds\b/i.test(text)||/\b(?:cut\s+out|cutout|isolate\s+(?:the\s+)?subject)\b/i.test(text))||/^\s*(?:how|what|why|explain|which|tell me about)\b/i.test(text))return null;
  return {edgeMode:/\b(?:matting|refine\s+(?:the\s+)?edges|color\s+spill|decontaminat\w*)\b/i.test(text)?'matting':'mask'};
}

export class BackgroundRemoval {
  constructor({runtime,onProgress=()=>{}}){Object.assign(this,{runtime,onProgress});}
  async convert(inputs,options,signal){
    const outputs=[];
    for(const input of inputs){
      signal.throwIfAborted();const bytes=Buffer.from(input.base64,'base64');
      if(bytes.length>128*1024*1024)throw Error(input.name+': background removal accepts images up to 128 MB and 100 megapixels.');
      this.onProgress('Removing background locally: '+input.name+' (CPU; first use may download its model)...');
      const result=await this.runtime.process(bytes,{action:'remove-explicit',edgeMode:options.edgeMode,signal,onStatus:this.onProgress});
      if(!result.data.has_transparency||!result.data.has_visible_content)throw Error('Background removal returned no usable cutout. Original preserved.');
      outputs.push({name:basename(input.name,extname(input.name))+'-cutout.png',base64:result.image.toString('base64'),previewBase64:result.preview.toString('base64'),warnings:result.data.warnings||[],quality:{route:'rembg local BiRefNet Lite cutout',encoding:'lossless PNG',model:result.data.model||'birefnet-general-lite',provider:'CPUExecutionProvider',edgeMode:options.edgeMode,width:result.data.width,height:result.data.height}});
    }
    return outputs;
  }
  async close(){await this.runtime.close();}
}

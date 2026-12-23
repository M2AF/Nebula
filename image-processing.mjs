export function conversionTarget(text){const match=text.match(/\b(?:to|into|as)\s+(?:(?:a|an|the)\s+)?(?:(?:lossless|transparent|high-quality)\s+)?\.?(PDF|PNG|JPE?G|WEBP|GIF|MP[34]|WAV|FLAC|OGG|AAC|OPUS|WEBM|MOV|AVI|MKV|DOCX?|XLSX?|PPTX?|EPUB|HTML?|MD|MARKDOWN|TXT|TEXT|CSV|JSON|YAML|YML|XML|ZIP|7Z|TAR|SVG|ICO|BMP|TIFF?|AVIF|HEIC|RTF|ODT|ODS|WOFF2?|TTF|OTF|[a-z0-9]{2,10})(?:\s+(?:file|format))?\b/i);return match?.[1].toLowerCase()||null;}
export const spriteModes=['hybrid','nearest','scale','linear','mitchell','lanczos'];
export function imageProcessingRequest(text){
 if(!/\b(?:upscale|upscaling|enlarge|scale\s+up)\b/i.test(text))return null;
 const grid=text.match(/\b(?:grid|sheet)\s*(?:of|is|:|=)?\s*(\d+)\s*[x×]\s*(\d+)/i),cols=Number(grid?.[1]||text.match(/\b(\d+)\s*(?:columns|cols)\b/i)?.[1]||1),rows=Number(grid?.[2]||text.match(/\b(\d+)\s*rows\b/i)?.[1]||1);
 if(!Number.isInteger(cols)||!Number.isInteger(rows)||cols<1||rows<1||cols>256||rows>256)throw Error('Use a sprite-sheet grid of 1–256 columns and rows.');
 if(/\bgrid\b/i.test(text)&&!grid&&!/\b\d+\s*(?:cols|columns|rows)\b/i.test(text))throw Error('Give the sheet grid as “grid 8x4”, or omit grid for a single image.');
 const body=grid?text.replace(grid[0],''):text,mult=body.match(/\b(\d+(?:\.\d+)?)\s*[x×](?!\s*\d)(?![a-z])/i)||body.match(/\b(?:by|factor)\s+(\d+(?:\.\d+)?)/i)||body.match(/\b(\d+(?:\.\d+)?)\s*times\b/i);
 if(/\d+\s*%/.test(body))throw Error('Use a scale multiplier such as 2x, 4x or 8x instead of a percentage.');
 if(!mult&&/\bto\s+\d+\s*[x×]\s*\d+/i.test(body))throw Error('Use a scale multiplier such as 2x, 4x or 8x, rather than target dimensions.');
 const scale=Number(mult?.[1]||(/\bdouble\b/i.test(body)?2:/\btriple\b/i.test(body)?3:8));
 let mode=/\bnearest\b|pixel[- ]exact/i.test(text)?'nearest':/\bscalenx\b/i.test(text)?'scale':/\b(?:bilinear|linear)\b/i.test(text)?'linear':/\b(?:bicubic|mitchell)\b/i.test(text)?'mitchell':/\b(?:lanczos|smooth|photo)\b/i.test(text)?'lanczos':'hybrid';
 if(/\bxbrz\b/i.test(text))throw Error('The bundled SpriteLift preset supports Crisp, Nearest, ScaleNx, Linear, Mitchell and Lanczos. xBRZ needs an additional library and is not included.');
 if(!Number.isInteger(scale)||scale<2||scale>8)throw Error('Choose an integer upscale multiplier from 2x to 8x.');
 if(['hybrid','scale'].includes(mode)&&![2,3,4,6,8].includes(scale))throw Error('Crisp and ScaleNx support 2x, 3x, 4x, 6x and 8x.');
 let target=conversionTarget(body.replace(/\b(?:to|into|as)\s+\d+(?:\.\d+)?\s*[x×](?!\s*\d)/ig,''));if(target&&/^\d+x\d*$/i.test(target))target=null;
 if(/\bconvert\b/i.test(text)&&!target)return {question:'Which output format should I use after upscaling? Keep the files attached and send, for example, “Upscale 4x and convert to WebP”.'};
 target||='png';return {scale,mode,cols,rows,target,linearLight:mode==='lanczos',antiRinging:mode==='lanczos'};
}

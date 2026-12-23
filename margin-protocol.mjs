import {readFile} from 'node:fs/promises';import {createHash} from 'node:crypto';import {join} from 'node:path';import {fileURLToPath} from 'node:url';
export const marginOrigin='nebula-margin://app';
// The embedded adapter accepts host messages only from this parent origin. Desktop's file:// window posts as 'null';
// the phone page passes its own http origin.
const originCheck="event.origin!=='null'";
/**
 * Margin's embedded page: the original app with the host adapter and spelling/writing scripts inlined, plus its CSP.
 * Returns {files: Map(name -> [body, type]), csp}. Desktop (hostOrigin 'null', images on nebula-margin:) is unchanged.
 */
export async function buildMarginPage({root=fileURLToPath(new URL('./',import.meta.url)),hostOrigin='null',imageSource='nebula-margin:'}={}){
 const [source,adapterSource,scroll,mark,wordmark,spellCore,spellUi,spellCss]=await Promise.all([readFile(join(root,'native/margin/index.html'),'utf8'),readFile(new URL('./margin-embedded.js',import.meta.url),'utf8'),readFile(new URL('./margin-scroll.js',import.meta.url),'utf8'),readFile(join(root,'native/margin/mark.png')),readFile(join(root,'native/margin/wordmark.png')),readFile(new URL('./spelling-core.mjs',import.meta.url),'utf8'),readFile(new URL('./spelling-ui.mjs',import.meta.url),'utf8'),readFile(new URL('./spelling.css',import.meta.url),'utf8')]);
 if(!adapterSource.includes(originCheck))throw Error('Margin integration could not identify its host origin check.');
 if(typeof hostOrigin!=='string'||!(hostOrigin==='null'||/^https?:\/\/[^/\s'"\\]+$/.test(hostOrigin)))throw Error('Invalid Margin host origin.');
 const adapter=hostOrigin==='null'?adapterSource:adapterSource.replace(originCheck,'event.origin!=='+JSON.stringify(hostOrigin).replaceAll('"',"'"));
 // Keep the original complete app intact on disk. The host owns its file dialogs and close confirmation.
 const original="window.addEventListener('beforeunload',e=>{persist();if(dirty()){e.preventDefault();e.returnValue=''}});";
 if(!source.includes(original))throw Error('Margin integration could not identify its document-close handler.');
 const [writingUi,writingCss,proJs,proCss]=await Promise.all([readFile(new URL('./writing-ui.mjs',import.meta.url),'utf8'),readFile(new URL('./writing.css',import.meta.url),'utf8'),readFile(new URL('./margin-pro.js',import.meta.url),'utf8'),readFile(new URL('./margin-pro.css',import.meta.url),'utf8')]);
 const html=source.replace(original,()=>"window.addEventListener('beforeunload',persist);").replace('</head>',()=>'<style>'+spellCss+writingCss+proCss+'</style></head>').replace(/<\/body>\s*<\/html>\s*$/,()=>'<script>'+spellCore.replace(/^export /gm,'')+'</script><script>'+spellUi.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'</script><script>'+writingUi.replace(/^export /gm,'')+'</script><script>'+adapter+'</script><script>'+scroll+'</script><script>'+proJs+'</script></body></html>');
 // Browsers hash script text after turning CRLF into LF, so a file saved with Windows line endings still matches.
 const hashes=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>"'sha256-"+createHash('sha256').update(m[1].replace(/\r\n?/g,'\n')).digest('base64')+"'");
 const csp="default-src 'none'; script-src "+hashes.join(' ')+"; style-src 'unsafe-inline'; img-src "+imageSource+" https: data: blob:; font-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
 return {csp,files:new Map([['index.html',[html,'text/html;charset=utf-8']],['mark.png',[mark,'image/png']],['wordmark.png',[wordmark,'image/png']]])};
}
export async function installMarginProtocol(protocol,{root=fileURLToPath(new URL('./',import.meta.url))}={}){
 const {csp,files}=await buildMarginPage({root});
 const assets=new Map([...files].map(([name,asset])=>[marginOrigin+'/'+name,asset]));
 protocol.handle('nebula-margin',request=>{const asset=assets.get(request.url);return new Response(asset?.[0]||'Not found',{status:asset?200:404,headers:{'Content-Type':asset?.[1]||'text/plain','Content-Security-Policy':csp}});});
}

import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {safeAssetPath} from './sdk/nebula-app-sdk/manifest.mjs';
const mime=path=>({'html':'text/html;charset=utf-8','js':'text/javascript;charset=utf-8','mjs':'text/javascript;charset=utf-8','css':'text/css;charset=utf-8','json':'application/json','svg':'image/svg+xml','png':'image/png','jpg':'image/jpeg','jpeg':'image/jpeg','gif':'image/gif','webp':'image/webp','woff':'font/woff','woff2':'font/woff2','wasm':'application/wasm','txt':'text/plain;charset=utf-8'}[path.split('.').pop()]||'application/octet-stream');
const notFound={status:404,body:'Not found',headers:{'Content-Type':'text/plain'}};
/**
 * One signed app file or native artifact, shared by the desktop nebula-app:// protocol and the phone bridge.
 * `path` is already decoded and relative to the app. Returns {status, body, headers}.
 */
export async function sdkAppAsset(app,path,{nativeArtifacts,search=''}={}){
  if(!app||!safeAssetPath(path))return notFound;
  if(path.startsWith('_artifacts/')){
    if(app.manifest.sdk!==2||search||!nativeArtifacts)return notFound;
    const artifact=await nativeArtifacts.get(app.id,path.slice('_artifacts/'.length)).catch(()=>null);
    if(!artifact)return notFound;
    return {status:200,body:artifact.data,headers:{'Content-Type':artifact.mime,'Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'}};
  }
  if(!app.assets.has(path))return notFound;
  const network=(app.manifest.permissions?.network||[]).join(' '),csp=`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${network}; font-src 'self' data:; connect-src 'self' ${network}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`;
  try{return {status:200,body:await readFile(join(app.dir,path)),headers:{'Content-Type':mime(path),'Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'}};}catch{return notFound;}
}
export function installSdkProtocol(protocol,apps,{nativeArtifacts}={}){
  const map=new Map(apps.map(app=>[app.id,app]));
  protocol.handle('nebula-app',async request=>{let url,path;try{url=new URL(request.url);path=decodeURIComponent(url.pathname.slice(1));}catch{return new Response('Bad request',{status:400});}
    const app=map.get(url.hostname);if(request.method!=='GET'||!app||url.username||url.password||url.port)return new Response('Not found',{status:404});
    const {status,body,headers}=await sdkAppAsset(app,path,{nativeArtifacts,search:url.search});
    return new Response(body,{status,headers});
  });
}

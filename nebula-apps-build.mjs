import {readFile,readdir,lstat} from 'node:fs/promises';
import {basename,join,relative,resolve} from 'node:path';
import {homedir} from 'node:os';
import {encodeAppBundle,appIds} from './nebula-apps.mjs';

// An editor build made from the upstream release still carries its own name and links: craft-build.mjs records the branding it applied.
async function requireBranded(root,manifest){const m=JSON.parse(await readFile(join(root,manifest),'utf8'));if(!m.branding)throw Error(manifest+' is an unbranded build. Rebuild it with craft-build.mjs.');}

/** Replaces this PC's Windows user name in `Users\\<name>` paths (compiler debug text, examples) with x's. Same length, so WebAssembly stays valid. */
export function hideUserName(bytes,name=basename(homedir())){
  const out=Buffer.from(bytes);
  for(const lead of ['Users\\','Users\\\\','Users/']){
    const needle=Buffer.from(lead+name);
    for(let at=out.indexOf(needle);at>=0;at=out.indexOf(needle,at+needle.length))if(!/[\w-]/.test(String.fromCharCode(out[at+needle.length])))out.fill('x',at+lead.length,at+needle.length);
  }
  return out;
}

export const pdfAppModules=['pdf-documents.mjs','pdf-worker.mjs','pdf-engine.mjs','pdf-ocr.mjs','pdf-signatures.mjs','pdf-export.mjs'];
export const pdfAppDependencies=['mupdf','tesseract.js','pdf-lib','node-forge','fflate','@signpdf/placeholder-pdf-lib','@signpdf/signer-p12','@signpdf/signpdf'];
export async function dependencyNames(root,names,result=new Set()) {
  for(const name of names){if(result.has(name))continue;result.add(name);const pkg=JSON.parse(await readFile(join(root,'node_modules',name,'package.json'),'utf8'));await dependencyNames(root,Object.keys(pkg.dependencies||{}),result);}
  return result;
}
export async function collectAppFiles(id,{root=resolve('.'),office=process.env.AGENT_OFFICE_DIR||join(homedir(),'Documents','agent-office')}={}) {
  if(!appIds.includes(id))throw Error('Unknown Nebula app.');const files={};
  async function add(base,path){const source=join(base,path),info=await lstat(source);if(info.isSymbolicLink())throw Error('Add-on builds cannot include symlinks: '+source);
    if(info.isDirectory()){for(const name of (await readdir(source)).sort()){if(name==='.git'||name==='tests'||name==='test'||name.endsWith('.map'))continue;await add(base,join(path,name));}}
    else if(info.isFile())files[path.replaceAll('\\','/')]=hideUserName(await readFile(source)).toString('base64');
  }
  if(id==='margin-markdown')await add(root,'native/margin');
  if(id==='margin-photoshoot')await add(root,'native/margin-photoshoot');
  // The editor builds come from `npm run build:margin-video` / `build:margin-word` (craft-build.mjs: pinned sources with
  // Nebula's branding); refuse to package without them, or with an unbranded build.
  if(id==='margin-video'){for(const name of ['filmcraft_web.js','filmcraft_web_bg.wasm','audio-worklet.js','filmcraft.json','licenses/NOTICE'])if(!await lstat(join(root,'native/margin-video',name)).catch(()=>null))throw Error('Run npm run build:margin-video before packaging Margin Videoshoot.');await requireBranded(root,'native/margin-video/filmcraft.json');await add(root,'native/margin-video');}
  if(id==='margin-word'){for(const name of ['wordcraft_web.js','wordcraft_web_bg.wasm','wordcraft.json','licenses/NOTICE'])if(!await lstat(join(root,'native/margin-word',name)).catch(()=>null))throw Error('Run npm run build:margin-word before packaging Margin Word.');await requireBranded(root,'native/margin-word/wordcraft.json');await add(root,'native/margin-word');}
  // The e-book engine (foliate-js) is vendored in git by `npm run fetch:foliate`; foliate.json pins it.
  if(id==='margin-ebooks'){for(const name of ['index.html','margin-ebooks.js','foliate.json','foliate/view.js','foliate/LICENSE'])if(!await lstat(join(root,'native/margin-ebooks',name)).catch(()=>null))throw Error('Margin E-Books is incomplete: run npm run fetch:foliate.');await add(root,'native/margin-ebooks');}
  if(id==='margin-pdf'){
    for(const name of pdfAppModules)await add(root,name);await add(root,'native/pdf-ocr');
    for(const name of await dependencyNames(root,pdfAppDependencies))await add(root,'node_modules/'+name);
    files['package.json']=Buffer.from(JSON.stringify({name:id,type:'module'})).toString('base64');
  }
  if(id==='agent-office'){
    const pkg=JSON.parse(await readFile(join(office,'package.json'),'utf8'));if(pkg.name!=='agent-office')throw Error('Choose an Agent Office checkout.');
    for(const path of ['package.json','LICENSE','README.md','server','public','mcp','hooks','node_modules/three/package.json','node_modules/three/LICENSE','node_modules/three/build','node_modules/three/examples/jsm']){
      if(['LICENSE','README.md','hooks'].includes(path)&&!await lstat(join(office,path)).catch(()=>null))continue;
      await add(office,path);
    }
  }
  return files;
}
export async function appBundle(id,options){return encodeAppBundle(await collectAppFiles(id,options));}

// PDF dependencies used by a core feature stay in core. Everything else moves into the add-on.
// The host reopens PDF exports from Word and Photoshoot even without Margin PDF.
const coreSharedDependencies = new Set(['fflate','mupdf']);
export async function pdfOnlyDependencies(root){
  const pkg=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
  const core=await dependencyNames(root,Object.keys(pkg.dependencies).filter(name=>!pdfAppDependencies.includes(name)||coreSharedDependencies.has(name)));
  return [...await dependencyNames(root,pdfAppDependencies)].filter(name=>!core.has(name));
}

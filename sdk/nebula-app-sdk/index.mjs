import {readFile,lstat,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createPrivateKey} from 'node:crypto';
import Ajv from 'ajv';
import {manifestFile,safeAssetPath,validateManifest} from './manifest.mjs';
import {signPackage} from './format.mjs';
export {defineManifest,validateManifest} from './manifest.mjs';
export {verifyPackage,packageHeader,rawPublicKey,keyId} from './format.mjs';
export async function readProject(directory){
  const root=resolve(directory),manifest=validateManifest(JSON.parse(await readFile(join(root,manifestFile),'utf8'))),files={};let bytes=0,count=0;
  const ajv=new Ajv({strict:false,validateFormats:false});for(const tool of manifest.agent?.tools||[])ajv.compile(tool.parameters);
  async function add(path){if(!safeAssetPath(path)||path==='nebula-sdk.js')throw Error('Unsafe or reserved app asset path: '+path);const source=join(root,path),info=await lstat(source);if(info.isSymbolicLink())throw Error('App assets cannot be symbolic links.');
    if(info.isDirectory()){for(const name of (await readdir(source)).sort()){if(name.startsWith('.')||['node_modules','test','tests','__pycache__'].includes(name))continue;await add(path+'/'+name);}}
    else if(info.isFile()){if(/\.(?:pem|p12|pfx|key)$/i.test(path)||path.split('/').some(part=>part.startsWith('.')))throw Error('Do not package keys, credentials or hidden files.');bytes+=info.size;count++;if(bytes>256*1024*1024||count>20000)throw Error('App assets exceed package limits.');files[path]=(await readFile(source)).toString('base64');}
  }
  for(const path of manifest.files)await add(path);
  if(!Object.hasOwn(files,manifest.ui.entry))throw Error('The UI entry is not included by manifest.files.');
  files['nebula-sdk.js']=(await readFile(new URL('./browser.mjs',import.meta.url))).toString('base64');return {root,manifest,files,bytes,count};
}
export async function buildApp(directory,{keyFile,privateKey}={}){const project=await readProject(directory);const key=privateKey||createPrivateKey(await readFile(keyFile));return {...signPackage({...project,privateKey:key}),manifest:project.manifest};}

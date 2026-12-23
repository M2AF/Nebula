import {readFile,writeFile,mkdir,rename,lstat} from 'node:fs/promises';
import Ajv from 'ajv';
import {join} from 'node:path';
import {appIds} from './nebula-apps.mjs';
import {packageHeader,verifyPackage,sha256,keyId} from './sdk/nebula-app-sdk/format.mjs';
import {blenderNativeAppId,nativeSdkVersion} from './sdk/nebula-app-sdk/manifest.mjs';
export const grantHash=manifest=>sha256(JSON.stringify(manifest.sdk===nativeSdkVersion
  ? {sdk:manifest.sdk,permissions:manifest.permissions,native:manifest.native,agent:manifest.agent,skill:manifest.skill}
  : {permissions:manifest.permissions||{},tools:manifest.agent?.tools||[]}));
const validateTools=manifest=>{const ajv=new Ajv({strict:false,validateFormats:false});for(const tool of manifest?.agent?.tools||[])ajv.compile(tool.parameters);};
export class AppPublisherTrust{
  constructor(root,pinnedKey,{supportsNative=()=>false}={}){this.root=root;this.pinnedKey=pinnedKey;this.records={};this.file=join(root,'trusted-app-publishers.json');this.supportsNative=supportsNative;
    this.resolve=({id})=>appIds.includes(id)||id===blenderNativeAppId?this.pinnedKey:this.records[id]?.publicKey;
    this.resolve.check=pkg=>{this.checkNative(pkg);if(pkg.manifest&&this.records[pkg.id]?.grants!==grantHash(pkg.manifest))throw Error('App permissions changed. Install the signed update from Settings to review its permissions.');validateTools(pkg.manifest);};
  }
  checkNative(pkg){
    if(pkg.manifest?.sdk!==nativeSdkVersion)return;
    if(pkg.publicKey!==this.pinnedKey)throw Error('The native Blender app requires the official Nebula signing key.');
    if(!this.supportsNative(pkg.manifest.native))throw Error('This Nebula build does not support the Blender native adapter yet.');
  }
  async load(){try{const data=JSON.parse(await readFile(this.file,'utf8'));if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid app trust store.');this.records=data;}catch(error){if(error.code!=='ENOENT')this.error='App publisher trust could not be read. Developer apps are disabled until you reinstall and review them; existing app data is preserved.';}return this;}
  async inspect(file){
    // A self-signature establishes identity, not trust. The caller shows an explicit native install prompt.
    const info=await lstat(file);if(!info.isFile()||info.size>128*1024*1024)throw Error('Invalid or oversized add-on file.');
    const text=await readFile(file,'utf8'),header=packageHeader(text);
    const pkg=verifyPackage(text,appIds.includes(header.name)||header.name===blenderNativeAppId?this.pinnedKey:header.publicKey);
    this.checkNative(pkg);
    validateTools(pkg.manifest);
    const record=this.records[pkg.id],review=!!pkg.manifest&&(!record||record.publicKey!==pkg.publicKey||record.grants!==grantHash(pkg.manifest));
    return {...pkg,text,review,previousKeyId:record?keyId(record.publicKey):null};
  }
  async approve(pkg){if(!pkg.manifest)return;this.checkNative(pkg);const next={...this.records,[pkg.id]:{publicKey:pkg.publicKey,grants:grantHash(pkg.manifest),publisher:pkg.manifest.publisher,approvedAt:Date.now()}};
    await mkdir(this.root,{recursive:true});await writeFile(this.file+'.tmp',JSON.stringify(next,null,2)+'\n');await rename(this.file+'.tmp',this.file);this.records=next;
  }
}

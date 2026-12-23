import {createHash} from 'node:crypto';
import {stat} from 'node:fs/promises';
import {basename,extname,isAbsolute} from 'node:path';
export class EverythingSearch {
 constructor({native,openPath}){Object.assign(this,{native,openPath});this.results=new Map();}
 async status(){try{return await this.native.everythingStatus();}catch(error){return {available:false,detail:error.message};}}
 async search(query,kind='any',limit=30){
  if(typeof query!=='string'||query.trim().length<2||query.length>300||/[\x00-\x1f"<>|!*?]/.test(query)||query.includes(':')&&!/^[A-Za-z]:[\\/]/.test(query))throw Error('Use a filename, folder name or local path (2–300 characters), without Everything search operators.');
  if(!['any','file','folder','app'].includes(kind)||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid indexed search options.');
  const result=await this.native.everythingSearch(query.trim(),kind,limit);
  if(!result.available)throw Error(result.detail||'Open the normal edition of Everything to enable indexed PC search. The Lite edition does not support its SDK.');
  const matches=[];for(const raw of result.results||[]){if(typeof raw.path!=='string'||!isAbsolute(raw.path)||!['file','folder'].includes(raw.kind))continue;const id=createHash('sha256').update(raw.path.toLowerCase()).digest('hex').slice(0,24);const item={id,name:basename(raw.path),path:raw.path,kind:raw.kind};this.results.set(id,item);matches.push(item);}while(this.results.size>1000)this.results.delete(this.results.keys().next().value);
  return {source:'Everything',results:matches,total:result.total,truncated:result.total>matches.length};
 }
 details(id){const item=this.results.get(id);if(!item)throw Error('Search for the file or folder first.');if(item.kind==='file'&&/\.(?:exe|com|cmd|bat|ps1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|scr|lnk|url|reg|cpl|msc|jar|dll|py|pl|sh)$/i.test(item.path))throw Error('This file can execute code. Use the application launcher or your workspace tools instead.');return {title:'Open '+item.name,detail:item.path,undoable:false,permissionIdentity:'indexed:'+id};}
 async open(id){this.details(id);const item=this.results.get(id),info=await stat(item.path);if((item.kind==='folder'&&!info.isDirectory())||(item.kind==='file'&&!info.isFile()))throw Error('Search result changed or is no longer available. Search again.');const error=await this.openPath(item.path);if(error)throw Error(error);return {opened:true,...item};}
 tools(){const tool=(name,description,properties,required,risk,run,describe)=>({hidden:true,risk,definition:{type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}},run:async a=>({data:await run(a)}),describe});return [
  tool('everything_status','Check whether Everything indexed search is available locally.',{},[],'read',()=>this.status()),
  tool('pc_find','Find local files and folders by name through the running Everything index. Returns bounded metadata and opaque result IDs, not file contents. No content search or search operators.',{query:{type:'string',minLength:2,maxLength:300},kind:{type:'string',enum:['any','file','folder']},limit:{type:'integer',minimum:1,maximum:100}},['query'],'read',a=>this.search(a.query,a.kind,a.limit)),
  tool('pc_open','Open a document or folder previously returned by pc_find, using its result ID. Executables/scripts/shortcuts must use app_open instead.',{id:{type:'string',minLength:1,maxLength:100}},['id'],'external',a=>this.open(a.id),a=>this.details(a.id))
 ];}
}

import { readdir,stat,readFile,writeFile,rename,mkdir } from 'node:fs/promises';
import { join,extname,basename,resolve,dirname } from 'node:path';
import { createHash } from 'node:crypto';

export class DesktopApps {
  constructor({roots,openPath,pick,file,readShortcut=()=>({}),packaged=async()=>({apps:[]}),openPackaged,known=[],indexedSearch}){Object.assign(this,{roots,openPath,pick,file,readShortcut,packaged,openPackaged,known,indexedSearch});this.apps=new Map();}
  async init(){if(this.file)try{const paths=JSON.parse(await readFile(this.file,'utf8'));if(!Array.isArray(paths)||paths.length>1000)throw Error('Invalid saved applications.');for(const path of paths){if(typeof path!=='string'||! /\.(exe|lnk)$/i.test(path))throw Error('Invalid saved application.');const entry=this.entry(path);this.apps.set(entry.id,{...entry,chosen:true});}}catch(error){if(error.code!=='ENOENT'){this.apps.clear();this.error='Saved application catalog could not be read; original file preserved: '+error.message;}}return this;}
  async persist(){if(this.error)throw Error(this.error);if(!this.file)return;await mkdir(dirname(this.file),{recursive:true});await writeFile(this.file+'.tmp',JSON.stringify([...this.apps.values()].filter(a=>a.chosen).map(a=>a.path)));await rename(this.file+'.tmp',this.file);}
  details(id){const app=this.apps.get(id);if(!app)throw Error('Application not found. Search installed apps first.');let detail;if(app.aumid)detail='Windows packaged application: '+app.aumid;else {const link=/\.lnk$/i.test(app.path)?this.readShortcut(app.path):{target:app.path,args:''};if(!/\.exe$/i.test(link.target||''))throw Error('Application shortcut no longer targets an executable.');detail=[app.path,link.target,link.args||''].join('\n');}return {title:'Open '+app.name,detail,undoable:false,permissionIdentity:createHash('sha256').update(detail).digest('hex')};}
  entry(path){path=resolve(path);return {id:createHash('sha256').update(path.toLowerCase()).digest('hex').slice(0,24),name:basename(path,extname(path)),path};}
  async discover(){
    const found=new Map();let count=0;
    const walk=async(dir,depth)=>{if(depth>6||count>5000)return;for(const file of await readdir(dir,{withFileTypes:true}).catch(()=>[])){
      if(++count>5000)break;const path=join(dir,file.name);
      if(file.isDirectory())await walk(path,depth+1);
      else if(file.isFile()&&/\.(lnk|exe)$/i.test(file.name)){
        // Start-menu links to docs/folders are not applications. Never expose script shortcuts.
        if(/\.lnk$/i.test(path)){try {const link=this.readShortcut(path);if(!/\.exe$/i.test(link.target||''))continue;}catch{continue;}}
        const app=this.entry(path);found.set(app.id,app);
      }
    }};
    for(const root of this.roots)await walk(root,0);
    const registered=await this.packaged().catch(()=>({apps:[]}));for(const app of registered.apps||[])if(typeof app.name==='string'&&/^[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/.test(app.aumid||'')){const id=createHash('sha256').update('packaged:'+app.aumid).digest('hex').slice(0,24);found.set(id,{id,name:app.name,aumid:app.aumid});}
    for(const app of this.apps.values())if(app.chosen)found.set(app.id,app);
    for(const app of this.known){if(!foundHasName(found,app.name)&&(await stat(app.path).catch(()=>null))?.isFile()){const entry=this.entry(app.path);found.set(entry.id,{...entry,name:app.name});}}
    this.apps=found;return this.list('');
  }
  async search(query=''){await this.discover();let matches=this.list(query);if(!matches.length&&query.trim()&&this.indexedSearch){const result=await this.indexedSearch(query,'app').catch(()=>({results:[]}));for(const item of result.results||[]){if(!/\.(exe|lnk)$/i.test(item.path)||/(?:^|[\\/])(?:unins\w*|uninstall|setup|update|crash\w*)\.exe$/i.test(item.path))continue;try{if(/\.lnk$/i.test(item.path)&&!/\.exe$/i.test(this.readShortcut(item.path).target||''))continue;const app=this.entry(item.path);this.apps.set(app.id,app);}catch{}}matches=this.list(query);}return matches;}
  list(query='',limit=30){if(typeof query!=='string'||query.length>200||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Use an app name and limit from 1 to 100.');return [...this.apps.values()].filter(app=>app.name.toLowerCase().includes(query.toLowerCase())).sort((a,b)=>a.name.localeCompare(b.name)).slice(0,limit).map(({id,name})=>({id,name}));}
  async choose(){const path=await this.pick();if(!path)return {cancelled:true};if(!/\.(exe|lnk)$/i.test(path)||(await stat(path)).isDirectory())throw Error('Choose an application executable or shortcut.');if(/\.lnk$/i.test(path)&&!/\.exe$/i.test(this.readShortcut(path).target||''))throw Error('Choose a shortcut to an application.');const app={...this.entry(path),chosen:true};this.apps.set(app.id,app);await this.persist();return {id:app.id,name:app.name};}
  async open(id){const app=this.apps.get(id);if(!app)throw Error('Application not found. Search installed apps or choose it in Desktop tools.');if(app.aumid){await this.openPackaged(app.aumid);return {opened:true,id:app.id,name:app.name};}if(!(await stat(app.path)).isFile())throw Error('Application is no longer installed. Refresh the app list.');const error=await this.openPath(app.path);if(error)throw Error(error);return {opened:true,id:app.id,name:app.name};}
}
function foundHasName(found,name){return [...found.values()].some(a=>a.name.toLowerCase()===name.toLowerCase());}

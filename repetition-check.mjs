import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runWorkspace } from './workspace-tools.mjs';
import { repetitionStats } from './repetition-report.mjs';
const root=await mkdtemp(join(tmpdir(),'nebula-repetition-'));
try {
 let source=execFileSync('git',['show','c1196fe:workspace-tools.mjs'],{encoding:'utf8'});
 source=source.replace(/from '\.\/([^']+)'/g,(_,name)=>"from '"+pathToFileURL(join(process.cwd(),name)).href+"'");
 const file=join(root,'baseline.mjs');await writeFile(file,source);
 const baseline=await import(pathToFileURL(file));
 const content='export function label(n) { return "Result:" + n; }';
 const args={path:'format.mjs',old_text:content.replaceAll('"','\\"'),new_text:'export function label(n) { return "Result: " + n; }'};
 for(const [name,run] of [['baseline',baseline.runWorkspace],['candidate',runWorkspace]]) {
  const dir=join(root,name);await (await import('node:fs/promises')).mkdir(dir);
  await writeFile(join(dir,'format.mjs'),content);
  const events=[];
  for(let i=0;i<3;i++){
   try{await run(dir,'workspace_edit',args);events.push({name:'workspace_edit',args,ok:true});break;}
   catch(error){events.push({name:'workspace_edit',args,ok:false,error:error.message});}
  }
  const stats=repetitionStats(events);
  if(name==='baseline')assert.equal(stats.repeats,2);else assert.equal(stats.repeats,0);
  console.log(JSON.stringify({name,...stats,passed:events.at(-1).ok}));
 }
} finally {await rm(root,{recursive:true,force:true,maxRetries:5});}

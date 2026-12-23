import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {planWorkspaceEdit,runWorkspace,matchEdit} from './workspace-tools.mjs';

for(const eol of ['\n','\r\n']){
 test('one transport newline layer preserves replacement bytes and '+JSON.stringify(eol)+' endings',async t=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-transport-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const old='export function add(a, b) { return a - b; }';
  const replacement='export function add(a, b) { return a + b; }';
  const path='math.mjs';await writeFile(join(root,path),old+eol);
  const args={path,old_text:old+'\\n',new_text:replacement+'\\n'};
  await planWorkspaceEdit(root,'workspace_edit',args);
  assert.equal(await readFile(join(root,path),'utf8'),old+eol,'precheck writes nothing');
  let writes=0;
  await runWorkspace(root,'workspace_edit',args,{beforeWrite:()=>writes++});
  assert.equal(writes,1);
  assert.equal(await readFile(join(root,path),'utf8'),replacement+eol);
 });
}
test('an ambiguous transport match still fails before any write',async t=>{
 const root=await mkdtemp(join(tmpdir(),'nebula-transport-ambiguous-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const content='same\nsame\n';await writeFile(join(root,'note.txt'),content);
 const args={path:'note.txt',old_text:'same\\n',new_text:'changed\\n'};
 await assert.rejects(planWorkspaceEdit(root,'workspace_edit',args),/not found|matches/);
 let writes=0;
 await assert.rejects(runWorkspace(root,'workspace_edit',args,{beforeWrite:()=>writes++}));
 assert.equal(writes,0);assert.equal(await readFile(join(root,'note.txt'),'utf8'),content);
});
test('literal backslash escapes stay literal when the original text matches exactly',()=>{
 const old='const pattern = /\\\\n/;', replacement='const pattern = /\\\\t/;';
 assert.deepEqual(matchEdit(old,old,replacement),{old,new:replacement});
});
test('an already-present replacement gives factual retry guidance without a successful edit or write',async t=>{
 const root=await mkdtemp(join(tmpdir(),'nebula-edit-present-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const old='export function add(a, b) { return a - b; }';
 const replacement='export function add(a, b) { return a + b; }';
 await writeFile(join(root,'math.mjs'),replacement+'\n');
 const args={path:'math.mjs',old_text:old,new_text:replacement};
 const hint=/replacement.*already|already.*(?:file|present|appears)/i;
 await assert.rejects(planWorkspaceEdit(root,'workspace_edit',args),hint);
 let writes=0;await assert.rejects(runWorkspace(root,'workspace_edit',args,{beforeWrite:()=>writes++}),hint);
 assert.equal(writes,0);assert.equal(await readFile(join(root,'math.mjs'),'utf8'),replacement+'\n');
});

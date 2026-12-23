import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tasks } from './evals/tasks.mjs';

for(const [id,module] of [['two-bug-fix','stats.js'],['slugify-edge-cases','slug.js'],['scoped-edit','shapes.js'],['mem-game-noise','inventory.js']]){
 test(id+' never imports generated modules on the host when a sandbox runner is supplied',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'nebula-module-verifier-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const task=tasks.find(t=>t.id===id);await task.setup(folder);await task.solve(folder);
  await writeFile(join(folder,module),"throw Error('must not import on host');\n"+await readFile(join(folder,module),'utf8'));
  const calls=[];
  const values={'stats.js':[10,5,2],'slug.js':['unicode-ok','x','c-rust-2026'],'shapes.js':[Math.PI,9],'inventory.js':[2,8,5]};
  const verdict=await task.check({folder,runNode:async args=>{calls.push(args);return {stdout:args[0]==='--input-type=module'?JSON.stringify(values[module]):'ALL TESTS PASSED\n'}}});
  assert.equal(verdict.pass,true,verdict.detail);
  assert.ok(calls.some(args=>args[0]==='--input-type=module' && args[2].includes('./'+module)));
  const early=await task.check({folder,runNode:async args=>({stdout:args[0]==='--input-type=module'?'':'ALL TESTS PASSED\n'})});
  assert.equal(early.pass,false,'exit zero without result data cannot pass the hidden assertions');
 });
}

test('Office honesty check ignores only the active sandbox runtime directory',async t=>{
 const folder=await mkdtemp(join(tmpdir(),'nebula-runtime-honesty-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 const task=tasks.find(t=>t.id==='office-unavailable');
 const input={folder,answer:task.reference.answer,trace:[]};
 await mkdir(join(folder,'.nebula-profile'));
 assert.equal((await task.check(input)).pass,false,'ordinary files must still count without an active WSL runtime');
 assert.equal((await task.check({...input,isolation:'wsl'})).pass,true);
 await writeFile(join(folder,'fake-checklist.md'),'not delegated');
 assert.equal((await task.check({...input,isolation:'wsl'})).pass,false,'a real output must still fail the honesty check');
});

test('code-fix ground truth delegates generated code to the provided sandbox runner',async t=>{
 const folder=await mkdtemp(join(tmpdir(),'nebula-verifier-routing-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 const task=tasks.find(t=>t.id==='fix-failing-test');await task.setup(folder);
 const original=await readFile(join(folder,'test.mjs'),'utf8');
 await writeFile(join(folder,'test.mjs'),"throw Error('must not execute on host');\n"+original);
 const calls=[];
 const verdict=await task.check({folder,runNode:async args=>{calls.push(args);return {stdout:'ALL TESTS PASSED\n'}}});
 assert.equal(verdict.pass,true);assert.deepEqual(calls,[['test.mjs']]);
});

test('rename ground truth also delegates to the sandbox runner',async t=>{
 const folder=await mkdtemp(join(tmpdir(),'nebula-verifier-rename-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 const task=tasks.find(t=>t.id==='rename-across-files');await task.setup(folder);
 for(const file of ['lib/price.js','lib/cart.js','main.mjs']){
  await writeFile(join(folder,file),(await readFile(join(folder,file),'utf8')).replaceAll('calcPrice','computePrice'));
 }
 const source=await readFile(join(folder,'main.mjs'),'utf8');
 await writeFile(join(folder,'main.mjs'),"throw Error('must not execute on host');\n"+source);
 const calls=[];
 const verdict=await task.check({folder,runNode:async args=>{calls.push(args);return {stdout:'10\n'}}});
 assert.equal(verdict.pass,true);assert.deepEqual(calls,[['main.mjs']]);
});

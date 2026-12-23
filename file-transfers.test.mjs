import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,symlink,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {FileTransfers,transferInfo,transferRead,scopedWorkspaceFile,transferChunk,uploadLimit} from './file-transfers.mjs';
async function fixture(t){const root=await mkdtemp(join(tmpdir(),'nebula-transfers-'));const options={file:join(root,'index.json'),staging:join(root,'staging')};const store=await new FileTransfers(options).init();t.after(async()=>{await store.close();await rm(root,{recursive:true,force:true});});return {root,store,options};}
test('chunked uploads preserve original binary bytes and safe names, survive reload, and stay scoped to their chat',async t=>{
 const {root,store,options}=await fixture(t);const bytes=Buffer.alloc(transferChunk*3+17);for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
 const begin=await store.begin({name:'../../original.bin',size:bytes.length,scope:'chat',chatId:'one'},join(root,'uploads'));
 for(let offset=0;offset<bytes.length;offset+=transferChunk)await store.chunk(begin.id,offset,bytes.subarray(offset,offset+transferChunk).toString('base64'));
 const result=await store.finish(begin.id);assert.equal(result.name,'original.bin');const reload=await new FileTransfers(options).init();const source=await reload.source(result.id,{scope:'chat',chatId:'one'});assert.deepEqual(await readFile(source.path),bytes);await assert.rejects(reload.source(result.id,{scope:'chat',chatId:'two'}),/not found/);
 const info=await transferInfo(source.path),download=[];for(let offset=0;offset<info.size;){const chunk=await transferRead(source.path,offset,info.version);download.push(Buffer.from(chunk.base64,'base64'));offset=chunk.next;}assert.deepEqual(Buffer.concat(download),bytes);await reload.close();
});
test('out of order, oversized, incomplete and cancelled uploads never publish partial files',async t=>{
 const {root,store}=await fixture(t);await assert.rejects(store.begin({name:'x',size:uploadLimit+1,scope:'assistant'},root),/64 MB/);
 const f=await store.begin({name:'CON',size:4,scope:'assistant'},join(root,'uploads'));assert.equal(f.name,'file-CON');
 await assert.rejects(store.chunk(f.id,1,'AAAA'),/offset/);await assert.rejects(store.chunk(f.id,0,Buffer.alloc(5).toString('base64')),/larger/);await assert.rejects(store.finish(f.id),/incomplete/);
 await store.chunk(f.id,0,Buffer.from([0,1]).toString('base64'));await store.abort(f.id);assert.equal(store.list().length,0);assert.deepEqual(await readdir(join(root,'staging')),[]);
});
test('text is supplied as model context and arbitrary binary attachments remain readable by workspace tools',async t=>{
 const {root,store}=await fixture(t),ids=[];for(const [name,bytes]of [['notes.txt',Buffer.from('Original text café')],['archive.zip',Buffer.from([0,255,10,23])]]){const f=await store.begin({name,size:bytes.length,scope:'chat',chatId:'chat'},join(root,'uploads'));await store.chunk(f.id,0,bytes.toString('base64'));ids.push((await store.finish(f.id)).id);}
 const inputs=await store.chatInputs(ids,'chat');assert.equal(inputs.files[0].text,'Original text café');assert.equal(inputs.descriptors.length,2);assert.equal(inputs.images.length,0);
});
test('downloads reject source changes, traversal and symlinks escaping the chat folder',async t=>{
 const {root,store}=await fixture(t);const workspace=join(root,'workspace');await mkdir(workspace);const file=join(workspace,'result.txt');await writeFile(file,'first');const upload=await store.registerLocal(file);const info=await transferInfo(file);
 await writeFile(file,'changed file');await assert.rejects(transferRead(file,0,info.version),/changed/);await assert.rejects(store.source(upload.id),/changed/);
 await assert.rejects(scopedWorkspaceFile(workspace,'../index.json'),/outside/);const outside=join(root,'secret.txt');await writeFile(outside,'outside');await symlink(root,join(workspace,'escape'),process.platform==='win32'?'junction':'dir');await assert.rejects(scopedWorkspaceFile(workspace,'escape/secret.txt'),/outside/);
});
test('PC imports retain independent original bytes and empty files remain downloadable',async t=>{
 const {root,store}=await fixture(t),path=join(root,'original.txt');await writeFile(path,'retained original');const copied=await store.importLocal(path,join(root,'copies'));await writeFile(path,'edited source');assert.equal((await readFile((await store.source(copied.id)).path)).toString(),'retained original');
 const empty=await store.begin({name:'empty.txt',size:0,scope:'chat',chatId:'chat'},join(root,'copies'));await store.finish(empty.id);const prepared=await store.chatInputs([empty.id],'chat');assert.deepEqual(prepared.files,[]);const info=await transferInfo((await store.source(empty.id)).path);assert.equal(info.size,0);assert.equal((await transferRead((await store.source(empty.id)).path,0,info.version)).done,true);
});
test('phone add-on uploads use their own scope and survive reload; other scopes cannot read them',async t=>{
 const {root,store,options}=await fixture(t);const bytes=Buffer.from('# Notes\n');
 const f=await store.begin({name:'notes.md',size:bytes.length,scope:'addon'},join(root,'uploads'));await store.chunk(f.id,0,bytes.toString('base64'));const done=await store.finish(f.id);
 assert.equal(done.scope,'addon');const reload=await new FileTransfers(options).init();assert.deepEqual(await readFile((await reload.source(done.id,{scope:'addon'})).path),bytes);
 await assert.rejects(reload.source(done.id,{scope:'assistant'}),/not found/);assert.equal(reload.list({scope:'assistant'}).length,0);
});

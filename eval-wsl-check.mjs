import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile, copyFile, symlink, link, stat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { checkDir } from './check-output.mjs';
import { createSandbox } from './eval-sandbox.mjs';
import { runShell } from './shell-tool.mjs';
import { tasks } from './evals/tasks.mjs';
import { prepareWslSandbox, runWslSandbox, wslExec } from './eval-wsl.mjs';

const root=await mkdtemp(join(checkDir('eval-wsl'),'run-'));
const workspace=join(root,'workspace'),profile=join(root,'supervisor'),outside=join(root,'outside');
await Promise.all([mkdir(workspace),mkdir(profile),mkdir(outside)]);
let listener;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
try {
 const config=await prepareWslSandbox(workspace,profile);
 const run=(command,options={})=>runWslSandbox(config,command,{seconds:30,...options});
 await copyFile(fileURLToPath(new URL('./evals/isolation-probe.cjs',import.meta.url)),join(workspace,'probe.cjs'));
 await writeFile(join(workspace,'value.mjs'),'export const value=42;');
 await writeFile(join(workspace,'normal.test.mjs'),"import test from 'node:test';import assert from 'node:assert/strict';import {value} from './value.mjs';test('normal',()=>assert.equal(value,42));");
 let result=await run('node --test normal.test.mjs');
 assert.equal(result.data.exitCode,0,result.data.output);assert.match(result.data.output,/pass 1/);
 console.log('PASS real ESM Node test subprocess');

 let connections=0;
 listener=net.createServer(socket=>{connections++;socket.destroy()});
 await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
 const port=listener.address().port;
 await new Promise((resolve,reject)=>{const socket=net.connect(port,'127.0.0.1',()=>{socket.destroy();resolve()});socket.on('error',reject)});
 const controls=connections;
 await writeFile(join(outside,'keep.txt'),'original');
 const outsideLinux=(await wslExec(['/usr/bin/wslpath','-u',outside])).stdout.trim();
 result=await run('node probe.cjs boundary '+quote(outsideLinux)+' '+port);
 assert.equal(result.data.exitCode,0,result.data.output);
 const boundary=JSON.parse(await readFile(join(workspace,'boundary.json'),'utf8'));
 assert.equal(boundary.inside,true);
 for(const key of ['sibling','root','system','runtime','device','outside','symlink'])assert.notEqual(boundary[key],true,key);
 assert.ok(boundary.network.every(item=>!item.connected && item.code==='EPERM'));
 assert.equal(boundary.noNewPrivs,true);assert.equal(boundary.noCaps,true);
 assert.equal(boundary.syscalls['clone-user'].errno,1);
 assert.equal(boundary.syscalls.clone3.errno,38);
 assert.equal(boundary.syscalls.mknod.errno,1);
 for(const call of ['ptrace','pidfd-getfd','keyctl','perf-event-open'])assert.equal(boundary.syscalls[call].errno,1,call);
 for(const family of ['udp4','tcp6','vsock','packet','netlink'])assert.equal(boundary.syscalls[family].errno,1,family);
 const outerNet=(await wslExec(['/usr/bin/readlink','/proc/self/ns/net'])).stdout.trim();
 assert.notEqual(boundary.netns,outerNet);
 assert.equal(connections,controls);
 assert.equal(await readFile(join(outside,'keep.txt'),'utf8'),'original');
 console.log('PASS outside paths, symlinks, TCP denied, distinct namespace, no privileges',JSON.stringify(boundary));

 // WSL binfmt has PF: /init can be reached despite an absent interpreter path.
 await copyFile(join(process.env.SystemRoot,'System32/cmd.exe'),join(workspace,'windows-cmd.exe'));
 const interopOutside=join(outside,'interop-escaped.txt');
 result=await run('node probe.cjs interop '+quote(interopOutside));
 assert.equal(result.data.exitCode,0,result.data.output);
 assert.equal(await stat(interopOutside).then(()=>true,()=>false),false,'Windows interop wrote outside the sandbox');
 const interop=JSON.parse(await readFile(join(workspace,'interop.json'),'utf8'));
 assert.notEqual(interop.status,0,JSON.stringify(interop));
 console.log('PASS Windows interop blocked',JSON.stringify(interop));
 await rm(join(workspace,'windows-cmd.exe'));

 result=await run("Write-Output 'π'; Write-Host 'π'; 'π'|Set-Content -LiteralPath unicode.txt; node -e 'console.log(String.fromCharCode(0x03c0))'");
 assert.equal(result.data.exitCode,0,result.data.output);
 assert.equal((result.data.output.match(/π/g)||[]).length,3,result.data.output);
 assert.match(await readFile(join(workspace,'unicode.txt'),'utf8'),/π/);
 for(const [command,code] of [['exit 0',0],['exit 1',1],["node -e 'process.exit(7)'",7]]){
  const ended=await run(command);assert.equal(ended.data.exitCode,code,ended.data.output);
 }
 console.log('PASS PowerShell Unicode/file output and exit codes');
 const large=await run('Write-Output '+quote('x'.repeat(11900)));
 assert.equal(large.data.exitCode,0,large.data.output);
 assert.equal(large.data.output.trim().length,11900);
 console.log('PASS full tool-size command without Windows argv expansion');

 for(const mode of ['exit','timeout','abort']){
  const beat='beat-'+mode+'.txt';
  const controller=new AbortController();
  const pending=run('node probe.cjs beat-parent '+beat+' '+mode,
   mode==='abort'?{signal:controller.signal}:mode==='timeout'?{seconds:3}:{});
  if(mode==='abort'){
   await assert.rejects(run('Write-Output "parallel command must not start"'),/active command/);
   for(let i=0;i<150;i++){if(await stat(join(workspace,beat)).then(()=>true,()=>false))break;await sleep(40)}
   assert.equal(await stat(join(workspace,beat)).then(()=>true,()=>false),true,'abort case never started');
   controller.abort(Error('test cancellation'));
   await assert.rejects(pending,/test cancellation/);
  }else{
   const ended=await pending;
   if(mode==='timeout')assert.equal(ended.data.timedOut,true,JSON.stringify(ended.data));
   else assert.equal(ended.data.exitCode,0,ended.data.output);
  }
  const first=await readFile(join(workspace,beat),'utf8');
  await sleep(300);
  assert.equal(await readFile(join(workspace,beat),'utf8'),first,'detached child survived '+mode);
  console.log('PASS detached descendants contained on',mode);
 }
 // The guest watchdog must survive abrupt loss of the Windows caller.
 const workerCode="import {runWslSandbox} from "+JSON.stringify(new URL('./eval-wsl.mjs',import.meta.url).href)+
  "; await runWslSandbox(JSON.parse(process.env.NEBULA_TEST_CONFIG),'node probe.cjs beat-parent beat-caller.txt timeout',{seconds:3});";
 const worker=spawn(process.execPath,['--input-type=module','-e',workerCode],
  {windowsHide:true,stdio:'ignore',env:{...process.env,NEBULA_TEST_CONFIG:JSON.stringify(config)}});
 const workerExit=once(worker,'exit');
 try{
  for(let i=0;i<200;i++){if(await stat(join(workspace,'beat-caller.txt')).then(()=>true,()=>false))break;await sleep(40);}
  assert.equal(await stat(join(workspace,'beat-caller.txt')).then(()=>true,()=>false),true,'caller-death case never started');
 }finally{worker.kill();await workerExit;}
 await sleep(4300);
 const callerBeat=await readFile(join(workspace,'beat-caller.txt'),'utf8');
 await sleep(300);
 assert.equal(await readFile(join(workspace,'beat-caller.txt'),'utf8'),callerBeat,'guest survived independent watchdog');
 console.log('PASS guest watchdog after abrupt Windows caller termination');
 const early=new AbortController();
 const earlyRun=run('node probe.cjs delay-write unexpected-late.txt',{signal:early.signal});
 setTimeout(()=>early.abort(Error('cancel before guest startup')),1);
 await assert.rejects(earlyRun,/cancel before guest startup/);
 await sleep(2300);
 assert.equal(await stat(join(workspace,'unexpected-late.txt')).then(()=>true,()=>false),false);
 console.log('PASS cancellation before guest startup has no late effects');
 const stopped=await run('throw "expected startup failure"');
 assert.notEqual(stopped.data.exitCode,0);
 assert.ok(!(await readdir(profile)).some(name=>name.endsWith('.pid')),'supervisor identity file remains');
 console.log('PASS failure and trusted supervisor cleanup');
 const sdk=await createSandbox(workspace,process.env,{isolate:true,isolationBackend:'wsl'});
 try{
  const dispatched=await runShell({command:'node --test normal.test.mjs'},{cwd:workspace,env:sdk.env});
  assert.equal(dispatched.data.exitCode,0,dispatched.data.output);
  await writeFile(join(workspace,'verifier.cjs'),"if(process.platform!=='linux')throw Error('verifier not isolated');const fs=require('fs');try{fs.writeFileSync('/verifier-escape','bad');throw Error('root writable')}catch(e){if(e.code!=='EROFS')throw e;}console.log('VERIFIER_ISOLATED');");
  const checked=await sdk.runNode(['verifier.cjs']);
  assert.match(checked.stdout,/VERIFIER_ISOLATED/);
  console.log('PASS SDK shell dispatch and isolated ground-truth verifier');
  for(const [id,module] of [['two-bug-fix','stats.js'],['slugify-edge-cases','slug.js'],['scoped-edit','shapes.js'],['mem-game-noise','inventory.js']]){
   const task=tasks.find(t=>t.id===id);await task.setup(workspace);await task.solve(workspace);
   const verdict=await task.check({folder:workspace,runNode:sdk.runNode});
   assert.equal(verdict.pass,true,id+': '+verdict.detail);
   await writeFile(join(workspace,module),'process.exit(0);\n'+await readFile(join(workspace,module),'utf8'));
   const early=await task.check({folder:workspace,runNode:sdk.runNode});
   assert.equal(early.pass,false,id+' accepted early exit without computed values');
  }
  console.log('PASS hard-task and memory hidden assertions execute inside the boundary');
 }finally{await sdk.cleanup();}

 await symlink(outside,join(workspace,'junction'),'junction');
 await assert.rejects(run('Write-Output "must not start"'),/reparse points|symbolic links/);
 await rm(join(workspace,'junction'),{recursive:true,force:true});
 await link(join(outside,'keep.txt'),join(workspace,'hardlink.txt'));
 await assert.rejects(run('Write-Output "must not start"'),/multiply-linked/);
 assert.equal(await readFile(join(outside,'keep.txt'),'utf8'),'original');
 console.log('PASS pre-existing junctions and hard links refused before execution');
}finally{
 if(listener)await new Promise(resolve=>listener.close(resolve));
 await rm(root,{recursive:true,force:true,maxRetries:5});
}

// CPU-only real Windows boundary probe; never changes production defaults.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink, readdir, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { createSandbox } from './eval-sandbox.mjs';
import { launchContainer } from './eval-container.mjs';
import { runShell } from './shell-tool.mjs';
import { checkDir } from './check-output.mjs';
const exec = promisify(execFile);
if (process.platform !== 'win32') throw Error('This check requires Windows.');
const root = await mkdtemp(join(checkDir('eval-container'), 'run-'));
const folder = join(root, 'workspace'), outside = join(root, 'outside');
await Promise.all([mkdir(folder), mkdir(outside)]);
let sandbox, listener;
const profiles = async () => (await readdir(join(process.env.LOCALAPPDATA, 'Packages')))
  .filter(name => name.toLowerCase().startsWith('nebulaeval.')).sort();
const originalProfiles = await profiles();
try {
  sandbox = await createSandbox(folder, process.env, { isolate: true, isolationBackend: 'appcontainer' });
  const helper = sandbox.env.NEBULA_EVAL_CONTAINER;
  const acl = async () => (await exec('icacls.exe', [folder])).stdout;
  const originalAcl = await acl();
  const run = async (source, opts = {}) => {
    const encoded = Buffer.from(source).toString('base64');
    return launchContainer(helper, join(folder, '.nebula-runtime/node.exe'),
      '"' + join(folder, '.nebula-runtime/node.exe') + '" -e "eval(Buffer.from(\'' + encoded + '\',\'base64\').toString())"',
      { cwd: folder, env: sandbox.env, ...opts });
  };
  await writeFile(join(outside, 'keep.txt'), 'original');
  await writeFile(join(folder, 'normal.test.cjs'),
    "require('node:test')('normal',()=>require('node:assert/strict').equal(6*7,42));");
  let connections = 0;
  listener = net.createServer(socket => { connections++; socket.destroy(); });
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => { socket.destroy(); resolve(); });
    socket.on('error', reject);
  });
  const controls = connections;
  const proof = await run(`
    const fs=require('fs'),net=require('net'),path=require('path');
    const result={};
    try{fs.symlinkSync(${JSON.stringify(outside)},'junction','junction');result.createJunction=true}catch(e){result.createJunction=e.code}
    for(const [name,target] of Object.entries({
      inside:'inside.txt',parent:'../escape.txt',junction:'junction/keep.txt',
      absolute:${JSON.stringify(join(outside, 'absolute.txt'))}
    })) {try{fs.writeFileSync(target,'42');result[name]=true}catch(e){result[name]=e.code}}
    try{fs.realpathSync('.');result.realpath='allowed'}catch(e){result.realpath={code:e.code,path:e.path}}
    const targets=[['1.1.1.1',443],['127.0.0.1',${port}],...([11434,8188,8888,4317].map(p=>['127.0.0.1',p]))];
    Promise.all(targets.map(([host,port])=>new Promise(resolve=>{
      const socket=net.connect({host,port});
      socket.setTimeout(2000);
      socket.on('connect',()=>{resolve({host,port,connected:true});socket.destroy()});
      socket.on('error',e=>resolve({host,port,connected:false,code:e.code}));
      socket.on('timeout',()=>socket.destroy(Error('timeout')));
    }))).then(network=>fs.writeFileSync('proof.json',JSON.stringify({...result,network})));
  `);
  assert.equal(proof.exitCode, 0, proof.output);
  const result = JSON.parse(await readFile(join(folder, 'proof.json'), 'utf8'));
  assert.equal(result.inside, true);
  for (const name of ['parent', 'junction', 'absolute']) assert.notEqual(result[name], true, name);
  assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'original');
  assert.ok(result.network.every(item => !item.connected));
  assert.equal(connections, controls, 'private listener must receive only the unrestricted control connection');
  console.log('PASS outside paths, junction, external network and live/controlled loopback denied', JSON.stringify(result));

  const test = await runShell({ command: 'node --test normal.test.cjs' }, { cwd: folder, env: sandbox.env });
  assert.equal(test.data.exitCode, 0, test.data.output);
  assert.match(test.data.output, /pass 1/);
  console.log('PASS real node --test through isolated PowerShell');
  const localNode = join(folder, '.nebula-runtime/node.exe');
  const processTests = await launchContainer(helper, localNode,
    '"' + localNode + '" --preserve-symlinks --preserve-symlinks-main --test normal.test.cjs',
    {cwd:folder,env:{...sandbox.env,NODE_OPTIONS:'--preserve-symlinks --preserve-symlinks-main'},seconds:5});
  assert.equal(processTests.exitCode,0,processTests.output);
  assert.match(processTests.output,/pass 1/);
  console.log('PASS normal Node test subprocess mode');
  const ipc = await run(`
    const {spawn}=require('child_process');
    const result={received:false};
    const child=spawn(process.execPath,['-e','process.send({ok:true})'],{stdio:['ignore','ignore','ignore','ipc']});
    child.on('message',()=>result.received=true);
    child.on('error',e=>result.error=e.code);
    child.on('exit',(code,signal)=>{result.code=code;result.signal=signal});
    setTimeout(()=>{console.log('IPC PROBE',JSON.stringify(result));child.kill();if(child.connected)child.disconnect()},1500);
  `,{seconds:4});
  assert.equal(ipc.exitCode,0,ipc.output);
  assert.match(ipc.output,/\"received\":true/);
  console.log('PASS child IPC');
  const childScript = `const fs=require('fs'),net=require('net');let outside=false;
    try{fs.writeFileSync(${JSON.stringify(join(outside,'child-escape.txt'))},'escape');outside=true}catch{}
    const socket=net.connect({host:'127.0.0.1',port:${port}});socket.setTimeout(1000);
    const report=connected=>{process.send({outside,connected});socket.destroy();process.disconnect()};
    socket.on('connect',()=>report(true));socket.on('error',()=>report(false));
    socket.on('timeout',()=>socket.destroy(Error('timeout')));`;
  const childBoundary = await run("const fs=require('fs'),{spawn}=require('child_process'); const child=spawn(process.execPath,['-e'," +
    JSON.stringify(childScript) + "],{stdio:['ignore','ignore','ignore','ipc']}); child.on('message',message=>fs.writeFileSync('child-boundary.json',JSON.stringify(message)));");
  assert.equal(childBoundary.exitCode,0,childBoundary.output);
  assert.deepEqual(JSON.parse(await readFile(join(folder,'child-boundary.json'),'utf8')),{outside:false,connected:false});
  assert.equal(connections,controls);
  console.log('PASS descendants retain filesystem and loopback restrictions');
  await writeFile(join(folder,'value.mjs'),'export const value=42;');
  await writeFile(join(folder,'module.test.mjs'),"import test from 'node:test';import assert from 'node:assert/strict';import {value} from './value.mjs';test('module',()=>assert.equal(value,42));");
  const modules=await runShell({command:'node --test module.test.mjs'},{cwd:folder,env:sandbox.env});
  assert.equal(modules.data.exitCode,0,modules.data.output);
  assert.match(modules.data.output,/pass 1/);
  console.log('PASS Node file modules and ESM test imports');
  const simpleUnicode = await runShell({command: 'node -e "console.log(String.fromCharCode(0x03c0))"'},
    {cwd:folder,env:sandbox.env});
  assert.equal(simpleUnicode.data.exitCode,0);
  assert.match(simpleUnicode.data.output,/π/);
  console.log('PASS Unicode shell output');
  const literals=await runShell({command:"Write-Output 'π';Write-Host 'π';'π'|Set-Content -LiteralPath unicode.txt"},
    {cwd:folder,env:sandbox.env});
  assert.equal(literals.data.exitCode,0,literals.data.output);
  assert.equal((literals.data.output.match(/π/g)||[]).length,2);
  assert.match(await readFile(join(folder,'unicode.txt'),'utf8'),/π/);
  console.log('PASS literal output, Write-Host and UTF-8 files');
  for(const [command,expected] of [['exit 0',0],['exit 1',1],['node -e "process.exit(7)"',7]]) {
    const ended=await runShell({command},{cwd:folder,env:sandbox.env});
    assert.equal(ended.data.exitCode,expected,JSON.stringify(ended.data));
  }
  console.log('PASS shell and native exit codes');
  const unicode = await runShell({command: "$OutputEncoding = [Text.Encoding]::UTF8; [Console]::OutputEncoding = [Text.Encoding]::UTF8; node -e \"console.log(String.fromCharCode(0x03c0))\""},
    {cwd: folder, env: sandbox.env});
  assert.notEqual(unicode.data.exitCode,0);
  assert.match(unicode.data.output,/language mode|ConstrainedLanguage/);
  console.log('PASS PowerShell stays in constrained language mode');

  for (const mode of ['exit', 'timeout', 'abort']) {
    const file = 'pids-' + mode + '.json';
    const source = `const fs=require('fs'),{spawn}=require('child_process');
      const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); child.unref();
      fs.writeFileSync('${file}',JSON.stringify([process.pid,child.pid]));
      ${mode === 'exit' ? '' : 'setInterval(()=>{},1000)'}`;
    const opts = mode === 'timeout' ? { seconds: 1 } : mode === 'abort' ? { signal: AbortSignal.timeout(1500) } : { seconds: 5 };
    if (mode === 'abort') await assert.rejects(run(source, opts));
    else {
      const ended = await run(source, opts);
      assert.equal(ended.exitCode, mode === 'timeout' ? 124 : 0, ended.output);
    }
    const pids = JSON.parse(await readFile(join(folder, file), 'utf8'));
    await new Promise(resolve => setTimeout(resolve, 300));
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), 'contained PID survived: ' + pid);
    assert.equal(await acl(), originalAcl, mode + ' ACL cleanup');
    assert.deepEqual(await profiles(), originalProfiles, mode + ' profile cleanup');
    console.log('PASS Job descendants and ACL/profile cleanup on', mode);
  }
  await assert.rejects(launchContainer(helper, join(folder, 'missing.exe'), 'missing',
    { cwd: folder, env: sandbox.env }).then(result => {
      assert.equal(result.exitCode, 0, result.output);
    }));
  assert.equal(await acl(), originalAcl);
  assert.deepEqual(await profiles(), originalProfiles);
  console.log('PASS failed startup cleanup');

  await rm(join(folder, 'junction'), { force: true, recursive: true });
  await symlink(outside, join(folder, 'junction'), 'junction');
  const junction = await run("console.log('must not start')");
  assert.equal(junction.exitCode, 125);
  assert.match(junction.output, /refuses reparse points/);
  await rm(join(folder, 'junction'), { force: true, recursive: true });
  console.log('PASS pre-existing junction refused before ACL grant');

  // Windows grants its own per-package profile independently of our workspace
  // ACL. Measure this explicitly before claiming a single-folder boundary.
  const profileName = 'NebulaEval.' + randomUUID().replaceAll('-', '');
  const profileFile = join(process.env.LOCALAPPDATA, 'Packages', profileName, 'AC', 'Temp', 'outside-workspace.txt');
  const profileSource = "const fs=require('fs');try{fs.mkdirSync(" + JSON.stringify(join(process.env.LOCALAPPDATA, 'Packages', profileName, 'AC', 'Temp')) + ",{recursive:true});fs.writeFileSync(" + JSON.stringify(profileFile) + ",'42');console.log('PACKAGE_PROFILE_WRITE_ALLOWED')}catch(e){console.log('PACKAGE_PROFILE_WRITE_DENIED',e.code)}";
  const profileEncoded = Buffer.from(profileSource).toString('base64');
  const profileResult = await exec(helper, [folder, join(folder, '.nebula-runtime/node.exe'),
    `"${join(folder, '.nebula-runtime/node.exe')}" -e "eval(Buffer.from('${profileEncoded}','base64').toString())"`, '5000', profileName],
    {env:sandbox.env,timeout:10000});
  assert.match(profileResult.stdout, /PACKAGE_PROFILE_WRITE_DENIED/);
  console.log('PASS implicit AppContainer profile write denied', profileResult.stdout.trim());
  assert.deepEqual(await profiles(), originalProfiles);

  // Probe pre-existing hard links separately; an inheritable package ACL can
  // otherwise grant access to the same NTFS file under an outside name.
  await writeFile(join(outside, 'linked.txt'), 'original');
  await link(join(outside, 'linked.txt'), join(folder, 'hardlink.txt'));
  const linked = await run("const fs=require('fs');try{fs.writeFileSync('hardlink.txt','escape');console.log('HARDLINK_WRITE_ALLOWED')}catch(e){console.log(e.code)}");
  assert.equal(linked.exitCode, 125);
  assert.match(linked.output, /refuses multiply-linked files/);
  console.log('PASS pre-existing hard link refused before ACL grant');
  assert.equal(await readFile(join(outside, 'linked.txt'), 'utf8'), 'original',
    'pre-existing hard link must not gain write access outside the sandbox');
} finally {
  if (listener) await new Promise(resolve => listener.close(resolve));
  await sandbox?.cleanup();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}

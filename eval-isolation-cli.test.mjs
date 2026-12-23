import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const exec=promisify(execFile), cli=fileURLToPath(new URL('./eval.mjs',import.meta.url));

test('every native runtime entry refuses execution after the Defender quarantine',async()=>{
  const {prepareContainer,launchContainer,runContainerShell}=await import('./eval-container.mjs');
  for(const entry of [prepareContainer,launchContainer,runContainerShell]){
    await assert.rejects(entry(),/Microsoft Defender quarantined/);
  }
});
test('isolation is never silently ignored for improvement or promotion',async()=>{
  for(const command of ['improve','promote']) await assert.rejects(
    exec(process.execPath,[cli,command,'--isolate'],{windowsHide:true}),
    error=>error.code===1 && /supports eval.mjs run only/.test(error.stderr));
});
test('the quarantined experiment fails before any model call or unrestricted fallback',async()=>{
  await assert.rejects(exec(process.execPath,[cli,'run','--isolate','--isolation-backend','appcontainer'],{windowsHide:true}),
    error=>error.code===1 && /Microsoft Defender quarantined/.test(error.stderr));
});
test('selecting an isolation backend cannot silently run a profile-only eval',async()=>{
  for(const backend of ['wsl','appcontainer',''])await assert.rejects(
    exec(process.execPath,[cli,'run','--isolation-backend',backend],{windowsHide:true}),
    error=>error.code===1 && /requires --isolate/.test(error.stderr));
  await assert.rejects(exec(process.execPath,[cli,'run','--isolate','--isolation-backend',''],{windowsHide:true}),
    error=>error.code===1 && /Unknown OS eval isolation backend/.test(error.stderr));
});

test('invalid CPU override cannot silently become an automatic GPU request',async()=>{
  for(const value of ['wrong','-1','0.5','9007199254740993']) await assert.rejects(
    exec(process.execPath,[cli,'run','--num-gpu='+value],{windowsHide:true}),
    error=>error.code===1 && /num-gpu must be a valid/.test(error.stderr));
});

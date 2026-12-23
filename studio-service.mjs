import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { modelsDirectory, sharedEndpoint } from './model-library.mjs';

// Only restart Nebula's own installed Studio on its default loopback endpoint.
// Concurrent requests share one launch. Never take over or stop an existing server.
export function studioStarter(runtimeDir, {launch=spawn, present=access, probe=fetch, wait=sleep}={}) {
  let starting, child;
  return async function start(url) {
    if (!sharedEndpoint('unsloth',url)) return false;
    if (starting) return starting;
    starting=(async()=>{
      const cwd=join(runtimeDir,'unsloth','backend');
      const exe=join(cwd,'unsloth_studio','Scripts','python.exe');
      if (!await present(exe).then(()=>true,()=>false)) return false;
      const args=['-X','utf8','-m','unsloth_cli','studio','--host','127.0.0.1','--port','8888','--silent'];
      const dir=modelsDirectory();
      if (await present(dir).then(()=>true,()=>false)) args.push('--models-dir',dir);
      if (!child) {
        const proc=launch(exe,args,{cwd,windowsHide:true,stdio:'ignore',detached:true});
        child=proc;
        const done=()=>{ if (child===proc) child=null; };
        proc.once('error',done);
        proc.once('exit',done);
        proc.unref();
      }
      const deadline=Date.now()+60000;
      while(child && Date.now()<deadline) {
        await wait(500);
        try {
          const response=await probe(url+'/v1/models',{redirect:'error',signal:AbortSignal.timeout(1500)});
          await response.body?.cancel();
          if (response.ok || [401,403].includes(response.status)) return true;
        } catch { /* server still starting */ }
      }
      return false;
    })().finally(()=>{starting=null;});
    return starting;
  };
}

// Isolation for evaluation and improvement experiments. Tasks can run generated code with shell_run,
// so each run gets a disposable folder under the OS temp folder and a command environment that holds
// only what a shell needs: no keys or tokens, and a profile (home, app data, temp) inside the sandbox.
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { prepareContainer } from './eval-container.mjs';
import { prepareWslSandbox, runWslSandbox } from './eval-wsl.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execNode=promisify(execFile);

// Variables a PowerShell or Node child needs to start and find programs. Everything else is dropped.
const KEEP = ['PATH', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'OS', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROCESSOR_LEVEL', 'PROCESSOR_REVISION', 'PSModulePath',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432',
  'ProgramData', 'LANG', 'TZ'];
const SECRET = /(key|token|secret|passw|credential|auth|cookie|session|bearer|private)/i;

/** True when `inner` is the same as or inside `outer` (case-insensitive on Windows). */
export function within(outer, inner) {
  const rel = relative(outer, inner);
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Create a disposable profile beside `folder` and return the environment for its commands.
 * Refuses a folder outside the OS temp folder, so an experiment never runs in a real workspace.
 * The profile is a separate temp folder so the task's own workspace listing is unchanged.
 */
export async function createSandbox(folder, base = process.env, { temp = tmpdir(), isolate = false, isolationBackend = 'wsl' } = {}) {
  const [root, dir] = await Promise.all([realpath(temp), realpath(folder)]);
  if (!within(root, dir) || dir === root) throw Error('Evaluation folders must be inside the temporary folder: ' + folder);
  const profile = await mkdtemp(join(root, 'nebula-eval-profile-'));
  const paths = { home: join(profile, 'home'), roaming: join(profile, 'AppData', 'Roaming'),
    local: join(profile, 'AppData', 'Local'), temp: join(profile, 'Temp') };
  await Promise.all(Object.values(paths).map(path => mkdir(path, { recursive: true })));
  const env = {};
  const wanted = new Map(KEEP.map(name => [name.toLowerCase(), name]));
  for (const [name, value] of Object.entries(base)) {
    if (wanted.has(name.toLowerCase()) && typeof value === 'string' && !SECRET.test(name)) env[name] = value;
  }
  Object.assign(env, {
    HOME: paths.home, USERPROFILE: paths.home, HOMEDRIVE: paths.home.slice(0, 2), HOMEPATH: paths.home.slice(2),
    APPDATA: paths.roaming, LOCALAPPDATA: paths.local, TEMP: paths.temp, TMP: paths.temp,
    GEMMA_HARNESS_USER_DATA: join(paths.roaming, 'Gemma Harness'),
    npm_config_cache: join(paths.local, 'npm-cache'), PIP_CACHE_DIR: join(paths.local, 'pip-cache'),
    NO_UPDATE_NOTIFIER: '1', NEBULA_EVAL_SANDBOX: '1'
  });
  let wslConfig;
  if (isolate && isolationBackend === 'wsl') {
    try {wslConfig=await prepareWslSandbox(dir,profile,{temp});env.NEBULA_EVAL_WSL=JSON.stringify(wslConfig);}
    catch(error){await rm(profile,{recursive:true,force:true});throw error;}
  } else if(isolate) {
    if(isolationBackend !== 'appcontainer'){await rm(profile,{recursive:true,force:true});throw Error('Unknown OS eval isolation backend.');}
    try {
      env.NEBULA_EVAL_CONTAINER=await prepareContainer(dir,profile);
      const childHome=join(dir,'.nebula-runtime','profile');
      const childPaths={home:join(childHome,'home'),roaming:join(childHome,'AppData','Roaming'),
        local:join(childHome,'AppData','Local'),temp:join(childHome,'Temp')};
      await Promise.all(Object.values(childPaths).map(path=>mkdir(path,{recursive:true})));
      Object.assign(env,{HOME:childPaths.home,USERPROFILE:childPaths.home,
        HOMEDRIVE:childPaths.home.slice(0,2),HOMEPATH:childPaths.home.slice(2),
        APPDATA:childPaths.roaming,LOCALAPPDATA:childPaths.local,TEMP:childPaths.temp,TMP:childPaths.temp,
        GEMMA_HARNESS_USER_DATA:join(childPaths.roaming,'Gemma Harness'),
        npm_config_cache:join(childPaths.local,'npm-cache'),PIP_CACHE_DIR:join(childPaths.local,'pip-cache')});
    }
    catch(error){await rm(profile,{recursive:true,force:true});throw error;}
  }
  const runNode=async(args,{seconds=20,signal}={})=>{
    if(!Array.isArray(args) || args.some(arg=>typeof arg!=='string'))throw Error('Node verifier arguments must be strings.');
    if(wslConfig){
      const command='node '+args.map(arg=>"'"+arg.replaceAll("'","''")+"'").join(' ');
      const result=await runWslSandbox(wslConfig,command,{seconds,signal});
      if(result.data.exitCode!==0 || result.data.timedOut)throw Object.assign(Error(result.data.output||'Isolated Node verifier failed.'),{stdout:result.data.output});
      return {stdout:result.data.output,stderr:''};
    }
    if(isolate)throw Error('No isolated Node verifier is available.');
    return execNode(process.execPath,args,{cwd:dir,env,timeout:seconds*1000,signal,windowsHide:true});
  };
  return { env, profile, runNode, isolation: wslConfig?'wsl':false, cleanup: async () => {
    try {await rm(profile, { recursive: true, force: true, maxRetries: 3 });}
    catch(error){if(isolate)throw error;}
  } };
}

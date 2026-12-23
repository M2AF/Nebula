// OS isolation using an existing WSL Ubuntu + Bubblewrap installation.
// No feature, firewall, policy, service, user-profile or ACL changes.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readdir, realpath, readFile, writeFile, mkdir, rm, access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
const exec = promisify(execFile);
const client = join(process.env.SystemRoot || 'C:/Windows', 'System32/wsl.exe');
const distro = 'Ubuntu';

function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../');
}
function clientEnv() {
  const result = { WSLENV: '' };
  for (const name of ['SystemRoot','SystemDrive','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA','PATH','TEMP','TMP']) {
    if (process.env[name]) result[name] = process.env[name];
  }
  return result;
}
export async function wslExec(args, options = {}) {
  return exec(client, ['--distribution', distro, '--exec', ...args],
    { windowsHide: true, env: clientEnv(), timeout: 60000, maxBuffer: 1024*1024, ...options });
}
async function linuxPath(path) {
  return (await wslExec(['/usr/bin/wslpath','-u',path])).stdout.trim();
}
export async function checkEvalTree(folder) {
  const info = await lstat(folder);
  if (info.isSymbolicLink()) throw Error('Eval isolation refuses reparse points and symbolic links.');
  if (!info.isDirectory()) {
    if (!info.isFile() || info.nlink !== 1) throw Error('Eval isolation refuses multiply-linked or special files.');
    return;
  }
  for (const entry of await readdir(folder)) await checkEvalTree(join(folder,entry));
}

/** x86-64 classic BPF; namespace isolation is supplemented by syscall filtering.
 * Only AF_UNIX sockets are available. This also blocks WSL's AF_VSOCK interop
 * transport and io_uring socket creation, without touching the guest's policy.
 */
export function evalSeccomp() {
  const code=[], labels=new Map(), patches=[];
  const add=(op,k,jt=0,jf=0)=>code.push({op,k,jt,jf});
  const jump=(value,label)=>{patches.push({index:code.length,label});add(0x15,value);};
  add(0x20,4); add(0x15,0xc000003e,1,0); add(0x06,0x80000000);
  add(0x20,0); add(0x45,0x40000000,0,1); add(0x06,0x80000000);
  jump(41,'socket'); jump(53,'socket'); jump(56,'clone'); jump(435,'nosys');
  for (const call of [425,426,427,321,165,166,161,155,272,308,428,429,430,431,432,442,304,133,259,
    101,310,311,438,248,249,250,298]) jump(call,'deny');
  add(0x06,0x7fff0000);
  labels.set('clone',code.length);add(0x20,16);
  patches.push({index:code.length,label:'deny'});add(0x45,0x7e020000);add(0x06,0x7fff0000);
  labels.set('socket',code.length);add(0x20,16);add(0x15,1,1,0);
  labels.set('deny',code.length);add(0x06,0x00050001);
  add(0x06,0x7fff0000);
  labels.set('nosys',code.length);add(0x06,0x00050026); // clone3: glibc falls back to checked clone.
  for (const patch of patches) code[patch.index].jt=labels.get(patch.label)-patch.index-1;
  const bytes=Buffer.alloc(code.length*8);
  code.forEach((i,n)=>{bytes.writeUInt16LE(i.op,n*8);bytes[n*8+2]=i.jt;bytes[n*8+3]=i.jf;bytes.writeUInt32LE(i.k>>>0,n*8+4);});
  return bytes;
}

export async function prepareWslSandbox(folder, profile, { temp=tmpdir() } = {}) {
  if (process.platform !== 'win32') throw Error('This WSL eval backend requires Windows.');
  const [root,workspace,supervisor] = await Promise.all([realpath(temp),realpath(folder),realpath(profile)]);
  if (!inside(root,workspace) || workspace===root || !inside(root,supervisor) || inside(workspace,supervisor)) {
    throw Error('WSL eval workspace and supervisor must be separate disposable temporary folders.');
  }
  await checkEvalTree(folder);
  const tools=await wslExec(['/usr/bin/bwrap','--version']);
  if (!/^bubblewrap 0\.(?:[1-9]\d|\d\d)/.test(tools.stdout.trim())) throw Error('Bubblewrap 0.10 or newer is required.');
  if ((await wslExec(['/bin/uname','-m'])).stdout.trim()!=='x86_64') throw Error('WSL eval currently requires x86-64.');
  const runtimeRoot=join(process.env.APPDATA,'Gemma Harness','runtime','eval-wsl');
  const meta=JSON.parse((await readFile(join(runtimeRoot,'runtime.json'),'utf8')).replace(/^\uFEFF/,''));
  if (!/^v24\.\d+\.\d+$/.test(meta.nodeVersion) || !/^\d+\.\d+\.\d+$/.test(meta.pwshVersion)) throw Error('Invalid eval runtime manifest.');
  const node=join(runtimeRoot,'node-'+meta.nodeVersion),pwsh=join(runtimeRoot,'powershell-'+meta.pwshVersion);
  if (node!==meta.nodeDirectory || pwsh!==meta.pwshDirectory) throw Error('Eval runtime paths must stay in the canonical data folder.');
  if (!inside(await realpath(runtimeRoot),await realpath(node)) || !inside(await realpath(runtimeRoot),await realpath(pwsh))) {
    throw Error('Eval runtime resolves outside its data folder.');
  }
  await Promise.all([access(join(node,'node')),access(join(pwsh,'pwsh'))]);
  const home=join(workspace,'.nebula-profile');
  await Promise.all(['home','tmp','cache','data','config'].map(name=>mkdir(join(home,name),{recursive:true})));
  const filter=join(supervisor,'network.bpf');
  await writeFile(filter,evalSeccomp());
  await writeFile(join(supervisor,'passwd'),'eval:x:0:0:Isolated evaluation:/workspace/.nebula-profile/home:/bin/sh\n');
  await writeFile(join(supervisor,'group'),'eval:x:0:\n');
  return { schema:1,workspace,supervisor,workspaceLinux:await linuxPath(workspace),
    supervisorLinux:await linuxPath(supervisor),runtimeLinux:await linuxPath(runtimeRoot),
    nodeName:'node-'+meta.nodeVersion,pwshName:'powershell-'+meta.pwshVersion };
}

async function stopOwned(config, record, cancelled, id) {
  // Marker precedes inspection: a delayed guest startup must not run after the
  // Windows caller has cancelled or removed its disposable supervisor folder.
  await writeFile(cancelled,'cancelled\n');
  const value=await readFile(record,'utf8').catch(error=>error.code==='ENOENT'?'':Promise.reject(error));
  if (!value.trim()) return false;
  const match=/^(\d+) (\d+)\s*$/.exec(value);
  if (!match) throw Error('Invalid trusted WSL supervisor identity.');
  const [pid,start]=match.slice(1);
  const stop = 'set -eu; p=$1; start=$2; marker=$3; '+
    'test -r "/proc/$p/stat" || exit 0; '+
    'actual=$(/usr/bin/awk \'{print $22}\' "/proc/$p/stat"); '+
    'test "$actual" = "$start" || exit 0; '+
    '/usr/bin/grep -Fq -- "$marker" "/proc/$p/cmdline" || exit 0; '+
    '/bin/kill -KILL "$p"';
  await wslExec(['/bin/sh','-c',stop,'nebula-stop',pid,start,id]);
  return true;
}
const activeWorkspaces=new Set();
export async function runWslSandbox(config,script,options={}) {
  if(config?.schema!==1 || typeof config.workspace!=='string')throw Error('Invalid WSL eval sandbox configuration.');
  const key=config.workspace.toLowerCase();
  if(activeWorkspaces.has(key))throw Error('This eval workspace already has an active command.');
  activeWorkspaces.add(key);
  try{return await executeWslSandbox(config,script,options);}
  finally{activeWorkspaces.delete(key);}
}
async function executeWslSandbox(config, script, { signal, seconds=120, onOutput } = {}) {
  if (config?.schema!==1) throw Error('Invalid WSL eval sandbox configuration.');
  signal?.throwIfAborted();
  if(!Number.isInteger(seconds) || seconds<1 || seconds>600)throw Error('Eval timeout must be an integer from 1 to 600 seconds.');
  await checkEvalTree(config.workspace);
  // Booting an existing distro can be slow. No generated code is launched
  // during this separate, bounded startup probe.
  try {await wslExec(['/usr/bin/true'],{signal});}
  catch(error){
    if(signal?.aborted)throw signal.reason;
    throw Error('WSL startup failed; generated code was not started. '+String(error.stderr||error.message).slice(-500));
  }
  signal?.throwIfAborted();
  const id=randomUUID(), record=join(config.supervisor,id+'.pid'), cancelled=record+'.cancel';
  const recordLinux=config.supervisorLinux+'/'+id+'.pid', cancelLinux=recordLinux+'.cancel';
  const node='/runtime/'+config.nodeName, pwsh='/runtime/'+config.pwshName;
  const env = {
    PATH:node+':'+pwsh+':/usr/bin:/bin', LANG:'C.UTF-8', LC_ALL:'C.UTF-8',
    HOME:'/workspace/.nebula-profile/home',USER:'eval',LOGNAME:'eval',
    TZ:Intl.DateTimeFormat().resolvedOptions().timeZone,NEBULA_EVAL_SANDBOX:'1',
    DOTNET_EnableDiagnostics:'0',POWERSHELL_UPDATECHECK:'Off',
    TMPDIR:'/workspace/.nebula-profile/tmp',TMP:'/workspace/.nebula-profile/tmp',TEMP:'/workspace/.nebula-profile/tmp',
    XDG_CACHE_HOME:'/workspace/.nebula-profile/cache',XDG_DATA_HOME:'/workspace/.nebula-profile/data',
    XDG_CONFIG_HOME:'/workspace/.nebula-profile/config',DOTNET_SYSTEM_GLOBALIZATION_INVARIANT:'1',
    DOTNET_CLI_TELEMETRY_OPTOUT:'1',POWERSHELL_TELEMETRY_OPTOUT:'1',
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE:'1',DOTNET_NOLOGO:'1',NEBULA_EVAL_JOB_ID:id
  };
  const args=['/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL',
    '--hostname','nebula-eval','--clearenv',
    '--ro-bind','/usr','/usr','--ro-bind','/lib','/lib','--ro-bind-try','/lib64','/lib64',
    '--symlink','usr/bin','/bin','--symlink','usr/sbin','/sbin',
    '--proc','/proc','--dev','/dev','--dir','/etc','--dir','/var',
    '--ro-bind-try','/etc/ld.so.cache','/etc/ld.so.cache',
    '--ro-bind-try','/etc/nsswitch.conf','/etc/nsswitch.conf',
    '--ro-bind',config.supervisorLinux+'/passwd','/etc/passwd',
    '--ro-bind',config.supervisorLinux+'/group','/etc/group',
    '--ro-bind',config.runtimeLinux,'/runtime',
    '--bind',config.workspaceLinux,'/workspace',
    '--symlink','/workspace/.nebula-profile/tmp','/tmp',
    '--symlink','/workspace/.nebula-profile/tmp','/var/tmp',
    '--remount-ro','/proc','--remount-ro','/dev','--remount-ro','/',
    '--chdir','/workspace','--seccomp','3'];
  for(const [key,value] of Object.entries(env))args.push('--setenv',key,value);
  const wrapped="$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; "+
    "$PSDefaultParameterValues['Out-File:Encoding']='utf8';"+
    "$PSDefaultParameterValues['Set-Content:Encoding']='utf8';"+
    "$PSDefaultParameterValues['Add-Content:Encoding']='utf8';"+
    '& { '+script+' }; if ($LASTEXITCODE) { exit $LASTEXITCODE }';
  const scriptName='command-'+id+'.ps1';
  await writeFile(join(config.workspace,'.nebula-profile','tmp',scriptName),wrapped,{flag:'wx'});
  args.push('--',pwsh+'/pwsh','-NoLogo','-NoProfile','-NonInteractive','-OutputFormat','Text','-File',
    '/workspace/.nebula-profile/tmp/'+scriptName);
  const launch='set -eu; record=$1; cancelled=$2; filter=$3; duration=$4; shift 4; '+
    'test -d "${record%/*}" && test ! -e "$cancelled" || exit 125; exec 3<"$filter"; '+
    // A separate guest session keeps the trusted supervisor alive when WSL
    // terminates its client session. The guest timeout bounds its lifetime.
    // Record the owned timeout process, whose death also terminates Bubblewrap.
    'trap \'/bin/rm -f -- "$record" "$cancelled"\' EXIT; '+
    '/usr/bin/timeout --kill-after=1 "$duration" "$@" & child=$!; '+
    'start=$(/usr/bin/awk \'{print $22}\' "/proc/$child/stat") || { wait "$child"; exit $?; }; '+
    'printf \'%s %s\\n\' "$child" "$start" >"$record"; '+
    'if test ! -d "${record%/*}" || test -e "$cancelled"; then /bin/kill -KILL "$child" 2>/dev/null || true; fi; '+
    'set +e; wait "$child"; result=$?; exit "$result"';
  const detached='/usr/bin/setsid /bin/sh -c "$@" & guard=$!; wait "$guard"';
  const started=Date.now();
  let output='',exitCode=0,timedOut=false,aborted;
  try {
    const result=await wslExec(['/bin/sh','-c',detached,'nebula-client',launch,'nebula-eval',recordLinux,cancelLinux,
      config.supervisorLinux+'/network.bpf',String(seconds),...args],
      {timeout:seconds*1000+10000,signal,maxBuffer:1024*1024});
    output=result.stdout+result.stderr;
  } catch(error) {
    output=(error.stdout||'')+(error.stderr||'');
    exitCode=typeof error.code==='number'?error.code:125;
    timedOut=Boolean(error.killed || exitCode===124 || (exitCode===137 && Date.now()-started>=seconds*1000));
    if(signal?.aborted)aborted=signal.reason;
  } finally {
    const observed = await stopOwned(config,record,cancelled,id);
    await rm(record,{force:true});
    // Keep cancellation visible to any delayed guest until profile disposal.
    if (observed) await rm(cancelled,{force:true});
  }
  if(aborted)throw aborted;
  const data={exitCode,timedOut,output:output.slice(-64000)};
  onOutput?.(data.output);
  return {data};
}

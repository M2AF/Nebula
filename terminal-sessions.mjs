import {spawn as spawnProcess} from 'node:child_process';
import {isAbsolute,join} from 'node:path';
import {wslMissing,wslSpawn} from './wsl.mjs';

export const TERMINAL_SHELLS=['powershell','cmd','wsl'];
const LABELS={powershell:'PowerShell',cmd:'CMD',wsl:'WSL'};

export class TerminalSessions {
  constructor({send,home,spawn=spawnProcess,kill}={}) {
    this.send=send;this.home=home;this.spawn=spawn;this.directories=new Map();this.running=new Map();this.modes=new Map();
    this.kill=kill??(child=>{if(child.exitCode!==null)return;if(process.platform==='win32'&&child.pid){const killer=this.spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.on('error',()=>child.kill());}else child.kill();});
  }
  key(chatId,id){return JSON.stringify([chatId,id]);}
  validate(mode,id){if(!TERMINAL_SHELLS.includes(mode)||typeof id!=='string'||!/^(?:powershell|cmd|wsl|terminal-[a-zA-Z0-9_-]{1,64})$/.test(id))throw Error('Unknown terminal tab or shell.');}
  folder(thread,mode,id=mode){return this.directories.get(this.key(thread.id,id))??thread.folder??this.home;}
  folders(thread){return Object.fromEntries(TERMINAL_SHELLS.map(mode=>[mode,this.folder(thread,mode)||this.home]));}
  spawnWsl(commandLine,cwd){const {file,args,options}=wslSpawn(commandLine,cwd,this.home);return this.spawn(file,args,options);}
  run(thread,command,mode='powershell',id=mode){
    this.validate(mode,id);
    if(typeof command!=='string'||!command.trim()||command.length>12000)throw Error('Enter a terminal command.');
    const key=this.key(thread.id,id);
    if(this.running.has(key))throw Error('A command is already running in this terminal tab.');
    if(this.modes.has(key)&&this.modes.get(key)!==mode)throw Error('The terminal shell does not match this tab.');
    if(!this.modes.has(key)&&[...this.modes.keys()].filter(k=>JSON.parse(k)[0]===thread.id).length>=24)throw Error('Too many terminal tabs. Close a tab first.');
    this.modes.set(key,mode);
    const cwd=this.folder(thread,mode,id)||this.home,workspace=thread.folder,isCmd=mode==='cmd',isWsl=mode==='wsl';
    const changesDirectory=isWsl?/^(?:cd|pushd)(?:\s+(?:"[^"]*"|'[^']*'|[^"';&|<>`\n])+)?$/.test(command):isCmd?/^(?:(?:cd|chdir)\s+(?:"[^"]*"|[^"&|<>])+|[a-z]:)$/i.test(command):/^(?:cd|sl|chdir|set-location)(?:\s+(?:"[^"]*"|'(?:[^']|'')*'|[^"';&|<>])+)?$/i.test(command);
    const commandLine=!changesDirectory?command:isWsl?command+' && pwd':isCmd?command+' && cd':command+'\nif ($?) { [Console]::WriteLine((Get-Location).ProviderPath) } else { exit 1 }';
    const options={cwd,windowsHide:true,stdio:['ignore','pipe','pipe']};
    const child=isWsl?this.spawnWsl(commandLine,cwd):isCmd?this.spawn(process.env.ComSpec||join(process.env.SystemRoot||'C:\\Windows','System32','cmd.exe'),['/d','/s','/c','"chcp 65001>nul & '+commandLine+'"'],{...options,windowsVerbatimArguments:true}):this.spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from('[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n'+commandLine,'utf16le').toString('base64')],options);
    const run={child,active:true};this.running.set(key,run);let location='';
    const output=(text,done=false)=>{if(run.active)this.send({type:'terminal',id:thread.id,mode,sessionId:id,text,done,folder:this.folder(thread,mode,id)||this.home});};
    for(const stream of [child.stdout,child.stderr]){stream.setEncoding('utf8');stream.on('data',text=>{if(changesDirectory&&stream===child.stdout)location=(location+text).slice(-32768);output(text);});}
    child.once('error',error=>output((isWsl&&error.code==='ENOENT'?wslMissing:error.message)+'\n'));
    child.once('close',(code,signal)=>{if(this.running.get(key)===run)this.running.delete(key);if(run.active&&changesDirectory&&code===0&&thread.folder===workspace){const folder=location.trimEnd().split(/\r?\n/).at(-1);if(isWsl?folder.startsWith('/'):isAbsolute(folder))this.directories.set(key,folder);}output('\n['+LABELS[mode]+' exited '+(signal||code)+']\n',true);});
  }
  stop(chatId,id='powershell'){this.validate('powershell',id);const run=this.running.get(this.key(chatId,id));if(run)this.kill(run.child);}
  close(chatId,id){this.validate('powershell',id);const key=this.key(chatId,id),run=this.running.get(key);if(run){run.active=false;this.kill(run.child);this.running.delete(key);}this.directories.delete(key);this.modes.delete(key);}
  reset(chatId){for(const key of new Set([...this.modes.keys(),...this.running.keys(),...this.directories.keys()])){const [chat,id]=JSON.parse(key);if(chatId===undefined||chatId===chat)this.close(chat,id);}}
}

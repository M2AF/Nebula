import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';import {dirname} from 'node:path';
import {executePcPlan} from './pc-assistant.mjs';
import {timerRequest} from './timer-request.mjs';
import {movieTvRequest,stremioPlayTool} from './stremio-tv-intent.mjs';
export class DesktopAssistant {
 constructor({file,pc,executable,tools,approve,onEvent=()=>{},convert,fileInfo=()=>[],enabled=()=>true}){Object.assign(this,{file,pc,executable,tools,approve,onEvent,convert,fileInfo,enabled});this.messages=[];this.followup=null;this.queue=Promise.resolve();}
 async init(){try{const value=JSON.parse(await readFile(this.file,'utf8'));if(value.version!==1||!Array.isArray(value.messages)||value.messages.length>500||value.messages.some(m=>!['user','assistant'].includes(m.role)||typeof m.content!=='string'))throw Error('Invalid assistant history.');this.messages=value.messages;}catch(e){if(e.code!=='ENOENT')this.historyError='Assistant history could not be read; original preserved: '+e.message;}return this;}
 snapshot(){return {messages:structuredClone(this.messages),busy:!!this.active,status:this.pc.status,error:this.historyError||''};}
 async save(){if(this.historyError)throw Error(this.historyError);const text=JSON.stringify({version:1,messages:this.messages.slice(-500)});const write=this.queue.then(async()=>{await mkdir(dirname(this.file),{recursive:true});await writeFile(this.file+'.tmp',text);await rename(this.file+'.tmp',this.file);});this.queue=write.catch(()=>{});await write;this.onEvent({kind:'state'});}
 async ask(text,{fileIds=[]}={}){
  if(this.active)throw Error('The desktop assistant is already working.');if(typeof text!=='string'||!text.trim()||text.length>4000)throw Error('Use a request of 1–4,000 characters.');if(this.historyError)throw Error(this.historyError);
  if(!Array.isArray(fileIds)||fileIds.length>10||fileIds.some(id=>typeof id!=='string'||id.length>100))throw Error('Attach up to 10 files.');
  const attachments=this.fileInfo(fileIds);const controller=new AbortController();this.active=controller;let finished;this.completion=new Promise(resolve=>finished=resolve);const signal=controller.signal,trace=[];this.messages.push({role:'user',content:text,at:Date.now(),...(fileIds.length?{fileIds,attachments}: {})});
  let answer,outputs=[];
  try{
   await this.save();const conversion=this.convert&&await this.convert(text,fileIds,signal);if(conversion){answer=conversion.answer;outputs=conversion.outputs||[];this.followup=null;}
   else{
    const movie=fileIds.length?null:movieTvRequest(text);
    if(!movie&&!this.enabled())throw Error('Enable the CPU desktop assistant in Tools & settings for PC controls. Image processing and file conversion do not need that model.');
    if(text.length>1200)throw Error('Please keep desktop control requests under 1,200 characters. Use the main chat for longer tasks.');
    this.onEvent({kind:'progress',text:'Preparing desktop controls...'});
    let plan=movie?{actions:[{tool:stremioPlayTool,arguments:movie}]}:timerRequest(text,this.followup);
    if(!plan){await this.pc.ready(await this.executable(),signal);plan=await this.pc.plan(text,{signal,previous:this.followup});}
    const tools=await this.tools(signal);
    if(movie&&!tools.some(tool=>tool.definition.function.name===stremioPlayTool))throw Error('Connect stremio_tv in Settings → Connections to play movies on your TV.');
    const result=await executePcPlan(plan,{tools,signal,approve:request=>this.approve({...request,scope:'assistant'},signal),record:async event=>{trace.push(event);this.onEvent({kind:'tool',event});}});
    answer=result.unsupported?'I handle desktop controls, local search, reminders, background removal, image upscaling and file conversions. Use the main chat for coding, research or general conversation.':result.answer;
    this.followup=result.question?{request:this.followup?.request||text,question:answer}:null;
   }
  }catch(error){answer=signal.aborted?'Desktop assistant task stopped.':'Desktop assistant: '+error.message;}
  finally{this.messages.push({role:'assistant',content:answer||'No action was completed.',at:Date.now(),outputs,tools:trace.map(e=>({name:e.name,ok:e.result?.ok!==false}))});try{await this.save();}finally{this.active=null;finished();this.onEvent({kind:'finished'});}}
  return this.snapshot();
 }
 cancel(){this.active?.abort();}
 async clear(){if(this.active)throw Error('Stop the assistant task before clearing its chat.');this.messages=[];this.followup=null;await this.save();return this.snapshot();}
 async close(){this.cancel();await this.completion;await this.queue;}
}

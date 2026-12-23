import {markdownDocumentLink} from './markdown-document-link.mjs';
import {panelHostAction,panelTheme,observePanelMode} from './app-panel-controls.mjs';
const origin='nebula-margin://app';
export function initializeMargin({api,getState,showTab,navigate,onClose}){
 const frame=document.getElementById('margin-frame'),status=document.getElementById('margin-status');let ready=false,documentId=null,currentPath='',loading=null,loadTimeout=null;const opens=new Map(),readReqs=new Map();let next=0;
 const send=data=>frame.contentWindow.postMessage({nebulaMargin:true,...data},origin);
 const setStatus=(text,error=false)=>{status.textContent=text;status.classList.toggle('sr-only',!error);};
 const main=document.querySelector('main'),expanded=()=>{if(ready)send({type:'expanded',value:main.classList.contains('panel-expanded')});};
 // Margin's own Expand uses the shared side-panel expand, so its icon follows that state however it changes.
 observePanelMode(main,expanded,theme);
 async function theme(){if(ready)send({type:'theme',css:panelTheme(await api.marginTheme(),main)});}
 function load(){if(!loading)loading=new Promise((resolve,reject)=>{loadTimeout=setTimeout(()=>{loadTimeout=null;loading=null;reject(Error('Margin could not finish loading. Reopen the Margin tab to retry.'));},10000);frame._marginReady=()=>{clearTimeout(loadTimeout);loadTimeout=null;resolve();};frame.src=origin+'/index.html';});return loading;}
 function close(){clearTimeout(loadTimeout);loadTimeout=null;frame._marginReady=null;for(const item of opens.values())item.reject(Error('Margin was closed.'));opens.clear();for(const item of readReqs.values()){clearTimeout(item.timer);item.reject(Error('Margin was closed.'));}readReqs.clear();ready=false;loading=null;documentId=null;currentPath='';onClose?.();void api.marginDirty({dirty:false,name:''}).catch(()=>{});frame.src='about:blank';setStatus('');}
 function getReadAloudText(){
  if(!ready)return Promise.reject(Error('Margin Markdown is still loading.'));
  const requestId='ra-'+String(++next);
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{readReqs.delete(requestId);reject(Error('Could not read the current Markdown document.'));},5000);
   readReqs.set(requestId,{resolve,reject,timer});
   send({type:'read-aloud-text',requestId});
  });
 }
 async function present(doc){await load();if(!doc)return;const id=String(++next);const opened=new Promise((resolve,reject)=>opens.set(id,{resolve,reject,doc}));send({type:'open',id,document:doc});return opened;}
 async function openLink(target,baseId){showTab('margin');try{setStatus('Opening Markdown…');const state=getState();const doc=await api.marginOpen({target,chatId:state.id,baseId});await present(doc);setStatus(currentPath||'Margin');}catch(e){setStatus(e.message,true);}}
 window.addEventListener('message',event=>{if(event.source!==frame.contentWindow||event.origin!==origin||!event.data?.margin)return;const data=event.data;
  if(data.type==='ready'){ready=true;frame._marginReady?.();expanded();void theme().catch(e=>{setStatus(e.message,true);});}
  if(data.type==='host-action')panelHostAction('margin',data.action,showTab);
  if(data.type==='state')void api.marginDirty({dirty:data.dirty===true,name:typeof data.name==='string'?data.name.slice(0,240):''});
  if(data.type==='active'){documentId=typeof data.id==='string'?data.id:null;currentPath=typeof data.path==='string'?data.path:'';setStatus(currentPath||(typeof data.name==='string'?data.name:'Margin'));}
  if(data.type==='agent-reply'&&typeof data.requestId==='string')void api.marginAgentReply({requestId:data.requestId,value:data.value,error:typeof data.error==='string'?data.error:undefined}).catch(()=>{});
  if(data.type==='read-aloud-reply'&&typeof data.requestId==='string'&&readReqs.has(data.requestId)){const item=readReqs.get(data.requestId);readReqs.delete(data.requestId);clearTimeout(item.timer);if(data.error)item.reject(Error(data.error));else item.resolve(data.value);}
  if(data.type==='local-document'){documentId=null;currentPath='';setStatus(typeof data.name==='string'?data.name+' · opened locally':'Margin');}
  if(data.type==='opened'){const item=opens.get(data.id);if(!item)return;opens.delete(data.id);if(data.error)item.reject(Error(data.error));else{if(data.opened){documentId=item.doc.id;currentPath=item.doc.path;}item.resolve(data.opened);}}
  if(data.type==='link'){if(markdownDocumentLink(data.href))void openLink(data.href,documentId);else if(/^https?:\/\//i.test(data.href))void navigate(data.href);}
  if(data.type==='request'&&typeof data.id==='string')void(async()=>{try{let value;if(data.action==='pick')value=await api.marginPick();else if(data.action==='save')value=await api.marginSaveAs({name:data.name,text:data.text});else if(data.action==='save-file')value=await api.marginSave({id:data.docId,text:data.text});else if(data.action==='spelling')value=await api.spelling(data.word);else if(data.action==='writing-review')value=await api.writingReview(data.payload);else if(data.action==='writing-cancel')value=await api.writingCancel(data.job);else throw Error('Unknown Margin action.');if(value&&['pick','save','save-file'].includes(data.action)){documentId=value.id;currentPath=value.path;setStatus(currentPath);}send({type:'reply',id:data.id,value});}catch(e){send({type:'reply',id:data.id,error:String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')});}})();
 });
 // The agent's md_ tools: main asks, the Margin frame answers. Changes bring Margin into view so the user can watch.
 api.onEvent(event=>{if(event.type==='margin-theme')void theme().catch(e=>{setStatus(e.message,true);});
  if(event.type==='margin-agent'&&typeof event.requestId==='string')void(async()=>{try{if(!['list','read','text'].includes(event.op))showTab('margin');await load();if(!ready)throw Error('Margin is not ready.');send({type:'agent',requestId:event.requestId,op:event.op,args:event.args});}catch(e){await api.marginAgentReply({requestId:event.requestId,error:e.message}).catch(()=>{});}})();});
 return {open:async()=>{showTab('margin');await load();await theme();},openLink,theme,persist:()=>{if(ready)send({type:'persist'});},close,getReadAloudText,isOpen:()=>Boolean(loading||ready)};
}

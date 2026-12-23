// Runs after the real Margin app and its bundled marked/DOMPurify libraries.
(()=>{
 const pending=new Map();let next=0;
 const send=(type,data={})=>parent.postMessage({margin:true,type,...data},'*');
 const request=(action,data={})=>new Promise((resolve,reject)=>{const id=String(++next);pending.set(id,{resolve,reject});send('request',{id,action,...data});});
 editor.spellcheck=true;filename.spellcheck=false;
 initializeSpelling({check:word=>request('spelling',{word})});
 initializeWriting({review:payload=>request('writing-review',{payload}),cancel:job=>request('writing-cancel',{job}),targets:[{field:editor,host:'.toolbar'}]});

 // Tabs: several Markdown documents at once. The active tab lives in Margin's own editor, filename, savedText and
 // savedName (so Margin's draft recovery keeps working); the other tabs are kept here and in localStorage.
 const TABS='nebula-margin.tabs',MAX=8;let tabs=[],active=0;
 const key=()=>'t'+Math.random().toString(36).slice(2,10);
 const blank=(name='untitled.md',text='')=>({key:key(),name,text,savedText:text,savedName:name,path:'',docId:null});
 const isActive=t=>t===tabs[active];
 const nameOf=t=>isActive(t)?filename.value:t.name;
 const textOf=t=>isActive(t)?editor.value:t.text;
 const tabDirty=t=>isActive(t)?dirty():t.text!==t.savedText||t.name!==t.savedName;
 const capture=()=>{const t=tabs[active];if(t)Object.assign(t,{name:filename.value,text:editor.value,savedText,savedName});};
 const saveTabs=()=>{try{localStorage.setItem(TABS,JSON.stringify({active,tabs:tabs.map(({key,name,text,savedText,savedName,path})=>({key,name,text,savedText,savedName,path}))}));}catch{}};
 const state=()=>{const changed=tabs.find(tabDirty);send('state',{dirty:tabs.length?!!changed:dirty(),name:changed?nameOf(changed):filename.value});};
 const announce=t=>{if(isActive(t))send('active',{id:t.docId||null,path:t.path||'',name:nameOf(t)});};
 const bar=document.createElement('div');bar.className='margin-tabs';bar.setAttribute('role','tablist');bar.setAttribute('aria-label','Open Markdown documents');
 const badge=document.createElement('span');badge.className='margin-agent-badge';badge.textContent='Agent editing';badge.hidden=true;
 function drawTabs(){bar.replaceChildren(...tabs.map((t,i)=>{
  const item=document.createElement('div'),name=document.createElement('button'),close=document.createElement('button'),label=nameOf(t)||'untitled.md';
  item.className='margin-tab'+(i===active?' margin-tab-active':'');
  name.type='button';name.className='margin-tab-name';name.setAttribute('role','tab');name.setAttribute('aria-selected',String(i===active));name.title=t.path||label;name.textContent=(tabDirty(t)?'• ':'')+label;name.onclick=()=>select(i);
  close.type='button';close.className='margin-tab-close';close.title='Close';close.setAttribute('aria-label','Close '+label);close.textContent='×';close.onclick=e=>{e.stopPropagation();closeTab(i);};
  item.addEventListener('auxclick',e=>{if(e.button===1){e.preventDefault();closeTab(i);}});
  item.append(name,close);return item;}),badge);}
 function show(i){active=i;const t=tabs[i];editor.value=t.text;filename.value=t.name;savedText=t.savedText;savedName=t.savedName;render();$('draft-state').textContent=t.path||'Draft saved locally';drawTabs();state();announce(t);}
 function select(i){if(i===active||!tabs[i])return;capture();show(i);persist();}
 function addTab(t){if(tabs.length>=MAX)throw Error('Margin has '+MAX+' tabs open. Close one first.');capture();tabs.push(t);show(tabs.length-1);persist();return t;}
 function closeTab(i,force=false){const t=tabs[i];if(!t)return false;if(!force&&tabDirty(t)&&!confirm(nameOf(t)+' has changes that have not been saved to a file. Close it?'))return false;capture();tabs.splice(i,1);if(!tabs.length)tabs.push(blank());show(i<active?active-1:i===active?Math.min(i,tabs.length-1):active);persist();return true;}
 const reusable=()=>{const t=tabs[active];return !t.path&&!dirty();};
 // Record which file a tab belongs to (after an open or a save).
 const mark=(t,doc)=>{t.path=doc?.path||'';t.docId=doc?.id||null;if(isActive(t))$('draft-state').textContent=t.path||'Draft saved locally';saveTabs();drawTabs();state();announce(t);};
 // Opens a document in its existing tab, a reusable blank tab or a new tab; never asks to replace another document.
 function openDocument(doc){
  const same=p=>p&&doc.path&&p.toLowerCase()===doc.path.toLowerCase(),existing=tabs.findIndex(t=>same(t.path));
  if(existing>=0){select(existing);const t=tabs[active];if(!dirty()){setDocument(doc.text,doc.name);mark(t,doc);}else if(!t.docId&&doc.id){t.docId=doc.id;announce(t);}return t;}
  const t=reusable()?tabs[active]:addTab(blank(doc.name,doc.text));setDocument(doc.text,doc.name);mark(t,doc);return t;
 }
 const basePersist=persist;persist=()=>{basePersist();capture();saveTabs();drawTabs();};
 // New, Open and dropping a file ask Margin whether the document can be replaced: keep it and use another tab instead.
 canReplace=()=>{if(reusable())return true;try{addTab(blank());return true;}catch(e){notify(e.message);return false;}};
 try{const saved=JSON.parse(localStorage.getItem(TABS));if(saved&&Array.isArray(saved.tabs))tabs=saved.tabs.filter(t=>t&&['key','name','text','savedText','savedName'].every(k=>typeof t[k]==='string')).slice(0,MAX).map(t=>({...t,path:typeof t.path==='string'?t.path:'',docId:null}));if(tabs.length)active=Math.min(Math.max(0,Number.isInteger(saved.active)?saved.active:0),tabs.length-1);}catch{tabs=[];}
 if(!tabs.length)tabs=[{...blank(filename.value,editor.value),savedText,savedName}];
 else Object.assign(tabs[active],{name:filename.value,text:editor.value,savedText,savedName});
 const recovered=$('draft-state').textContent;document.querySelector('main').prepend(bar);show(active);if(!tabs[active].path)$('draft-state').textContent=recovered;

 const showDocument=doc=>{if(!doc)return false;try{openDocument(doc);return true;}catch(e){notify(e.message);return false;}};
 const theme=document.createElement('style');theme.id='nebula-theme';document.head.append(theme);
 const tabStyle=document.createElement('style');tabStyle.textContent='.margin-tabs{display:flex;gap:4px;align-items:flex-end;overflow-x:auto;margin:-10px 0 16px;border-bottom:1px solid var(--line);scrollbar-width:thin}.margin-tab{display:flex;align-items:center;flex-shrink:0;max-width:230px;border:1px solid var(--line);border-bottom:0;border-radius:8px 8px 0 0;background:var(--bg)}.margin-tab-active{background:var(--paper);box-shadow:inset 0 2px 0 var(--accent)}.margin-tab button{border:0;background:transparent;color:var(--muted);border-radius:8px 8px 0 0}.margin-tab .margin-tab-name{padding:6px 4px 6px 12px;overflow:hidden;text-overflow:ellipsis;max-width:200px}.margin-tab-active .margin-tab-name{color:var(--ink);font-weight:600}.margin-tab .margin-tab-close{padding:4px 10px 4px 5px;font-size:16px;line-height:1}.margin-tab .margin-tab-close:hover{color:var(--ink)}.margin-agent-badge{margin:0 0 6px auto;flex-shrink:0;padding:2px 10px;border-radius:999px;background:var(--wash);color:var(--accent);font-size:11px;font-weight:600}';document.head.append(tabStyle);
 $('theme').hidden=true;$('theme').disabled=true;
 document.querySelector('.brand .mark').textContent='';
 $('open').textContent='Open';$('open').title='Open a Markdown file in a new tab';
 $('save').textContent='Save';$('save').title='Save over the opened file, or save a new copy (Ctrl+S)';
 const saveAsButton=document.createElement('button');saveAsButton.id='save-as';saveAsButton.type='button';saveAsButton.title='Save a new Markdown copy';$('save').after(saveAsButton);
 const svg=path=>'<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
 for(const [id,label,path]of [['new','New','<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M12 12v6M9 15h6"/>'],['open','Open','<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2M3 8h18l-3 12H5z"/>'],['save','Save','<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2zM7 3v6h10V3M7 21v-8h10v8"/>'],['save-as','Save as','<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2zM7 3v6h10V3M12 12v6M9 15h6"/>']]){const button=$(id);button.setAttribute('aria-label',label);button.innerHTML='<span class="margin-compact-icon">'+svg(path)+'</span><span class="margin-control-label">'+label+'</span>';}
 const minimize=document.createElement('button');minimize.id='margin-minimize';minimize.className='margin-host-button';minimize.type='button';minimize.title='Minimize Margin (keep running)';minimize.setAttribute('aria-label','Minimize Margin');minimize.innerHTML=svg('<path d="M5 12h14"/>');minimize.onclick=()=>{persist();state();send('host-action',{action:'minimize'});};
 const expand=document.createElement('button');expand.id='margin-expand';expand.className='margin-host-button';expand.type='button';
 const expanded=value=>{expand.setAttribute('aria-pressed',String(value));expand.setAttribute('aria-label',value?'Restore chat':'Expand Margin');expand.title=value?'Restore chat':'Expand Margin';expand.innerHTML=svg(value?'<path d="M4 10h6V4M20 14h-6v6M10 10 3 3M14 14l7 7"/>':'<path d="M8 3H3v5M16 21h5v-5M3 3l7 7M21 21l-7-7"/>');};expanded(false);
 expand.onclick=()=>send('host-action',{action:'expand'});
 const close=document.createElement('button');close.id='margin-close';close.className='margin-host-button';close.type='button';close.title='Close Margin';close.setAttribute('aria-label','Close Margin');close.innerHTML=svg('<path d="m6 6 12 12M18 6 6 18"/>');close.onclick=()=>{persist();state();send('host-action',{action:'close'});};
 document.querySelector('body>header .actions').append(minimize,expand,close);
 document.querySelector('.footnote').lastElementChild.textContent='Ctrl / ⌘ S to save · Drop a .md file to open it in a new tab';
 const busy=async(button,work)=>{button.disabled=true;try{await work();}catch(e){notify(e.message);}finally{button.disabled=false;}};
 const saveAs=()=>busy(saveAsButton,async()=>{const t=tabs[active],text=editor.value,name=filename.value;const saved=await request('save',{name,text});if(saved){filename.value=saved.name;savedText=text;savedName=saved.name;render();persist();mark(t,saved);notify('Saved new copy: '+saved.name);}});
 // Save writes over the file this tab was opened from (Nebula refuses if it changed on disk meanwhile); a tab
 // without a file, including one restored after a restart, saves a new copy instead.
 const saveFile=()=>{const t=tabs[active];if(!t.docId)return saveAs();return busy($('save'),async()=>{const text=editor.value;const saved=await request('save-file',{docId:t.docId,text});savedText=text;filename.value=saved.name;savedName=saved.name;render();persist();mark(t,saved);notify('Saved '+saved.name);});};
 $('save').onclick=saveFile;saveAsButton.onclick=saveAs;
 $('open').onclick=async()=>{try{const doc=await request('pick');if(doc)openDocument(doc);}catch(e){notify(e.message);}};
 const originalReadFile=readFile;readFile=async file=>{await originalReadFile(file);mark(tabs[active],null);send('local-document',{name:filename.value});};
 for(const element of [editor,filename])element.addEventListener('input',state);
 let drawTimer;editor.addEventListener('input',()=>{clearTimeout(drawTimer);drawTimer=setTimeout(drawTabs,150);});filename.addEventListener('input',drawTabs);
 document.addEventListener('click',e=>{if(e.target.closest('#new')){const before=tabs[active];queueMicrotask(()=>{const t=tabs[active];if(t!==before||!before.path)mark(t,null);if(editor.value===''&&filename.value==='untitled.md')send('local-document',{name:filename.value});});}const link=e.target.closest('#preview a[href]');if(link){e.preventDefault();e.stopImmediatePropagation();send('link',{href:link.getAttribute('href')});}},true);
 document.addEventListener('drop',()=>setTimeout(state,100));

 // The agent's md_ tools. Edits change the tab like typing would and stay unsaved until the user approves a save.
 let badgeTimer;
 const index=tab=>{if(tab===undefined||tab===null||tab==='')return active;const i=tabs.findIndex(t=>t.key===tab);if(i<0)throw Error('No open Margin tab '+tab+'. Use md_list to see the open tabs.');return i;};
 const lineCount=text=>text===''?0:text.split('\n').length;
 const info=t=>({tab:t.key,name:nameOf(t),file:t.path||null,unsaved:tabDirty(t),active:isActive(t),lines:lineCount(textOf(t)),characters:textOf(t).length,canSaveOver:!!t.docId});
 const follow=(i,note)=>{select(i);badge.hidden=false;clearTimeout(badgeTimer);badgeTimer=setTimeout(()=>{badge.hidden=true;},8000);if(note)notify('Agent: '+note);drawTabs();};
 const write=(i,start,end,text,note)=>{follow(i,note);editor.setRangeText(text,start,end,'end');render();persist();state();return info(tabs[active]);};
 const text=(value,label)=>{if(typeof value!=='string')throw Error(label+' must be text.');if(value.length>5*1024*1024||value.includes('\0'))throw Error(label+' is not valid Markdown text.');return value;};
 const agent={
  list:()=>({tabs:tabs.map(info)}),
  read:({tab,from=1,lines=400})=>{const t=tabs[index(tab)],all=textOf(t).split('\n'),start=Math.max(1,Math.floor(from)||1),count=Math.min(2000,Math.max(1,Math.floor(lines)||400));return {...info(t),fromLine:start,toLine:Math.min(all.length,start+count-1),text:all.slice(start-1,start-1+count).join('\n')};},
  text:({tab})=>{const t=tabs[index(tab)];return {tab:t.key,name:nameOf(t),file:t.path||null,docId:t.docId,unsaved:tabDirty(t),text:textOf(t)};},
  open:({document:doc})=>{if(!doc||typeof doc.text!=='string')throw Error('Invalid Markdown document.');const t=openDocument(doc);follow(tabs.indexOf(t),'opened '+doc.name);return info(t);},
  new:({name,text:value=''})=>{const label=(typeof name==='string'&&name.trim()?name.trim():'untitled.md').replace(/[<>:"/\\|?*\x00-\x1f]/g,'-');const t=addTab(blank(/\.(md|markdown|mdown|mkd)$/i.test(label)?label:label+'.md',''));return write(tabs.indexOf(t),0,0,text(value,'text'),'new document '+t.name);},
  replace:({tab,find,replace,all=false})=>{const i=index(tab),t=tabs[i],body=textOf(t);text(find,'find');text(replace,'replace');if(!find)throw Error('find must not be empty.');const count=body.split(find).length-1;
   if(!count)throw Error('That text is not in '+nameOf(t)+'. Use md_read and copy the text exactly.');
   if(count>1&&!all)throw Error('That text appears '+count+' times in '+nameOf(t)+'. Include more surrounding text, or set all to true.');
   if(count>1)return write(i,0,body.length,body.split(find).join(replace),'replaced '+count+' matches in '+nameOf(t));
   const at=body.indexOf(find);return write(i,at,at+find.length,replace,'edited '+nameOf(t));},
  insert:({tab,text:value,line,after})=>{const i=index(tab),t=tabs[i],body=textOf(t);text(value,'text');let at;
   if(typeof after==='string'&&after){const count=body.split(after).length-1;if(count!==1)throw Error(count?'The after text appears '+count+' times; include more of it.':'The after text is not in '+nameOf(t)+'.');at=body.indexOf(after)+after.length;}
   else if(Number.isInteger(line)){const lines=body.split('\n');if(line<1||line>lines.length+1)throw Error('Line '+line+' does not exist; '+nameOf(t)+' has '+lines.length+' lines.');at=line>lines.length?body.length:lines.slice(0,line-1).reduce((n,l)=>n+l.length+1,0);if(at<body.length&&!value.endsWith('\n'))value+='\n';}
   else at=body.length;
   if(at===body.length&&body&&!body.endsWith('\n')&&!value.startsWith('\n'))value='\n'+value;
   return write(i,at,at,value,'edited '+nameOf(t));},
  rewrite:({tab,text:value})=>{const i=index(tab);return write(i,0,textOf(tabs[i]).length,text(value,'text'),'rewrote '+nameOf(tabs[i]));},
  saved:({tab,doc,text:value})=>{const t=tabs[index(tab)];if(!doc||typeof doc.name!=='string')throw Error('Invalid saved document.');
   if(isActive(t)){savedText=value;savedName=doc.name;filename.value=doc.name;render();persist();}else Object.assign(t,{savedText:value,savedName:doc.name,name:doc.name});mark(t,doc);return info(t);},
  close:({tab,discard=false})=>{const i=index(tab),t=tabs[i],label=nameOf(t);if(tabDirty(t)&&!discard)throw Error(label+' has unsaved changes.');closeTab(i,true);return {closed:label,tabs:tabs.map(info)};}
 };

 window.addEventListener('message',event=>{if(event.source!==parent||event.origin!=='null'||!event.data?.nebulaMargin)return;const data=event.data;if(data.type==='reply'){const item=pending.get(data.id);if(!item)return;pending.delete(data.id);data.error?item.reject(Error(data.error)):item.resolve(data.value);}
  if(data.type==='theme'&&typeof data.css==='string')theme.textContent=data.css;
  if(data.type==='expanded')expanded(data.value===true);
  if(data.type==='standalone-drag'&&data.enabled&&!document.body.dataset.standaloneDrag){
   document.body.dataset.standaloneDrag='1';
   const hdr=document.querySelector('body > header');
   if(hdr){
    let dragId=null;
    const interactive='button,input,select,textarea,a,[role="button"],[tabindex]';
    hdr.addEventListener('pointerdown',e=>{if(e.button!==0||e.target.closest(interactive))return;dragId=e.pointerId;try{hdr.setPointerCapture(dragId);}catch{}send('window-drag',{phase:'start'});});
    hdr.addEventListener('pointermove',e=>{if(dragId!==e.pointerId)return;send('window-drag',{phase:'move'});});
    const endDrag=e=>{if(dragId!==e.pointerId)return;try{hdr.releasePointerCapture(dragId);}catch{}dragId=null;send('window-drag',{phase:'end'});};
    hdr.addEventListener('pointerup',endDrag);hdr.addEventListener('pointercancel',endDrag);
    hdr.addEventListener('dblclick',e=>{if(e.target.closest(interactive))return;send('window-drag',{phase:'toggle-maximize'});});
   }
  }
  if(data.type==='open'){try{const opened=showDocument(data.document);send('opened',{id:data.id,opened});}catch(e){send('opened',{id:data.id,opened:false,error:e.message});}}
  if(data.type==='persist'){persist();state();}
  if(data.type==='read-aloud-text'&&typeof data.requestId==='string'){
   let selection='';
   if(typeof editor.selectionStart==='number'&&typeof editor.selectionEnd==='number'&&editor.selectionEnd>editor.selectionStart){selection=editor.value.slice(editor.selectionStart,editor.selectionEnd).trim();}
   if(!selection){const sel=window.getSelection?.(),previewEl=document.getElementById('preview');if(sel&&!sel.isCollapsed&&previewEl&&previewEl.contains(sel.anchorNode)&&previewEl.contains(sel.focusNode))selection=sel.toString().trim();}
   send('read-aloud-reply',{requestId:data.requestId,value:{text:editor.value,selection,isSelection:Boolean(selection),title:filename.value||'Untitled'}});
  }
  if(data.type==='agent'&&typeof data.requestId==='string'){let value,error;try{const op=Object.hasOwn(agent,data.op)?agent[data.op]:null;if(!op)throw Error('Unknown Margin operation.');value=op(data.args&&typeof data.args==='object'?data.args:{});}catch(e){error=e.message;}send('agent-reply',{requestId:data.requestId,value,error});}
 });
 send('ready');state();
})();

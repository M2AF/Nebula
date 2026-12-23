import {spellingCandidate} from './spelling-core.mjs';
export function initializeSpelling({check,root=document,eligible=()=>true}={}){
 const doc=root.ownerDocument||root,win=doc.defaultView,panel=doc.createElement('div'),mirror=doc.createElement('div');
 panel.className='nebula-spelling';panel.setAttribute('popover','manual');panel.setAttribute('role','group');panel.setAttribute('aria-label','Spelling suggestions');mirror.className='nebula-spelling-mirror';mirror.setAttribute('aria-hidden','true');doc.body.append(panel,mirror);
 let field=null,shown=null,timer=null,serial=0,composing=false,dismissed='',lastAnnouncement='',tracked='';
 const allowed=el=>el&&(el.tagName==='TEXTAREA'||el.tagName==='INPUT'&&['text','search'].includes(el.type))&&!el.disabled&&!el.readOnly&&el.getAttribute('spellcheck')!=='false'&&eligible(el);
 const key=c=>c?c.start+':'+c.end+':'+c.caret+':'+c.word:'';
 function hide(){shown=null;if(panel.matches(':popover-open'))panel.hidePopover();}
 function current(){return allowed(field)&&doc.activeElement===field&&!composing?spellingCandidate(field.value,field.selectionStart,field.selectionEnd):null;}
 function position(){
  if(!shown)return;const rect=field.getBoundingClientRect(),css=win.getComputedStyle(field);
  for(const name of ['fontFamily','fontSize','fontWeight','fontStyle','letterSpacing','lineHeight','paddingTop','paddingRight','paddingBottom','paddingLeft','borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth','boxSizing','textIndent','tabSize'])mirror.style[name]=css[name];
  mirror.style.width=rect.width+'px';mirror.style.whiteSpace=field.tagName==='INPUT'?'pre':'pre-wrap';mirror.textContent=field.value.slice(0,field.selectionStart);const caret=doc.createElement('span');caret.textContent='\u200b';mirror.append(caret);
  const lineHeight=parseFloat(css.lineHeight)||parseFloat(css.fontSize)*1.5,x=rect.left+field.clientLeft+caret.offsetLeft-field.scrollLeft,y=rect.top+field.clientTop+caret.offsetTop-field.scrollTop+lineHeight;
  const left=Math.max(8,Math.min(x,win.innerWidth-panel.offsetWidth-8));let top=Math.min(rect.bottom,y)+4;if(top+panel.offsetHeight>win.innerHeight-8)top=Math.max(8,Math.min(rect.bottom,y)-lineHeight-panel.offsetHeight-4);
  panel.style.left=left+'px';panel.style.top=top+'px';
 }
 function accept(replacement){
  const active=shown;if(!active||field!==active.field||field.value!==active.value||key(current())!==key(active.candidate)){hide();return;}
  const {candidate}=active,caret=candidate.start+replacement.length+Math.max(0,candidate.caret-candidate.end);hide();serial++;
  field.focus({preventScroll:true});field.setSelectionRange(candidate.start,candidate.end);let fired=false;const mark=()=>{fired=true;};field.addEventListener('input',mark,{once:true});let inserted=false;try{inserted=doc.execCommand('insertText',false,replacement);}catch{}field.removeEventListener('input',mark);
  if(!inserted)field.setRangeText(replacement,candidate.start,candidate.end,'end');field.setSelectionRange(caret,caret);if(!fired)field.dispatchEvent(new Event('input',{bubbles:true}));
 }
 function show(candidate,result,value){
  const host=field.closest('dialog')||doc.body;if(panel.parentElement!==host){hide();host.append(panel);}panel.replaceChildren();
  const typo=doc.createElement('span');typo.className='spelling-typo';typo.textContent=candidate.word;panel.append(typo);
  result.suggestions.slice(0,3).forEach((suggestion,index)=>{const button=doc.createElement('button');button.type='button';button.tabIndex=-1;button.className='spelling-choice';button.textContent=suggestion;button.setAttribute('aria-label','Replace '+candidate.word+' with '+suggestion);if(!index){const hint=doc.createElement('kbd');hint.textContent='Tab';button.append(hint);}button.onclick=()=>accept(suggestion);panel.append(button);});
  const dismiss=doc.createElement('button');dismiss.type='button';dismiss.tabIndex=-1;dismiss.className='spelling-dismiss';dismiss.textContent='×';dismiss.setAttribute('aria-label','Dismiss spelling suggestion');dismiss.onclick=()=>{dismissed=key(candidate);hide();};panel.append(dismiss);
  shown={candidate,value,field,suggestion:result.suggestions[0]};panel.showPopover();position();
  const announcement=candidate.word+': '+result.suggestions[0]+'. Tab to accept.';if(lastAnnouncement!==announcement){panel.setAttribute('aria-label',announcement);lastAnnouncement=announcement;}
 }
 function schedule(){clearTimeout(timer);serial++;hide();const candidate=current();tracked=key(candidate);if(!candidate||key(candidate)===dismissed)return;const version=serial,target=field,value=field.value;
  timer=setTimeout(async()=>{try{const result=await check(candidate.word);if(version!==serial||field!==target||field.value!==value||key(current())!==key(candidate))return;if(result?.misspelled&&Array.isArray(result.suggestions)&&result.suggestions.length)show(candidate,result,value);}catch{/* Typing and normal Tab behavior stay available if the checker is unavailable. */}},140);
 }
 root.addEventListener('focusin',event=>{if(allowed(event.target)){field=event.target;field.spellcheck=true;dismissed='';schedule();}else if(!panel.contains(event.target)){field=null;serial++;hide();}});
 root.addEventListener('input',event=>{if(event.target===field){dismissed='';schedule();}});
 root.addEventListener('selectionchange',()=>{if(field&&key(current())!==tracked)schedule();});
 root.addEventListener('keyup',event=>{if(event.target===field&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))schedule();});
 root.addEventListener('keydown',event=>{
  if(event.target!==field||event.isComposing||composing||!shown)return;
  if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();dismissed=key(shown.candidate);hide();return;}
  if(event.key==='Tab'&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&key(current())===key(shown.candidate)){event.preventDefault();event.stopImmediatePropagation();accept(shown.suggestion);}
 },true);
 root.addEventListener('compositionstart',()=>{composing=true;serial++;hide();});root.addEventListener('compositionend',()=>{composing=false;schedule();});
 root.addEventListener('pointerdown',event=>{if(event.target!==field&&!panel.contains(event.target)){serial++;hide();}});panel.addEventListener('pointerdown',event=>event.preventDefault());
 root.addEventListener('scroll',()=>{if(shown)position();},true);win.addEventListener('resize',position);win.addEventListener('blur',()=>{serial++;hide();});
 return {refresh:schedule,hide};
}

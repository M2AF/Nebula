export function initializeWriting({review,cancel,targets,root=document}={}){
 const doc=root.ownerDocument||root;let active=null;
 const el=(tag,text)=>{const n=doc.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
 const action=(label,run)=>{const b=el('button',label);b.type='button';b.onclick=run;return b;};
 function open(field){
  if(active)return;const start=field.selectionStart,end=field.selectionEnd,value=field.value,selected=start!==end,source=selected?value.slice(start,end):value;if(!source.trim())return;
  const id=(crypto.randomUUID?.()??Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')),dialog=el('dialog');dialog.className='writing-review';dialog.setAttribute('aria-label','Improve writing');
  const heading=el('h2','Improve writing'),scope=el('p',selected?'Selected text':'Whole draft'),status=el('p','Reviewing grammar and punctuation locally…');status.setAttribute('role','status');
  const compare=el('div');compare.className='writing-compare';const old=el('section'),proposed=el('section'),original=el('pre',source),revision=el('pre');old.append(el('h3','Original'),original);proposed.append(el('h3','Proposed'),revision);compare.append(old,proposed);compare.hidden=true;
  const footer=el('footer');let result=null,finished=false,closed=false;
  const apply=action('Apply',()=>{if(!result)return;if(!unchanged()){check();return;}const top=field.scrollTop;dialog.close();field.focus({preventScroll:true});field.setSelectionRange(selected?start:0,selected?end:value.length);let fired=false;const mark=()=>{fired=true;};field.addEventListener('input',mark,{once:true});let inserted=false;try{if(doc.activeElement===field)inserted=doc.execCommand('insertText',false,result.text);}catch{}field.removeEventListener('input',mark);if(!inserted)field.setRangeText(result.text,selected?start:0,selected?end:value.length,'end');if(!fired)field.dispatchEvent(new Event('input',{bubbles:true}));field.scrollTop=top;});apply.disabled=true;
  const dismiss=action('Cancel',()=>dialog.close()),retry=action('Review again',()=>{dialog.close();open(field);});retry.hidden=true;footer.append(retry,dismiss,apply);
  dialog.append(heading,scope,status,compare,footer);doc.body.append(dialog);active=dialog;
  const unchanged=()=>field.isConnected&&field.value===value&&!field.readOnly&&!field.disabled&&field.getClientRects().length>0;
  const check=()=>{if(!unchanged()){apply.disabled=true;retry.hidden=field.getClientRects().length===0;status.textContent='Your draft changed or is no longer visible. Return to it and review again before applying.';}else if(finished&&result?.changed)apply.disabled=false;};
  const onInput=e=>{if(e.target===field)check();};doc.addEventListener('input',onInput);
  dialog.addEventListener('close',()=>{closed=true;active=null;doc.removeEventListener('input',onInput);if(!finished)void cancel(id).catch(()=>{});dialog.remove();if(field.isConnected)field.focus({preventScroll:true});});
  dialog.showModal();
  void review({id,text:source}).then(value=>{if(closed)return;finished=true;result=value;if(!value||typeof value.text!=='string')throw Error('No valid writing revision was returned.');dismiss.textContent='Dismiss';if(!value.changed){status.textContent='No changes suggested.';return;}revision.textContent=value.text;compare.hidden=false;status.textContent='Review the proposed wording before applying.';check();}).catch(error=>{if(closed)return;finished=true;status.textContent=String(error.message).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');dismiss.textContent='Dismiss';});
 }
 const buttons=[];for(const target of targets||[]){const field=typeof target.field==='string'?doc.querySelector(target.field):target.field;if(!field)continue;const b=action('',()=>open(field));b.className='writing-trigger subtle icon-button';b.title='Improve writing';b.setAttribute('aria-label','Improve writing');b.innerHTML='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m4 17-1 4 4-1L19 8l-3-3L4 17ZM14 7l3 3M5 5h4M7 3v4M19 16v5M16.5 18.5h5"/></svg>';b.addEventListener('pointerdown',e=>e.preventDefault());const host=target.host&&doc.querySelector(target.host);host?host.append(b):field.before(b);const state=()=>b.disabled=field.disabled||field.readOnly||!field.value.trim();field.addEventListener('input',state);state();buttons.push(b);}
 return {open,close:()=>active?.close(),refresh:()=>buttons.forEach(b=>{b.disabled=false;})};
}

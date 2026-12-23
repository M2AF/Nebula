// Settings notes become hover help. root holds the notes (the Settings dialog, or the Dashboard's model views);
// area is the visible region the popup stays inside, clipped to the window.
export function initializeSettingsHelp(root=document.getElementById('settings-dialog'),{id='settings-help-popup',area=root}={}){
 const tip=document.createElement('div');tip.id=id;tip.className='settings-help-popup';tip.role='tooltip';tip.hidden=true;root.append(tip);let active;
 function hide(){tip.hidden=true;active=null;}
 const visibleBounds=()=>{const r=area.getBoundingClientRect(),left=Math.max(0,r.left),top=Math.max(0,r.top),right=Math.min(innerWidth,r.right),bottom=Math.min(innerHeight,r.bottom);return {left,top,right,bottom,width:right-left};};
 function show(target){
  active=target;tip.textContent=target.dataset.help;tip.hidden=false;
  const box=target.getBoundingClientRect(),bounds=visibleBounds();
  tip.style.width=Math.min(400,bounds.width-50)+'px';
  const rect=tip.getBoundingClientRect();
  tip.style.left=Math.max(bounds.left+12,Math.min(box.left,bounds.right-rect.width-12))+'px';
  const below=box.bottom+8,above=box.top-rect.height-8;
  const top=below+rect.height<=bounds.bottom-12?below:above>=bounds.top+12?above:Math.max(bounds.top+12,bounds.bottom-rect.height-12);
  tip.style.top=top+'px';
 }
 const add=(target,text)=>{if(!target||!text.trim())return;target.dataset.help=[target.dataset.help,text.trim()].filter(Boolean).join('\n\n');target.setAttribute('aria-describedby',tip.id);if(!target.matches('input,select,button,textarea,label'))target.tabIndex=0;target.addEventListener('pointerenter',()=>show(target));target.addEventListener('pointerleave',hide);target.addEventListener('focusin',()=>show(target));target.addEventListener('focusout',hide);};
 const notes=[...root.querySelectorAll('.settings-section p')].filter(p=>!p.id&&!p.hasAttribute('role')&&!p.classList.contains('settings-group-summary')&&!p.closest('form')&&!p.querySelector('button,input,select,textarea'));
 for(const [id,text] of [['setting-long-context','Uses flash attention and an 8-bit KV cache for lower memory use.'],['setting-cpu-paging','Allows loading above the safe RAM budget using SSD-backed paging. This can be slow or fail if Windows cannot provide enough memory.']]){add(root.querySelector('label[for="'+id+'"]'),text);add(root.querySelector('#'+id),text);}
 for(const p of notes){const section=p.closest('.settings-section'),text=p.textContent;let target;
 if(section.dataset.settingsPane==='model'||section.dataset.dashPane==='model-settings'){
  if(text.startsWith('Quality mode'))target=root.querySelector('label[for="setting-quality"]');
  else if(text.startsWith('Use Smart'))target=root.querySelector('label[for="setting-cpu-advisor"]');
  else if(text.startsWith('Qwen4'))target=root.querySelector('label[for="setting-cpu-paging"]');
  else if(text.startsWith('Changing the model'))target=root.querySelector('label[for="setting-long-context"]');
 }
 if(!target){let previous=p.previousElementSibling;while(previous&&!target){target=previous.matches('label,button,select,input,h3,h4,summary')?previous:previous.querySelector('label,button,select,input,h4,summary');previous=previous.previousElementSibling;}target||=section.querySelector('h3');}
 if(target){add(target,text);const id=target.matches('label')&&(target.htmlFor||target.querySelector('input')?.id),control=id?root.querySelector('#'+CSS.escape(id)):null;if(control)add(control,text);p.hidden=true;p.dataset.settingNote='true';}
 }
 for(const control of root.querySelectorAll('input[title],select[title],button[title]')){add(control,control.title);control.removeAttribute('title');}
 root.addEventListener('close',hide);root.addEventListener('scroll',hide,true);if(area!==root)area.addEventListener('scroll',hide,true);root.addEventListener('keydown',e=>{if(e.key==='Escape'&&active){e.preventDefault();e.stopPropagation();hide();}},true);
}

export const dockRegions = ['center', 'left', 'right', 'top', 'bottom'];
export const dockTitles = {chat:'Chat',terminal:'Terminal',details:'Details','computer-use':'Computer use',browser:'Browser',code:'Code',dashboard:'Dashboard',office:'Agent Office',wallet:'Agent Wallet',margin:'Margin',pdf:'Margin PDF',photoshoot:'Photoshoot',video:'Videoshoot',word:'Margin Word',ebooks:'E-Books','sdk-app':'Apps'};
const appKeys = Object.keys(dockTitles).filter(key => !['chat','terminal','details'].includes(key));
export function normalizeDockLayout(value) {
  const placements = {};
  for (const key of Object.keys(dockTitles)) if (dockRegions.includes(value?.placements?.[key])) placements[key] = value.placements[key];
  const sizes = {};
  for (const key of ['left','right','top','bottom']) {
    const size = value?.sizes?.[key];
    if (Number.isFinite(size) && size >= 15 && size <= 85) sizes[key] = size;
  }
  return {enabled:value?.enabled === true,placements,sizes};
}

// Move connected elements atomically: appendChild would reload live iframe apps.
const move = (parent, child, before = null) => parent.moveBefore(child, before);
const clamp = (value,min,max) => Math.max(min,Math.min(max,value));
// Grid tracks and divider ownership share one model, including layouts with no center.
export function dockGeometry(occupied,sizes={}) {
  const has = key => occupied.includes(key), middle=['left','center','right'].some(has);
  const values=Object.fromEntries(['left','right','top','bottom'].map(key=>[key,has(key)?clamp(sizes[key]??(['top','bottom'].includes(key)?35:30),15,85):0]));
  for(const [a,b,between] of [['left','right',has('center')],['top','bottom',middle]]) {
    if(between&&values[a]+values[b]>85){values[a]=clamp(values[a]/(values[a]+values[b])*85,15,70);values[b]=85-values[a];}
  }
  const columns=has('center')?`${values.left}% minmax(0,1fr) ${values.right}%`:has('left')?(has('right')?`${values.left}% 0px minmax(0,1fr)`:'minmax(0,1fr) 0px 0px'):'0px 0px minmax(0,1fr)';
  const rows=middle?`${values.top}% minmax(0,1fr) ${values.bottom}%`:has('top')?(has('bottom')?`minmax(0,1fr) 0px ${values.bottom}%`:'minmax(0,1fr) 0px 0px'):'0px 0px minmax(0,1fr)';
  const dividers=[];
  if(has('left')&&(has('center')||has('right')))dividers.push({region:'left',axis:'x',sign:1,max:has('center')?85-values.right:85});
  if(has('right')&&has('center'))dividers.push({region:'right',axis:'x',sign:-1,max:85-values.left});
  if(has('top')&&middle)dividers.push({region:'top',axis:'y',sign:1,max:85-values.bottom});
  if(has('bottom')&&(middle||has('top')))dividers.push({region:'bottom',axis:'y',sign:-1,max:middle?85-values.top:85});
  return {columns,rows,values,dividers};
}
function placementIcon(region='right') {
  const rect={left:'3 3 6 18',right:'15 3 6 18',top:'3 3 18 6',bottom:'3 15 18 6',center:'9 7 6 10'}[region].split(' ');
  return `<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="18" height="18" rx="2"/><rect x="${rect[0]}" y="${rect[1]}" width="${rect[2]}" height="${rect[3]}" fill="currentColor" stroke="none" opacity=".65"/></svg>`;
}
export function initializeAdvancedLayout({select, current, onChange, control = async()=>false, storage = localStorage}) {
  const get = id => document.getElementById(id), main = document.querySelector('main');
  const chat = main.querySelector('.chat'), work = get('work-panel'), terminal = get('terminal-panel');
  const workHeader = work.querySelector(':scope > header'), inspector = get('inspector-tabs');
  const originals = new Map(), records = new Map(), groups = new Map();
  const setting = get('advanced-customization'), reset = get('advanced-layout-reset');
  let state;
  try { state = normalizeDockLayout(JSON.parse(storage.getItem('nebula.advancedLayout'))); } catch { state = normalizeDockLayout(); }
  let enabled = false, dragging = false, focused = 'details', rendering = false, resizeSession=null, geometry, draggedKey=null;
  const root = document.createElement('div'); root.id = 'advanced-workspace'; root.hidden = true; main.append(root);
  const live = document.createElement('p'); live.className = 'sr-only'; live.setAttribute('role','status'); root.append(live);
  const save = () => { try { storage.setItem('nebula.advancedLayout', JSON.stringify({...state,enabled})); } catch { live.textContent = 'Layout could not be saved.'; } };
  const rememberOrigin = el => { const marker = document.createComment('dock origin'); el.before(marker); originals.set(el,marker); };
  [chat, terminal, work, ...appKeys.map(get)].forEach(rememberOrigin);
  const visible = key => enabled && records.has(key) && groups.get(records.get(key).region).active === key;
  const change = () => { onChange(); };
  const defaultSize = region => ['top','bottom'].includes(region)?35:30;
  function clearDropHints(){for(const el of root.querySelectorAll('.dock-over,.dock-insert-before,.dock-insert-end'))el.classList.remove('dock-over','dock-insert-before','dock-insert-end');}
  function setDragging(value) { dragging = value;root.classList.toggle('dock-dragging',value);if(!value){draggedKey=null;clearDropHints();}change(); }
  function startDrag(event,key){draggedKey=key;event.dataTransfer.setData('application/x-nebula-panel',key);event.dataTransfer.effectAllowed='move';setDragging(true);}
  function setResizing(value) { dragging=value;root.classList.toggle('dock-resizing',value);change(); }
  work.addEventListener('click',()=>{if(enabled&&records.has('details')&&focused!=='details')activate('details');},true);
  function makeMoveMenu(key, header) {
    const controller = new AbortController(), options = {signal:controller.signal};
    const controls=document.createElement('div');controls.className='dock-actions';
    const button=document.createElement('button');button.type='button';button.className='dock-placement-button';button.title='Move '+dockTitles[key]+' to panel';button.setAttribute('aria-label',button.title);button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');button.innerHTML=placementIcon();
    const menu = document.createElement('div');menu.className='dock-placement';menu.setAttribute('popover','auto');menu.setAttribute('role','menu');menu.setAttribute('aria-label',dockTitles[key]+' panel position');
    for (const region of dockRegions) {const item=document.createElement('button');item.type='button';item.setAttribute('role','menuitemradio');item.dataset.region=region;item.innerHTML=placementIcon(region);item.append(document.createTextNode('Move to '+region));item.onclick=()=>{menu.hidePopover();relocate(key,region);groups.get(region).actions.querySelector('.dock-placement-button')?.focus();};menu.append(item);}
    button.onclick=()=>{if(menu.matches(':popover-open')){menu.hidePopover();return;}menu.showPopover();const rect=button.getBoundingClientRect();menu.style.left=Math.max(8,Math.min(innerWidth-188,rect.right-180))+'px';menu.style.top=Math.min(innerHeight-menu.offsetHeight-8,rect.bottom+5)+'px';menu.querySelector('[aria-checked=true]')?.focus();};
    menu.addEventListener('toggle',()=>{button.setAttribute('aria-expanded',String(menu.matches(':popover-open')));change();});
    menu.addEventListener('keydown',event=>{const items=[...menu.children],index=items.indexOf(document.activeElement);if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();}});
    controls.append(button,menu);
    if(header){header.draggable = true;
    header.addEventListener('dragstart', event => {
      if (event.target.closest('button,input,select,textarea,a')) { event.preventDefault(); return; }
      startDrag(event,key);
    }, options);
    header.addEventListener('dragend',()=>setDragging(false), options);}
    return {menu, controller, controls, placementButton:button};
  }
  for (const region of dockRegions) {
    const el = document.createElement('section'); el.className = 'dock-group'; el.dataset.region = region; el.setAttribute('aria-label',region+' panel');
    const bar=document.createElement('div');bar.className='dock-tabbar';
    const tabs = document.createElement('div'); tabs.className = 'dock-tabs'; tabs.setAttribute('role','tablist'); tabs.setAttribute('aria-label',region+' panel tabs');
    const actions=document.createElement('div');actions.className='dock-tab-actions';bar.append(tabs,actions);
    const body = document.createElement('div'); body.className = 'dock-body';
    const target = document.createElement('div');target.className='dock-edge-target';target.dataset.region=region;target.textContent='New '+region+' panel';target.hidden=true;target.setAttribute('aria-label','Create '+region+' panel');
    el.append(bar,body);root.append(el,target);const group={el,tabs,actions,body,target,active:null,before:null};groups.set(region,group);
    el.addEventListener('dragover',event=>{
      if(!event.dataTransfer.types.includes('application/x-nebula-panel'))return;
      event.preventDefault();event.dataTransfer.dropEffect='move';clearDropHints();el.classList.add('dock-over');group.before=null;
      const tab=event.target.closest('[data-dock-tab]');
      if(tab&&tabs.contains(tab)){
        const candidates=[...tabs.children].filter(button=>button.dataset.dockTab!==draggedKey),index=candidates.indexOf(tab),box=tab.getBoundingClientRect();
        if(index>=0)group.before=(event.clientX<box.x+box.width/2?tab:candidates[index+1])?.dataset.dockTab||null;
        else group.before=draggedKey;
      }
      const before=[...tabs.children].find(button=>button.dataset.dockTab===group.before);
      if(before)before.classList.add('dock-insert-before');else tabs.classList.add('dock-insert-end');
    });
    el.addEventListener('dragleave',event=>{if(!el.contains(event.relatedTarget)){el.classList.remove('dock-over');for(const hint of tabs.querySelectorAll('.dock-insert-before'))hint.classList.remove('dock-insert-before');tabs.classList.remove('dock-insert-end');}});
    el.addEventListener('drop',event=>{const key=event.dataTransfer.getData('application/x-nebula-panel');if(!records.has(key))return;event.preventDefault();event.stopPropagation();relocate(key,region,group.before);setDragging(false);});
    target.addEventListener('dragover',event=>{if(!event.dataTransfer.types.includes('application/x-nebula-panel'))return;event.preventDefault();event.dataTransfer.dropEffect='move';clearDropHints();target.classList.add('dock-over');});
    target.addEventListener('dragleave',()=>target.classList.remove('dock-over'));
    target.addEventListener('drop',event=>{const key=event.dataTransfer.getData('application/x-nebula-panel');if(!records.has(key))return;event.preventDefault();event.stopPropagation();relocate(key,region,null);setDragging(false);});
  }
  const grips=new Map();
  function resizeTo(region,size){const divider=geometry.dividers.find(item=>item.region===region);if(!divider)return;const opposite={left:'right',right:'left',top:'bottom',bottom:'top'}[region];if(geometry.values[opposite])state.sizes[opposite]=geometry.values[opposite];state.sizes[region]=clamp(size,15,divider.max);render();save();}
  for(const region of ['left','right','top','bottom']){
    const grip=document.createElement('div');grip.className='dock-grip';grip.dataset.resize=region;grip.hidden=true;grip.tabIndex=0;grip.setAttribute('role','separator');grip.setAttribute('aria-label','Resize '+region+' panel');grip.setAttribute('aria-orientation',['left','right'].includes(region)?'vertical':'horizontal');root.append(grip);grips.set(region,grip);
    grip.addEventListener('keydown',event=>{const divider=geometry.dividers.find(item=>item.region===region);if(!divider||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home'].includes(event.key))return;event.preventDefault();const rect=groups.get(region).el.getBoundingClientRect(),outer=root.getBoundingClientRect(),actual=(divider.axis==='x'?rect.width/outer.width:rect.height/outer.height)*100;resizeTo(region,event.key==='Home'?defaultSize(region):actual+(['ArrowRight','ArrowDown'].includes(event.key)?1:-1)*divider.sign);});
    grip.addEventListener('pointerdown',event=>{if(event.button!==0)return;const divider=geometry.dividers.find(item=>item.region===region);if(!divider)return;event.preventDefault();const rect=groups.get(region).el.getBoundingClientRect(),outer=root.getBoundingClientRect();resizeSession={region,pointer:event.pointerId,start:divider.axis==='x'?event.clientX:event.clientY,initial:(divider.axis==='x'?rect.width/outer.width:rect.height/outer.height)*100,total:divider.axis==='x'?outer.width:outer.height,...divider};grip.setPointerCapture(event.pointerId);setResizing(true);});
    grip.addEventListener('pointermove',event=>{if(resizeSession?.region!==region||event.pointerId!==resizeSession.pointer)return;const drag=resizeSession;resizeTo(region,drag.initial+((drag.axis==='x'?event.clientX:event.clientY)-drag.start)/drag.total*100*drag.sign);});
    const end=()=>{if(resizeSession?.region!==region)return;resizeSession=null;setResizing(false);save();};
    for(const event of ['pointerup','pointercancel','lostpointercapture'])grip.addEventListener(event,end);
  }
  function positionGrips(){
    if(!enabled||!geometry)return;const outer=root.getBoundingClientRect();
    for(const [region,grip] of grips){const divider=geometry.dividers.find(item=>item.region===region);grip.hidden=!divider;if(!divider)continue;const rect=groups.get(region).el.getBoundingClientRect(),vertical=divider.axis==='x';Object.assign(grip.style,{left:(vertical?(divider.sign===1?rect.right:rect.left)-outer.left-4:0)+'px',top:(vertical?rect.top-outer.top:(divider.sign===1?rect.bottom:rect.top)-outer.top-4)+'px',width:(vertical?8:outer.width)+'px',height:(vertical?rect.height:8)+'px'});grip.setAttribute('aria-valuemin','15');grip.setAttribute('aria-valuemax',String(divider.max));grip.setAttribute('aria-valuenow',String(Math.round((vertical?rect.width/outer.width:rect.height/outer.height)*100)));}
  }
  new ResizeObserver(positionGrips).observe(root);
  function activate(key, notify = true) {
    const entry=records.get(key); if(!entry)return;
    groups.get(entry.region).active=key;
    if(!['chat','terminal'].includes(key)){focused=key;if(notify)select(key==='details'?entry.detail||'context':key);}
    render();
  }
  function add(key) {
    if(records.has(key))return records.get(key);
    const el=key==='chat'?chat:key==='terminal'?terminal:key==='details'?work:get(key);
    const region=state.placements[key] || (key==='chat'?'center':key==='terminal'?'bottom':'right');
    let shell=el, header=null;
    if(appKeys.includes(key)) {
      shell=document.createElement('section');shell.className='dock-app'; shell.dataset.dockApp=key;
      groups.get(region).body.append(shell);move(shell,el);
    } else {header=key==='chat'?chat.querySelector('header'):key==='terminal'?terminal.querySelector('header'):workHeader;move(groups.get(region).body,shell);}
    const {menu,controller,controls,placementButton}=makeMoveMenu(key,header);
    // Reuse the real app actions; the tab bar owns their compact controls.
    if(appKeys.includes(key)||key==='details'){
      for(const [label,id] of [...(key==='office'?[['Refresh','office-reload'],['Stop','office-stop']]:key==='wallet'?[['Refresh','wallet-refresh']]:[]),['Refresh','panel-refresh'],['Minimize','minimize-dock'],['Close','close-dock']]) {
        if(id==='panel-refresh'&&!['browser','code','dashboard','sdk-app'].includes(key))continue;
        if(key==='details'&&label!=='Close')continue;
        const button=document.createElement('button');button.type='button';button.className='dock-action';button.textContent=label==='Close'?'×':label==='Minimize'?'−':label==='Stop'?'■':'↻';button.setAttribute('aria-label',label+' '+dockTitles[key]);button.title=label+' '+dockTitles[key];
        button.onclick=async()=>{
          activate(key);
          if(['margin','photoshoot','video','word','ebooks'].includes(key)&&['Minimize','Close'].includes(label)){
            // Invoke the original app button so its persistence/confirmation runs first.
            try{if(await control(key,label.toLowerCase()))return;}catch(error){live.textContent='Could not '+label.toLowerCase()+' '+dockTitles[key]+': '+error.message;return;}
          }
          if(key==='pdf'&&['Minimize','Close'].includes(label)){get('pdf').querySelector('[aria-label="'+(label==='Close'?'Close PDF workspace':'Minimize PDF')+'"]').click();return;}
          get(id).click();
        };
        if(['Refresh','Stop'].includes(label))controls.insertBefore(button,placementButton);else controls.append(button);
      }
    }
    const entry={el,shell,region,menu,header,controller,controls,placementButton};records.set(key,entry);
    groups.get(region).active=key;return entry;
  }
  function remove(key) {
    const entry=records.get(key);if(!entry)return;
    records.delete(key);entry.shell.hidden=true;
    // Keep connected hidden content until standard mode is restored or this panel reopens.
    if(entry.menu.matches(':popover-open'))entry.menu.hidePopover();entry.controls.remove();entry.controller.abort();if(entry.header)entry.header.draggable=false;
    if(appKeys.includes(key)){move(work,entry.el);entry.shell.remove();}else move(root,entry.shell);
    const group=groups.get(entry.region);if(group.active===key)group.active=[...records].find(([,r])=>r.region===entry.region)?.[0]||null;
    render();
  }
  function relocate(key,region,beforeKey) {
    if(!dockRegions.includes(region))return;
    const entry=records.get(key);if(!entry)return;
    if(entry.region===region&&(beforeKey===undefined||beforeKey===key)){state.placements[key]=region;activate(key,false);save();return;}
    const previous=groups.get(entry.region);entry.region=region;state.placements[key]=region;
    if(beforeKey!==undefined){const remaining=[...records].filter(([id])=>id!==key),at=beforeKey===null?remaining.length:remaining.findIndex(([id])=>id===beforeKey);remaining.splice(at<0?remaining.length:at,0,[key,entry]);records.clear();for(const [id,value] of remaining)records.set(id,value);}
    move(groups.get(region).body,entry.shell);groups.get(region).active=key;
    if(previous!==groups.get(region)&&previous.active===key)previous.active=[...records].find(([id,r])=>id!==key&&r.region===previous.el.dataset.region)?.[0]||null;
    save();if(beforeKey!==undefined)activate(key);else render();live.textContent=dockTitles[key]+' moved to '+region+' panel.';
  }
  function render() {
    if(!enabled||rendering)return;rendering=true;
    if(!records.has('details'))work.hidden=true;
    else {get('work-title').textContent='Details';get('panel-refresh').hidden=true;get('wallet-refresh').hidden=true;get('minimize-dock').hidden=true;}
    if(!records.has('terminal'))terminal.hidden=true;
    for(const [region,group] of groups) {
      const entries=[...records].filter(([,entry])=>entry.region===region);
      group.el.classList.toggle('dock-empty',!entries.length);
      group.target.hidden=entries.length>0;
      group.tabs.replaceChildren();
      for(const [key,entry] of entries) {
        const active=group.active===key;entry.shell.hidden=!active;entry.el.hidden=!active;
        const button=document.createElement('button');button.type='button';button.className='dock-tab';button.textContent=dockTitles[key];button.setAttribute('role','tab');button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;button.dataset.dockTab=key;button.draggable=true;
        button.onclick=()=>activate(key);
        button.addEventListener('dragstart',event=>startDrag(event,key));button.addEventListener('dragend',()=>setDragging(false));
        button.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const index=entries.findIndex(([id])=>id===key),next=event.key==='Home'?0:event.key==='End'?entries.length-1:(index+(event.key==='ArrowRight'?1:-1)+entries.length)%entries.length;activate(entries[next][0]);group.tabs.querySelector('[aria-selected=true]')?.focus();};
        group.tabs.append(button);
        entry.controls.hidden=!active;
        if(entry.controls.parentElement!==group.actions)group.actions.append(entry.controls);
        entry.placementButton.innerHTML=placementIcon(entry.region);
        for(const item of entry.menu.children)item.setAttribute('aria-checked',String(item.dataset.region===region));
      }
    }
    const occupied=[...new Set([...records.values()].map(entry=>entry.region))];
    geometry=dockGeometry(occupied,state.sizes);root.style.gridTemplateColumns=geometry.columns;root.style.gridTemplateRows=geometry.rows;
    for(const [region,size] of Object.entries(geometry.values))root.style.setProperty('--dock-'+region,size+'%');
    positionGrips();
    // Native app surfaces also have to follow the selected tab in each independent region.
    rendering=false;change();
  }
  function sync(name,open) {
    if(!enabled)return;
    const key=appKeys.includes(name)?name:'details';
    if(open){const entry=add(key);if(key==='details'){entry.detail=name;for(const panel of work.querySelectorAll(':scope > .panel'))panel.hidden=panel.id!==name;inspector.hidden=false;}focused=key;activate(key,false);}
    else remove(focused);
    render();
  }
  function setEnabled(value) {
    if(value===enabled)return;
    enabled=value;setting.checked=value;reset.hidden=!value;root.hidden=!value;main.classList.toggle('advanced-layout',value);main.classList.remove('panel-expanded','margin-focused');
    if(value){const previous=current(),terminalOpen=!terminal.hidden;move(root,work);move(root,terminal);add('chat');if(terminalOpen)add('terminal');sync(previous.tab,previous.dockOpen);render();}
    else {
      terminal.hidden=!records.has('terminal');
      for(const [el,marker] of originals)move(marker.parentNode,el,marker.nextSibling);
      for(const [key,entry] of records){if(entry.menu.matches(':popover-open'))entry.menu.hidePopover();entry.controls.remove();entry.controller.abort();if(entry.header)entry.header.draggable=false;if(appKeys.includes(key))entry.shell.remove();}
      records.clear();for(const group of groups.values()){group.active=null;group.tabs.replaceChildren();}
      chat.hidden=false;save();select(focused==='details'?'context':focused);change();
    }
    save();
  }
  setting.addEventListener('change',()=>setEnabled(setting.checked));
  reset.addEventListener('click',()=>{state.placements={};state.sizes={};for(const [key] of records)relocate(key,key==='chat'?'center':key==='terminal'?'bottom':'right');save();render();});
  const initial=state.enabled;setEnabled(initial);
  return {enabled:()=>enabled,visible,dragging:()=>dragging||Boolean(root.querySelector('.dock-placement:popover-open')),sync,dismiss(key){if(enabled)remove(key);},terminal(open){if(!enabled)return;if(open){add('terminal');activate('terminal',false);}else remove('terminal');render();}};
}

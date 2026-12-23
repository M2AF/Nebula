import {normalizePanelPreferences,panelPreferenceKey,panelWidth,terminalHeight} from './panel-preferences.mjs';
export function initializePanelResize({api,preferences,active,onResize}){
 const main=document.querySelector('main'),work=main.querySelector('.work'),chat=main.querySelector('.chat'),terminal=document.getElementById('terminal-panel');
 const dock=document.getElementById('work-resize'),terminalGrip=document.getElementById('terminal-resize'),announce=document.getElementById('panel-layout-status');
 const prefs=normalizePanelPreferences(preferences);let drag=null,pendingFrame=false,saves=Promise.resolve(),keyTimer;const keyboardChanges=new Map();
 const notify=()=>{if(pendingFrame)return;pendingFrame=true;requestAnimationFrame(()=>{pendingFrame=false;onResize();});};
 const persist=change=>{saves=saves.catch(()=>{}).then(()=>api.savePanelPreference(change)).catch(error=>{announce.hidden=false;announce.textContent='Panel size could not be saved: '+error.message;});return saves;};
 const remember=(kind,key,size,immediate=true)=>{if(kind==='panel')key=panelPreferenceKey(key);const field=kind==='panel'?'widths':'terminals';if(size===null)delete prefs[field][key];else prefs[field][key]=size;const change={kind,key,size};if(immediate)return persist(change);keyboardChanges.set(kind+key,change);clearTimeout(keyTimer);keyTimer=setTimeout(flush,150);};
 function flush(){clearTimeout(keyTimer);for(const change of keyboardChanges.values())void persist(change);keyboardChanges.clear();}
 const expanded=()=>main.classList.contains('panel-expanded');
 // Width inside main's padding (folded Chats leaves a thin strip for its tab).
 const inner=()=>{const style=getComputedStyle(main);return main.clientWidth-(parseFloat(style.paddingLeft)||0)-(parseFloat(style.paddingRight)||0);};
 const dockSize=()=>{const style=getComputedStyle(work);return Math.round(work.getBoundingClientRect().width+(parseFloat(style.marginLeft)||0)+(parseFloat(style.marginRight)||0));};
 function dockLimits(preferred){const sidebar=main.querySelector('.sidebar'),width=getComputedStyle(sidebar).display==='none'?0:sidebar.getBoundingClientRect().width;return {...panelWidth(preferred,{total:inner(),sidebar:width,min:['office','wallet','margin','photoshoot','video','word','ebooks'].includes(active())?300:240}),sidebar:width};}
 function aria(grip,limits){for(const name of ['min','max','now'])grip.setAttribute('aria-value'+name,String(name==='now'?limits.size:limits[name]));grip.setAttribute('aria-valuetext',limits.size+' pixels');}
 function applyDock(preferred){const limits=dockLimits(preferred);main.style.gridTemplateColumns=(limits.sidebar?Math.round(limits.sidebar)+'px ':'')+'minmax(320px,1fr) '+limits.size+'px';aria(dock,limits);notify();return limits.size;}
 function terminalLimits(preferred){let reserved=0;for(const item of chat.children)if(item!==terminal&&!item.classList.contains('messages')&&!item.hidden&&getComputedStyle(item).display!=='none'){const style=getComputedStyle(item);reserved+=item.getBoundingClientRect().height+(parseFloat(style.marginTop)||0)+(parseFloat(style.marginBottom)||0);}return terminalHeight(preferred,{height:chat.clientHeight,reserved});}
 function applyTerminal(preferred){const limits=terminalLimits(preferred);terminal.style.flex='0 0 '+limits.size+'px';terminal.style.height=limits.size+'px';aria(terminalGrip,limits);notify();return limits.size;}
 function refresh(){
  if(main.classList.contains('advanced-layout'))return;
  const closed=main.classList.contains('dock-closed')||work.hidden||expanded();dock.hidden=closed;
  if(drag?.kind!=='panel'){
   main.style.removeProperty('grid-template-columns');
   if(!closed){const available=inner()-(getComputedStyle(main.querySelector('.sidebar')).display==='none'?0:main.querySelector('.sidebar').getBoundingClientRect().width),wide=['computer-use','margin','office','browser','dashboard','wallet','pdf','photoshoot','video','word','ebooks','sdk-app'].includes(active());applyDock(prefs.widths[panelPreferenceKey(active())]??(wide?available*.6:dockSize()));}
  }
  if(!terminal.hidden&&drag?.kind!=='terminal')applyTerminal(prefs.terminals.shared??chat.clientHeight*.28);
  notify();
 }
 function finish(){if(!drag)return;const {kind,key,size}=drag;drag=null;main.classList.remove('panel-resizing');void remember(kind,key,size);refresh();onResize();}
 function bind(grip,kind){let moved=false;
  grip.addEventListener('pointerdown',event=>{if(event.button!==0)return;moved=false;event.preventDefault();flush();const key=kind==='panel'?active():'shared';const size=Math.round(kind==='panel'?dockSize():terminal.getBoundingClientRect().height);drag={kind,key,size,start:size,point:kind==='panel'?event.clientX:event.clientY};grip.focus({preventScroll:true});grip.setPointerCapture(event.pointerId);main.classList.add('panel-resizing');onResize();});
  grip.addEventListener('pointermove',event=>{if(!drag||drag.kind!==kind||!grip.hasPointerCapture(event.pointerId))return;const requested=drag.start+drag.point-(kind==='panel'?event.clientX:event.clientY);if(Math.abs(requested-drag.start)>3)moved=true;drag.size=kind==='panel'?applyDock(requested):applyTerminal(requested);});
  for(const event of ['pointerup','pointercancel','lostpointercapture'])grip.addEventListener(event,finish);
  grip.addEventListener('keyup',flush);
  grip.addEventListener('dblclick',()=>{if(moved)return;flush();void remember(kind,kind==='panel'?active():'shared',null);refresh();});
  grip.addEventListener('keydown',event=>{const forward=kind==='panel'?'ArrowLeft':'ArrowUp',back=kind==='panel'?'ArrowRight':'ArrowDown';if(![forward,back,'Home','End','Delete'].includes(event.key))return;event.preventDefault();const key=kind==='panel'?active():'shared';if(event.key==='Delete'){void remember(kind,key,null);refresh();return;}const current=kind==='panel'?dockSize():terminal.getBoundingClientRect().height,limits=kind==='panel'?dockLimits(current):terminalLimits(current),size=event.key==='Home'?limits.min:event.key==='End'?limits.max:current+(event.key===forward?1:-1)*(event.shiftKey?64:16);const actual=kind==='panel'?applyDock(size):applyTerminal(size);void remember(kind,key,actual,false);});
 }
 bind(dock,'panel');bind(terminalGrip,'terminal');window.addEventListener('blur',()=>{finish();flush();});window.addEventListener('pagehide',flush);window.addEventListener('resize',refresh);
 new MutationObserver(()=>{if(!drag)refresh();}).observe(main,{attributes:true,attributeFilter:['class','data-work-view']});new MutationObserver(refresh).observe(document.documentElement,{attributes:true,attributeFilter:['data-workspace-style']});new ResizeObserver(()=>{if(!drag)refresh();}).observe(document.getElementById('composer'));
 refresh();return {refresh,get dragging(){return !!drag;},saved:()=>structuredClone(prefs)};
}

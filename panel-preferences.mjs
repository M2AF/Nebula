export const detailsPanelKeys=['context','preview','activity','commands','git','skills','memory'];
export const panelKeys=['details',...detailsPanelKeys,'computer-use','browser','code','dashboard','office','wallet','margin','pdf','photoshoot','video','word','ebooks','sdk-app'];
export const panelPreferenceKey=key=>detailsPanelKeys.includes(key)?'details':key;
export const terminalKeys=['shared','powershell','cmd','wsl'];
export function normalizePanelPreferences(value){
 const next={version:1,widths:{},terminals:{}};
 for(const [field,keys,min,max]of [['widths',panelKeys,220,4800],['terminals',terminalKeys,120,2000]])for(const key of keys){const size=value?.[field]?.[key],target=field==='widths'?panelPreferenceKey(key):'shared';if(Number.isInteger(size)&&size>=min&&size<=max&&!Object.hasOwn(next[field],target))next[field][target]=size;}
 return next;
}
export function updatePanelPreference(current,change){
 if(!change||typeof change!=='object'||Object.keys(change).some(k=>!['kind','key','size'].includes(k)))throw Error('Invalid panel layout preference.');
 const field=change.kind==='panel'?'widths':change.kind==='terminal'?'terminals':null,keys=field==='widths'?panelKeys:terminalKeys;
 if(!field||!keys.includes(change.key)||change.size!==null&&(!Number.isInteger(change.size)||change.size<(field==='widths'?220:120)||change.size>(field==='widths'?4800:2000)))throw Error('Invalid panel size.');
 const key=field==='widths'?panelPreferenceKey(change.key):'shared';
 const next=normalizePanelPreferences(current);if(change.size===null)delete next[field][key];else next[field][key]=change.size;return next;
}
export function panelWidth(preferred,{total,sidebar=0,min=240,chat=320}){
 const max=Math.max(min,Math.min(4800,Math.floor(total-sidebar-chat)));return {min,max,size:Math.max(min,Math.min(max,Math.round(preferred)))};
}
export function terminalHeight(preferred,{height,reserved=260}){
 const min=147,max=Math.max(min,Math.floor(Math.min(2000,height*.65,height-reserved-70)));return {min,max,size:Math.max(min,Math.min(max,Math.round(preferred)))};
}

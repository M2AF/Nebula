const actionIds={minimize:'minimize-dock',expand:'expand-panel',close:'close-dock'};
export function panelControlTarget(panel,action){
  const targets={margin:['nebula-margin://app/','margin'],photoshoot:['nebula-photoshoot://app/','ps'],video:['nebula-video://app/','mv'],word:['nebula-word://app/','mw'],ebooks:['nebula-ebooks://app/','me']};
  if(!Object.hasOwn(targets,panel)||!['minimize','close'].includes(action))throw Error('Invalid app panel control.');
  const [url,prefix]=targets[panel];return {url,id:prefix+'-'+action};
}
export function panelHostAction(panel,action,showTab,{doc=document}={}){
  const id=actionIds[action];if(!id)return;
  if(action==='expand'&&doc.querySelector('main')?.classList.contains('advanced-layout'))return;
  // A visible app can send this while a different region owns the last focused tab.
  showTab(panel);doc.getElementById(id)?.click();
}
export function panelTheme(css,main=document.querySelector('main')){
  const selectors=['margin','ps','mv','mw','me'].flatMap(prefix=>['expand','minimize','close'].map(action=>'#'+prefix+'-'+action)).join(',');
  return css+(main?.classList.contains('advanced-layout')?'\n'+selectors+'{display:none!important}\n':'');
}
export function observePanelMode(main,expanded,theme){
  let advanced=main.classList.contains('advanced-layout');
  new MutationObserver(()=>{
    expanded();const next=main.classList.contains('advanced-layout');
    if(next!==advanced){advanced=next;void theme().catch(()=>{});}
  }).observe(main,{attributes:true,attributeFilter:['class']});
}

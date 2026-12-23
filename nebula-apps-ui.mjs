export function initializeNebulaApps({api,root,startupNotes=[],openApp}) {
  let status=[],catalog={},busy=false,catalogRequest;
  const note=document.createElement('p');note.className='context-note';note.setAttribute('role','status');
  const cards=document.createElement('div'),bar=document.createElement('div');bar.className='toolbar';
  const install=document.createElement('button'),check=document.createElement('button');
  install.type=check.type='button';install.className=check.className='subtle';install.textContent='Install app file…';check.textContent='Check for downloads';bar.append(check,install);root.append(cards,bar,note);
  async function run(action){if(busy)return;busy=true;note.textContent='Working…';render();try{await action();note.textContent=startupNotes.length?startupNotes.join(' '):status.some(app=>app.pending)?'Changes are ready. Close and reopen Nebula to apply them. Your documents and recovery data are kept.':'Choose an app to download or manage.';}catch(error){note.textContent=String(error.message).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');}finally{busy=false;render();}}
  function render(){cards.replaceChildren();install.disabled=check.disabled=busy;for(const app of status){
    const card=document.createElement('article');card.className='tool office-card';card.dataset.nebulaApp=app.id;
    const head=document.createElement('div');head.className='mcp-head';const title=document.createElement('h3');title.textContent=app.title;
    const chip=document.createElement('span');chip.className='chip';chip.textContent=app.pending?(app.pending==='remove'?'Removal ready — restart':'Install ready — restart'):app.error?'Needs repair':app.installed?`Installed ${app.version}`:'Optional';head.append(title,chip);
    const description=document.createElement('p');description.className='context-note';description.textContent=app.description;
    const actions=document.createElement('div');actions.className='toolbar';
    if(!app.sdk||app.downloadable){const download=document.createElement('button');download.type='button';download.className='subtle';download.textContent=app.installed?'Download update': 'Download & install';download.disabled=busy||!!app.pending;download.onclick=()=>void run(async()=>{status=await api.appsDownload(app.id);});actions.append(download);}
    if(app.sdk&&app.installed){const open=document.createElement('button');open.type='button';open.className='subtle';open.textContent='Open app';open.disabled=busy;open.onclick=()=>void Promise.resolve(openApp?.(app.id)).catch(error=>{note.textContent=error.message;});actions.append(open);}
    if(!app.sdk||app.downloadable){const size=document.createElement('span');size.className='context-note';size.dataset.catalogApp=app.id;size.hidden=true;actions.append(size);}
    if(app.present||app.installed||app.pending==='install'){const remove=document.createElement('button');remove.type='button';remove.className='subtle';remove.textContent='Remove';remove.disabled=busy||app.pending==='remove';remove.onclick=()=>void run(async()=>{status=await api.appsRemove(app.id);});actions.append(remove);}
    card.append(head,description);if(app.error){const error=document.createElement('p');error.className='error';error.textContent=app.error;card.append(error);}card.append(actions);cards.append(card);
  }renderCatalog();}
  function renderCatalog(){
    for(const element of cards.querySelectorAll('[data-catalog-app]')){
      const release=catalog[element.dataset.catalogApp];
      element.hidden=!release;
      element.textContent=release?`${release.version} · ${(release.size/1048576).toFixed(1)} MB`:'';
    }
  }
  function refreshCatalog(){
    catalogRequest??=api.appsCatalog().then(releases=>{
      catalog=releases;
      renderCatalog();
    }).finally(()=>{catalogRequest=undefined;});
    return catalogRequest;
  }
  install.onclick=()=>void run(async()=>{status=await api.appsInstall();});
  check.onclick=()=>void run(async()=>{await refreshCatalog();status=await api.appsStatus();});
  return {refresh:async()=>{
    void refreshCatalog().catch(()=>{});
    await run(async()=>{status=await api.appsStatus();});
  }};
}

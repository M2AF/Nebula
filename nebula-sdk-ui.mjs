export function initializeSdkApps({api,apps,show}){
  const get=id=>document.getElementById(id),select=get('sdk-app-select'),container=get('sdk-app-frames'),status=get('sdk-app-status'),frames=new Map();let active=null;
  // Each installed app is a tile in the top-bar Apps drawer: its own logo when the host supplies one (official apps), else its initial.
  const grid=get('app-grid'),tiles=new Map();
  for(const app of apps){const button=document.createElement('button'),icon=document.createElement('span'),label=document.createElement('span');
    button.type='button';button.className='app-tile sdk-app-icon';button.title=app.name;button.dataset.appId=app.id;button.dataset.category='tools';button.dataset.keywords=[app.id,app.description||''].join(' ');button.setAttribute('aria-pressed','false');
    icon.className='app-tile-icon';
    if(typeof app.icon==='string'&&app.icon.startsWith('data:image/png;base64,')){const image=document.createElement('img');image.src=app.icon;image.alt='';image.width=image.height=34;icon.append(image);button.classList.add('has-logo');}
    else{const letter=document.createElement('span');letter.className='app-tile-letter';letter.textContent=(String(app.name||app.id).trim()[0]||'?').toUpperCase();icon.append(letter);}
    label.className='app-tile-label';label.textContent=app.name;button.append(icon,label);
    button.onclick=()=>void open(app.id).catch(error=>{status.textContent=error.message;});
    grid?.append(button);tiles.set(app.id,button);}
  for(const app of apps){const option=document.createElement('option');option.value=app.id;option.textContent=app.name;select.append(option);}
  const send=(entry,data)=>entry.frame.contentWindow?.postMessage({nebulaSdk:1,token:entry.token,...data},entry.origin);
  async function open(id){
    const app=apps.find(app=>app.id===id);if(!app)throw Error('Restart Nebula after installing this app.');active=id;select.value=id;show();
    for(const [other,entry] of frames)entry.frame.hidden=other!==id;
    let entry=frames.get(id);if(!entry){const frame=document.createElement('iframe'),token=crypto.randomUUID(),origin='nebula-app://'+id;frame.title=app.name;frame.setAttribute('sandbox','allow-scripts allow-same-origin');frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'");
      entry={frame,token,origin,requests:new Set()};frames.set(id,entry);
      entry.ready=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('The app did not finish loading. Choose Reload to retry.')),15000);frame.addEventListener('load',()=>{clearTimeout(timer);resolve();},{once:true});});
      frame.src=origin+'/'+app.entry.split('/').map(encodeURIComponent).join('/')+'#nebulaSession='+token;container.append(frame);
    }
    entry.frame.hidden=false;status.textContent='';await entry.ready;return entry;
  }
  window.addEventListener('message',event=>{const data=event.data;if(data?.nebulaSdk!==1)return;const pair=[...frames].find(([,entry])=>event.source===entry.frame.contentWindow&&event.origin===entry.origin&&data.token===entry.token);if(!pair)return;const [appId,entry]=pair;
    if(data.type==='cancel'){void api.sdkCancel(appId,data.id).catch(()=>{});return;}
    if(data.type==='tool-reply'){void api.sdkToolReply({appId,id:data.id,value:data.value,error:data.error}).catch(error=>{status.textContent=error.message;});return;}
    if(data.type!=='request'||typeof data.id!=='string'||!/^[a-f0-9-]{36}$/i.test(data.id)||entry.requests.has(data.id))return;
    if(entry.requests.size>=32){send(entry,{type:'reply',id:data.id,error:'Too many concurrent SDK requests.'});return;}
    entry.requests.add(data.id);
    void api.sdkCall({appId,id:data.id,method:data.method,payload:data.payload}).then(value=>{if(frames.get(appId)===entry)send(entry,{type:'reply',id:data.id,value});},error=>{if(frames.get(appId)===entry)send(entry,{type:'reply',id:data.id,error:String(error.message).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')});}).finally(()=>entry.requests.delete(data.id));
  });
  api.onEvent(event=>{
    if(event.type==='sdk-tool-request')void open(event.appId).then(entry=>send(entry,{type:'tool',id:event.id,name:event.name,args:event.args})).catch(error=>api.sdkToolReply({appId:event.appId,id:event.id,error:error.message}));
    if(event.type==='sdk-tool-cancel'){const entry=frames.get(event.appId);if(entry)send(entry,{type:'tool-cancel',id:event.id});}
    if(event.type==='sdk-theme')for(const [appId,entry] of frames)void api.sdkCall({appId,method:'context'}).then(context=>send(entry,{type:'theme',value:context.theme})).catch(()=>{});
  });
  select.onchange=()=>void open(select.value).catch(error=>{status.textContent=error.message;});
  get('sdk-stop').onclick=()=>{if(active)void api.sdkCancelApp(active).then(()=>{status.textContent='Stopped pending app AI and agent tool requests.';}).catch(error=>{status.textContent=error.message;});};
  get('sdk-reload').onclick=()=>{if(!active)return;const id=active,entry=frames.get(id);void api.sdkCancelApp(id).then(()=>{entry?.frame.remove();frames.delete(id);return open(id);}).catch(error=>{status.textContent=error.message;});};
  function close(id=active){
    if(!id)return;
    const entry=frames.get(id);
    void api.sdkCancelApp(id).catch(()=>{});
    if(entry){entry.frame.remove();frames.delete(id);}
    if(active===id){active=frames.keys().next().value||null;select.value=active||'';if(!active)status.textContent='';}
  }
  // The host calls this from updateDock so the open app's tile shows as pressed only while its panel is showing,
  // and keeps a subtle running dot while minimized in the background.
  const sync=showing=>{for(const [id,button] of tiles){button.setAttribute('aria-pressed',String(showing&&id===active));button.toggleAttribute('data-running',frames.has(id));}};
  return {open,close,sync,hasOpen:()=>frames.size>0};
}

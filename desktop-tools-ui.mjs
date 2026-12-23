export function initializeDesktopTools({api,open,pcEnabled=true}) {
 const get=id=>document.getElementById(id),root=get('desktop-tools-panel');
 const node=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
 get('desktop-nexus-connect').onclick=()=>void action(async()=>{await api.nexusConnect();get('desktop-nexus-status').textContent='Connected to The Nexus';});
 get('desktop-nexus-choose').onclick=()=>void action(async()=>{const result=await api.nexusChoose();if(!result.cancelled)get('desktop-nexus-status').textContent='Connected to The Nexus';});
 const status=get('desktop-tools-status');
 get('pc-assistant-enabled').checked=pcEnabled;
 const action=async work=>{try{status.textContent='';const result=await work();await refresh();return result;}catch(e){status.textContent=e.message;}};
 const command=(name,args)=>api.desktopCommand(name,args);
 const row=(parent,label,buttons)=>{const item=node('div');item.className='desktop-tool-row';item.append(node('span',label));for(const [label,run]of buttons){const b=node('button',label);b.type='button';b.className='subtle';b.onclick=()=>void action(run);item.append(b);}parent.append(item);};
 function eventForm(event){get('calendar-id').value=event?.id||'';get('calendar-title').value=event?.title||'';get('calendar-notes').value=event?.notes||'';get('calendar-zone').value=event?.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone;get('calendar-start').value=event?new Date(event.start).toISOString():'';get('calendar-end').value=event?new Date(event.end).toISOString():'';get('calendar-reminder').value=event?.reminderMinutes??15;}
 get('pc-assistant-enabled').onchange=()=>void action(async()=>{await api.pcAssistantEnabled(get('pc-assistant-enabled').checked);});
 async function refresh(){const data=await api.desktopStatus();get('pc-assistant-enabled').checked=data.pcEnabled!==false;get('everything-state').textContent=data.everything?.available?'Everything index connected':'Open the normal edition of Everything to use indexed file search.';get('desktop-clock').textContent=data.clock.local;get('desktop-lifecycle').textContent=data.lifecycle;const timers=get('desktop-timers');timers.replaceChildren();for(const t of data.timers)row(timers,t.title+' · '+new Date(t.due).toLocaleString(),[['Cancel',()=>command('timer_cancel',{id:t.id})]]);
  const events=get('desktop-events');events.replaceChildren();for(const e of data.events)row(events,e.title+' · '+new Date(e.start).toLocaleString()+' · '+e.timeZone,[['Edit',()=>eventForm(e)],['Delete',()=>command('calendar_delete',{id:e.id})]]);
 }
 new MutationObserver(()=>{if(!root.hidden)void action(refresh);}).observe(root,{attributes:true,attributeFilter:['hidden']});
 document.querySelector('[data-settings-tab="desktop"]').addEventListener('click',()=>void action(refresh));
 get('timer-form').onsubmit=e=>{e.preventDefault();void action(()=>command('timer_start',{title:get('timer-title').value,seconds:Number(get('timer-seconds').value)}));};
 get('calendar-form').onsubmit=e=>{e.preventDefault();void action(async()=>{const args={title:get('calendar-title').value,start:get('calendar-start').value,time_zone:get('calendar-zone').value,notes:get('calendar-notes').value,reminder_minutes:Number(get('calendar-reminder').value)};if(get('calendar-end').value)args.end=get('calendar-end').value;if(get('calendar-id').value)args.id=get('calendar-id').value;await command('calendar_upsert',args);eventForm();});};
 get('calendar-new').onclick=()=>eventForm();eventForm();
 async function searchApps(){const result=await command('app_search',{query:get('desktop-app-query').value});const list=get('desktop-app-results');list.replaceChildren();for(const a of result.apps)row(list,a.name,[['Open',()=>command('app_open',{id:a.id})]]);}
 get('everything-search').onclick=()=>void action(async()=>{const data=await command('pc_find',{query:get('everything-query').value,kind:get('everything-kind').value});const list=get('everything-results');list.replaceChildren();for(const item of data.results)row(list,item.path,[['Open',()=>command('pc_open',{id:item.id})]]);if(!data.results.length)list.textContent='No indexed matches.';});
 get('desktop-app-search').onclick=()=>void action(searchApps);
 get('desktop-app-add').onclick=()=>void action(async()=>{await command('app_choose');await searchApps();});
 async function audioRead(){const data=await command('audio_get');get('desktop-volume').value=data.volume;get('desktop-muted').checked=data.muted;get('desktop-audio-value').textContent=data.volume+'%';}
 get('desktop-audio-read').onclick=()=>void action(audioRead);
 get('desktop-audio-set').onclick=()=>void action(async()=>{await command('audio_set',{volume:Number(get('desktop-volume').value),muted:get('desktop-muted').checked});await audioRead();});
 get('desktop-volume').oninput=()=>get('desktop-audio-value').textContent=get('desktop-volume').value+'%';
 api.onEvent(e=>{if(e.type==='desktop-reminder'){status.textContent=(e.missed?'Missed reminder: ':'Reminder: ')+e.title;} });
 setInterval(()=>{if(!root.hidden)get('desktop-clock').textContent=new Date().toLocaleString();},1000);
 return {refresh};
}

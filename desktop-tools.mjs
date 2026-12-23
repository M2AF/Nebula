import {clockNow} from './local-planner.mjs';
export function desktopTools({planner,apps,audio}) {
 const approvals=new Map();
 const string={type:'string'},id={type:'string',minLength:1,maxLength:200};
 const tool=(name,description,properties,required,risk,run,describe)=>({hidden:true,risk,definition:{type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}},run:async args=>({data:await run(args)}),describe});
 return [
  tool('clock_now','Read the current date and clock time in an IANA time zone.',{time_zone:string},[],'read',a=>clockNow(a.time_zone)),
  tool('timer_list','List active timers and their due times.',{},[],'read',async()=>({timers:await planner.timers()})),
  tool('timer_start','Start a named countdown timer. Reminders require Nebula running or minimized; persisted on restart.',{title:string,seconds:{type:'integer',minimum:1,maximum:2678400}},['title','seconds'],'write',a=>planner.timer(a)),
  tool('timer_cancel','Cancel an active timer by its ID.',{id},['id'],'write',a=>planner.cancelTimer(a.id)),
  tool('calendar_list','Search Nebula personal calendar events. ISO date/time bounds; current time is available using clock_now.',{from:string,to:string,query:string,limit:{type:'integer',minimum:1,maximum:200}},[],'read',async a=>({events:await planner.list(a)})),
  tool('calendar_upsert','Create or replace a personal calendar event. Use ISO date/time and IANA time_zone; provide id to edit. Clarify ambiguous dates. Reminders require Nebula running.',{id,title:string,start:string,end:string,time_zone:string,notes:string,reminder_minutes:{type:'integer',minimum:0,maximum:10080}},['title','start','time_zone'],'write',a=>planner.upsert(a)),
  tool('calendar_delete','Delete a calendar event by ID.',{id},['id'],'write',a=>planner.remove(a.id)),
  tool('app_search','Search Windows applications by name using Start menu, registered/known portable apps and optional Everything indexed fallback. Returns app IDs for app_open.',{query:string},[],'read',async a=>{if(apps.search)return {apps:await apps.search(a.query)};await apps.discover();return {apps:apps.list(a.query)};}),
  tool('app_open','Open an application found by app_search, using its ID. No arbitrary command lines. For Nexus game launches use nexus_launch_game to free model VRAM first.',{id},['id'],'exec',a=>{const expected=approvals.get(a.id);approvals.delete(a.id);if(!expected||apps.details(a.id).permissionIdentity!==expected)throw Error('Application shortcut changed. Search and approve it again.');return apps.open(a.id);},a=>{const card=apps.details(a.id);approvals.set(a.id,card.permissionIdentity);return card;}),
  tool('audio_get','Read the Windows default output speaker volume and mute state.',{},[],'read',()=>audio.request()),
  tool('audio_set','Set the Windows default output speaker volume (0 to 100) or muted boolean, through native Core Audio.',{volume:{type:'number',minimum:0,maximum:100},muted:{type:'boolean'}},[],'write',a=>{if(!Object.keys(a).length)throw Error('Supply volume or muted.');return audio.request(a);})
 ];
}

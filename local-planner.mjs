import { Temporal } from '@js-temporal/polyfill';
import { readFile,writeFile,rename,mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function timeZone(value = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (typeof value !== 'string' || value.length > 100) throw Error('Choose a valid IANA time zone.');
  try { new Intl.DateTimeFormat('en',{timeZone:value}).format(); return value; } catch { throw Error('Unknown time zone: '+value); }
}
export function clockNow(zone, now = Date.now()) {
  zone=timeZone(zone);const z=Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone);
  return {utc:new Date(now).toISOString(),local:z.toString(),timeZone:zone,weekday:z.dayOfWeek,epochMilliseconds:now};
}
export function eventInstant(value,zone) {
  if(typeof value!=='string'||value.length>100)throw Error('Use an ISO date/time.');
  try {
    if(/(?:Z|[+-]\d{2}:\d{2})(?:\[.*\])?$/.test(value))return Number(Temporal.Instant.from(value).epochMilliseconds);
    return Number(Temporal.PlainDateTime.from(value).toZonedDateTime(timeZone(zone),{disambiguation:'reject'}).epochMilliseconds);
  }catch{throw Error('Invalid, missing or ambiguous local time. Use an ISO date/time with an explicit UTC offset for a daylight-saving transition.');}
}
function title(value){if(typeof value!=='string'||!value.trim()||value.length>200)throw Error('Use a title of 1–200 characters.');return value.trim();}
function integer(value,min,max,name){if(!Number.isInteger(value)||value<min||value>max)throw Error(name+' must be an integer from '+min+' to '+max+'.');return value;}
export class LocalPlanner {
  constructor({file,now=Date.now,notify=()=>{},changed=()=>{}}){Object.assign(this,{file,now,notify,changed});this.state={version:1,events:[],timers:[],notifications:[]};this.queue=Promise.resolve();this.error='';}
  async init(){
    try {const data=JSON.parse(await readFile(this.file,'utf8'));
      if(data.version!==1||!Array.isArray(data.events)||!Array.isArray(data.timers)||data.events.length>1000||data.timers.length>1000)throw Error('Invalid calendar file.');
      for(const entry of [...data.events,...data.timers])if(typeof entry.id!=='string'||typeof entry.title!=='string'||!Number.isFinite(entry.due)||typeof entry.notified!=='boolean')throw Error('Invalid calendar entry.');
      const ids=new Set();for(const e of [...data.events,...data.timers]){if(ids.has(e.id)||e.id.length>200||!e.id||!e.title.trim()||e.title.length>200)throw Error('Invalid calendar identity.');ids.add(e.id);}
      for(const e of data.events){timeZone(e.timeZone);if(!Number.isFinite(e.start)||!Number.isFinite(e.end)||e.end<=e.start||typeof e.notes!=='string'||e.notes.length>4000||!Number.isInteger(e.reminderMinutes))throw Error('Invalid stored event.');}
      data.notifications??=[];if(!Array.isArray(data.notifications)||data.notifications.length>1000||data.notifications.some(n=>typeof n.id!=='string'||typeof n.title!=='string'||typeof n.read!=='boolean'||!Number.isFinite(n.created)))throw Error('Invalid reminder history.');this.state=data;
    }catch(error){if(error.code!=='ENOENT')this.error='Calendar could not be read; the original file was preserved: '+error.message;}
    return this;
  }
  async mutate(work){
    const operation=this.queue.then(async()=>{
      if(this.error)throw Error(this.error);
      const previous=structuredClone(this.state);
      try {const result=work();await mkdir(dirname(this.file),{recursive:true});await writeFile(this.file+'.tmp',JSON.stringify(this.state,null,2));await rename(this.file+'.tmp',this.file);try{this.changed();}catch{}return result;}
      catch(error){this.state=previous;throw error;}
    });this.queue=operation.catch(()=>{});return operation;
  }
  async list({from,to,query='',limit=100}={}){
    await this.queue;if(this.error)throw Error(this.error);
    integer(limit,1,200,'Limit');if(typeof query!=='string'||query.length>200)throw Error('Search query is too long.');
    const start=from?eventInstant(from,'UTC'):-Infinity,end=to?eventInstant(to,'UTC'):Infinity;
    if(end<start)throw Error('End must follow start.');
    return this.state.events.filter(e=>e.end>=start&&e.start<=end&&e.title.toLowerCase().includes(query.toLowerCase())).sort((a,b)=>a.start-b.start).slice(0,limit).map(e=>({...e}));
  }
  async upsert(args){return this.mutate(()=>{
    if(!args||Object.keys(args).some(k=>!['id','title','start','end','time_zone','notes','reminder_minutes'].includes(k)))throw Error('Unknown calendar field.');
    const zone=timeZone(args.time_zone),start=eventInstant(args.start,zone),end=args.end?eventInstant(args.end,zone):start+3600000;
    if(end<=start||end-start>366*86400000)throw Error('Event end must follow start and be within 366 days.');
    if(typeof args.notes!=='undefined'&&(typeof args.notes!=='string'||args.notes.length>4000))throw Error('Notes must be text up to 4,000 characters.');
    const reminder=integer(args.reminder_minutes??15,0,10080,'Reminder minutes');
    const index=args.id?this.state.events.findIndex(e=>e.id===args.id):-1;
    if(args.id&&index<0)throw Error('Calendar event not found.');
    if(index<0&&this.state.events.length>=1000)throw Error('Calendar is full (1,000 events).');
    const event={id:args.id||randomUUID(),title:title(args.title),start,end,timeZone:zone,notes:args.notes||'',reminderMinutes:reminder,due:start-reminder*60000,notified:end<this.now()};
    if(index>=0)this.state.events[index]=event;else this.state.events.push(event);return {...event};
  });}
  async remove(id){return this.mutate(()=>{const index=this.state.events.findIndex(e=>e.id===id);if(index<0)throw Error('Calendar event not found.');this.state.events.splice(index,1);return {removed:true,id};});}
  async timer({title:label,seconds}){return this.mutate(()=>{
    integer(seconds,1,31*86400,'Timer seconds');if(this.state.timers.filter(t=>!t.notified).length>=100)throw Error('Maximum 100 active timers.');
    this.state.timers=this.state.timers.filter(t=>!t.notified||this.now()-t.due<7*86400000).slice(-899);
    const timer={id:randomUUID(),title:title(label),due:this.now()+seconds*1000,notified:false};this.state.timers.push(timer);return {...timer};
  });}
  async timers(){await this.queue;if(this.error)throw Error(this.error);return this.state.timers.filter(t=>!t.notified).sort((a,b)=>a.due-b.due).map(t=>({...t}));}
  async cancelTimer(id){return this.mutate(()=>{const i=this.state.timers.findIndex(t=>t.id===id&&!t.notified);if(i<0)throw Error('Active timer not found.');this.state.timers.splice(i,1);return {cancelled:true,id};});}
  async notifications(){await this.queue;return this.state.notifications.map(n=>({...n})).sort((a,b)=>b.created-a.created);}
  async readNotification(id){return this.mutate(()=>{if(id!==null&&!this.state.notifications.some(n=>n.id===id))throw Error('Reminder not found.');for(const n of this.state.notifications)if(id===null||n.id===id)n.read=true;return {read:true};});}
  async deleteReminder(kind,id){return this.mutate(()=>{
    if(!['notification','timer','event','history'].includes(kind)||kind!=='history'&&(typeof id!=='string'||!id||id.length>200))throw Error('Invalid reminder deletion.');
    if(kind==='history'){const ids=this.state.notifications.map(n=>n.id),sources=new Set(this.state.notifications.map(n=>n.sourceId));this.state.notifications=[];this.state.timers=this.state.timers.filter(n=>!sources.has(n.id));this.state.events=this.state.events.filter(n=>!sources.has(n.id));return {deleted:ids};}
    const list=kind==='notification'?this.state.notifications:kind==='timer'?this.state.timers:this.state.events;
    const entry=list.find(n=>n.id===id);if(!entry)throw Error('Reminder not found.');
    const source=kind==='notification'?entry.sourceId:id;
    // Delete the scheduled source too, so clearing a reminder cannot leave it armed.
    const deleted=this.state.notifications.filter(n=>n.sourceId===source||n.id===id).map(n=>n.id);
    this.state.notifications=this.state.notifications.filter(n=>!deleted.includes(n.id));
    this.state.timers=this.state.timers.filter(n=>n.id!==source);this.state.events=this.state.events.filter(n=>n.id!==source);
    return {deleted};
  });}
  async snoozeNotification(id,seconds=600){return this.mutate(()=>{integer(seconds,60,86400,'Snooze seconds');const n=this.state.notifications.find(n=>n.id===id);if(!n)throw Error('Reminder not found.');if(this.state.timers.filter(t=>!t.notified).length>=100)throw Error('Maximum 100 active timers.');n.read=true;this.state.timers=this.state.timers.filter(t=>!t.notified||this.now()-t.due<7*86400000).slice(-899);const timer={id:randomUUID(),title:n.title,due:this.now()+seconds*1000,notified:false};this.state.timers.push(timer);return {...timer};});}
  async tick(){
    if(this.error||this.ticking)return this.ticking;
    const due=[...this.state.events.map(e=>({...e,kind:'event'})),...this.state.timers.map(e=>({...e,kind:'timer'}))].filter(e=>!e.notified&&e.due<=this.now());
    if(!due.length)return;
    // Persist delivery status before notifying: restart cannot repeatedly fire old reminders.
    this.ticking=this.mutate(()=>{const delivered=[];for(const e of due){const record=(e.kind==='event'?this.state.events:this.state.timers).find(x=>x.id===e.id);if(record&&!record.notified&&record.due<=this.now()){record.notified=true;const notification={id:randomUUID(),sourceId:record.id,title:record.title,kind:e.kind,missed:this.now()-record.due>60000,due:record.due,created:this.now(),read:false};this.state.notifications.push(notification);delivered.push(notification);}}this.state.notifications=this.state.notifications.slice(-1000);return delivered;}).then(async delivered=>{
      for(const e of delivered)try{await this.notify(e);}catch{/* History remains available when native notifications fail. */}
    }).finally(()=>{this.ticking=null;});return this.ticking;
  }
  start(){if(this.interval)return;this.interval=setInterval(()=>this.tick().catch(error=>{this.error=error.message;this.changed();}),1000);this.interval.unref();void this.tick().catch(error=>{this.error=error.message;});}
  stop(){clearInterval(this.interval);this.interval=null;return this.queue;}
  async snapshot(){return {clock:clockNow(),events:await this.list(),timers:await this.timers(),file:this.file,lifecycle:'Reminders work while Nebula is running, including minimized. Stored reminders are checked on restart.'};}
}

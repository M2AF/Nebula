// A relative timer is a bounded command, not a calendar/volume planning problem.
export function timerRequest(text, previous) {
 const current=text.trim().replace(/[.!?]+$/,'');
 const followup=previous?.question==='How long should the timer run?'&&/^(?:for\s+)?\d/i.test(current);
 const s=followup ? previous.request : current;
 const create=/^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:set|start|create)\b[\s\S]*\b(?:timer|countdown)\b/i.test(s);
 const remind=/^(?:please\s+)?remind me\b[\s\S]*\bin\s+/i.test(s);
 if(!create&&!remind)return null;
 // More than one independent request needs explicit separation, never guessed side effects.
 if(/\b(?:and|then)\s+(?:set|start|create|cancel|delete|open|launch|change|turn|mute|schedule)\b/i.test(s))return {actions:[],question:'Please set the timer separately from the other action so I can use the exact duration and label.'};
 const units={s:1,sec:1,secs:1,second:1,seconds:1,m:60,min:60,mins:60,minute:60,minutes:60,h:3600,hr:3600,hrs:3600,hour:3600,hours:3600};
 const labelMatch=s.match(/\b(?:with (?:a )?reminder to|reminding me to|to remind me to|reminder to|called|named|labelled|labeled)\s+(.+)$/i);
 const durationText=(labelMatch?s.slice(0,labelMatch.index):s)+(followup?' '+current:'');
 const duration=[...durationText.matchAll(/\b(\d+(?:\.\d+)?)\s*[- ]?\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|s|m|h)\b/gi)];
 if(!duration.length)return {actions:[],question:'How long should the timer run?'};
 const seconds=duration.reduce((n,m)=>n+Number(m[1])*units[m[2].toLowerCase()],0);
 if(!Number.isSafeInteger(seconds)||seconds<1||seconds>31*86400)return {actions:[],question:'Use a timer duration from 1 second to 31 days, in whole seconds.'};
 // Two durations joined by "or" are choices, not an additive duration.
 if(/\bor\b/i.test(durationText)||/\d\s*(?:to|[-–])\s*\d/.test(durationText))return {actions:[],question:'Which exact duration should I use for the timer?'};
 let label=labelMatch?.[1];
 if(!label&&remind)label=s.match(/^.*?remind me to\s+(.+?)\s+in\s+/i)?.[1];
 if(!label){const before=durationText.slice(duration.at(-1).index+duration.at(-1)[0].length);label=before.match(/^\s+(.+?)\s+(?:timer|countdown)$/i)?.[1];}
 label=(label||'Timer').trim().replace(/^["']|["']$/g,'');
 if(label.length>200)return {actions:[],question:'What short label should I use for this timer (up to 200 characters)?'};
 return {actions:[{tool:'timer_start',arguments:{title:label,seconds}}]};
}

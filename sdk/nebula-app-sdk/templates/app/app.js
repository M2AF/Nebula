import {nebula} from '/nebula-sdk.js';
const get=id=>document.getElementById(id);let notes=[];
function render(){get('notes').replaceChildren(...notes.map(note=>{const item=document.createElement('li');item.textContent=note;return item;}));}
async function load(){const context=await nebula.ready;document.title=get('note').ownerDocument.querySelector('h1').textContent=context.app.name;notes=await nebula.storage.get('notes')||[];render();}
get('save').onclick=async()=>{get('save').disabled=true;try{const value=get('note').value.trim();if(!value)return;await loaded;const next=[...notes,value].slice(-100);await nebula.storage.set('notes',next);notes=next;get('note').value='';render();get('status').textContent='Saved in this app.';}catch(error){get('status').textContent=error.message;}finally{get('save').disabled=false;}};
const loaded=load();void loaded.catch(error=>{get('status').textContent=error.message;});

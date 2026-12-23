let reminder,previousId;
window.reminderAlert.onReminder(data=>{
 reminder=data;document.getElementById('kind').textContent=data.missed?'Missed reminder':data.kind==='timer'?'Timer finished':'Calendar reminder';
 document.getElementById('title').textContent=data.title;document.getElementById('count').textContent=data.count>1?`${data.count} reminders waiting`:new Date(data.due).toLocaleString();
 document.getElementById('error').textContent='';
 if(previousId!==data.id){previousId=data.id;try{const context=new AudioContext();const tone=context.createOscillator(),gain=context.createGain();tone.connect(gain);gain.connect(context.destination);tone.frequency.value=740;gain.gain.setValueAtTime(0.12,context.currentTime);gain.gain.exponentialRampToValueAtTime(0.001,context.currentTime+0.7);tone.start();tone.stop(context.currentTime+0.7);tone.onended=()=>void context.close();}catch{}}
});
for(const button of document.querySelectorAll('[data-action]'))button.onclick=async()=>{for(const b of document.querySelectorAll('button'))b.disabled=true;try{await window.reminderAlert.action(reminder.id,button.dataset.action);}catch(error){document.getElementById('error').textContent=error.message;}finally{for(const b of document.querySelectorAll('button'))b.disabled=false;}};

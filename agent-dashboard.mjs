export function initializeAgentDashboard(api, get, chatId) {
  const adaptive = get('agent-adaptive');
  adaptive.checked = localStorage.getItem('nebula.adaptive') === 'true';
  adaptive.onchange = () => localStorage.setItem('nebula.adaptive',String(adaptive.checked));
  const el = (tag,text) => {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  };
  const action = (label,fn) => {
    const button = el('button',label);
    button.type = 'button';
    button.onclick = fn;
    return button;
  };
  const status = get('job-status');
  const report = error => { status.textContent = error.message; };
  let metricsRequest = 0;
  async function refreshMetrics() {
    const request = ++metricsRequest;
    const {records, summary, regressions} = await api.recentMetrics();
    if (request !== metricsRequest) return;
    const current = records.filter(r=>r.schema === 2);
    const groups = summary.filter(g=>g.schema===2);
    const actions = groups.reduce((sum,g)=>sum+g.actions,0);
    const verified = groups.reduce((sum,g)=>sum+g.verified,0);
    get('agent-overview').textContent = current.length ? current.length + ' recent runs · ' + verified + '/' + actions +
      ' actions verified (verified, partial, blocked or failed) · ' + current.filter(r=>r.rating==='down').length + ' negative ratings' : 'New run statistics will appear here.';
    const scores = get('agent-scores');
    scores.replaceChildren();
    for (const group of groups) {
      const card = el('section','');
      const details = [group.runs + ' runs',group.tools + ' tool calls',group.errors + ' errors',group.stalls + ' stalls',
        group.initialLoads+' initial loads',group.totalReloads+' reloads', ...Object.entries(group.outcomes).map(([name,n])=>n+' '+name)];
      if (group.estimatedLoads) details.push(group.estimatedLoads+' estimated from load time');
      if (group.p50Ms != null) details.push('Median '+(group.p50Ms/1000).toFixed(1)+'s · P95 '+(group.p95Ms/1000).toFixed(1)+'s');
      if (group.peerCalls) details.push(group.peerCalls+' peer calls ('+(group.peerMs/1000).toFixed(1)+'s, '+group.peerErrors+' errors)');
      if (group.firstToolAccuracy != null) details.push(group.firstToolAccuracy+'% correct first tool on '+group.labeledRuns+' labeled runs');
      if (group.avgFirstActionMs != null) details.push((group.avgFirstActionMs/1000).toFixed(1)+'s to first action');
      if (group.tokensPerVerified != null) details.push(group.tokensPerVerified.toLocaleString()+' tokens per verified run');
      if (group.recoveryRate != null) details.push(group.recoveryRate+'% of failed tools recovered');
      card.append(el('strong',[group.category,group.backend,group.profile].join(' · ')),el('div',group.model),el('p',details.join(' · ')));
      scores.append(card);
    }
    if (regressions.length) scores.append(el('p','Suggested regression cases · '+regressions.slice(0,5).map(r=>r.id+' ('+r.count+')').join(', ')));
    const recent = current.at(-1);
    if (recent) scores.prepend(el('p','Last run · '+recent.outcome+' · '+(recent.peakTools ?? 0)+' peak tools · '+Math.round((recent.peakSchemaBytes ?? 0)/1024)+' KB of definitions · '+(recent.peakPromptTokens ?? 0).toLocaleString()+' peak prompt tokens'));
  }
  let sequence=0;
  async function jobs(command='list',payload={}) {
    const id=chatId(), request=++sequence;
    const data = await api.agentJobs(command,payload);
    if (command==='enqueue' && id===chatId()) get('job-input').value='';
    if (request!==sequence || id!==chatId()) {
      if (command!=='list') await jobs();
      return;
    }
    status.textContent=data.running ? data.paused?'Pausing after this task':'Running' : data.paused?'Paused':'';
    const pending=data.items.filter(x=>x.status==='queued');
    get('job-count').textContent = pending.length || data.interrupted.length ? ' · '+pending.length+' queued · '+data.interrupted.length+' interrupted' : '';
    get('job-run').disabled=data.running || !pending.length;
    get('job-pause').disabled=!data.running || data.paused;
    get('job-list').replaceChildren();
    get('job-recovery').replaceChildren();
    for(const row of data.interrupted){
      const card=el('section','');
      card.append(el('strong','Interrupted at step '+row.step),el('p',row.task));
      if (row.pending?.length) card.append(el('p','Check for prior effects before resuming. Pending tools · '+row.pending.join(', ')));
      if (row.worktree) card.append(el('p',row.worktree));
      if (row.manual) card.append(el('p','Resubmit with the original inputs.'));
      else {
        const review = document.createElement('input');
        review.type='checkbox';
        const resume=action('Resume',()=>jobs('resume',{id:row.id, reviewed:review.checked}).catch(report));
        if (row.pending?.length) {
          const label=el('label','');
          label.append(review,' I checked which actions already took effect.');
          resume.disabled=true;
          review.onchange=()=>{ resume.disabled=!review.checked; };
          card.append(label);
        }
        card.append(resume);
      }
      card.append(action('Dismiss',()=>jobs('dismiss',{id:row.id}).catch(report)));
      get('job-recovery').append(card);
    }
    if (data.items.some(item=>!['queued','running','interrupted'].includes(item.status)))
      get('job-list').append(action('Clear finished tasks',()=>jobs('clearFinished').catch(report)));
    for(const item of data.items.slice().reverse()){
      const card=el('section','');
      card.append(el('strong',item.status+(item.useWorktree?' · isolated':'')),el('p',item.task));
      if (item.error) card.append(el('p',item.error));
      if (['queued','running'].includes(item.status)) card.append(action('Cancel',()=>jobs('cancel',{id:item.id}).catch(report)));
      if (item.missingCheckpoint) {
        card.append(el('p','No matching checkpoint was found. Check the workspace before requeuing this task.'));
        card.append(action('Dismiss interrupted task',()=>jobs('dismissUnrecoverable',{id:item.id}).catch(report)));
      }
      get('job-list').append(card);
    }
  }
  get('job-add').onclick=()=>jobs('enqueue',{task:get('job-input').value, worktree:get('job-isolate').checked, adaptive:adaptive.checked}).catch(report);
  get('job-run').onclick=()=>jobs('start').catch(report);
  get('job-pause').onclick=()=>jobs('pause').catch(report);
  const refresh=()=>{ void jobs().catch(report); void refreshMetrics().catch(err=>{get('agent-overview').textContent=err.message;}); };
  get('agent-refresh').onclick=refresh;
  get('agent-jobs').ontoggle=()=>jobs().catch(report);
  get('intelligence').ontoggle=refresh;
  refresh();
  return refresh;
}

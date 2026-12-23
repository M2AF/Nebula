// End-to-end desktop fixture. Uses only a private local server and a disposable profile.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm, mkdir, readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from 'playwright';
import { normalizeSettings } from './ollama.mjs';
import { migrateWorkspace } from './workspace-state.mjs';
import { checkDir } from './check-output.mjs';
import { RunJournal } from './run-journal.mjs';

const profile = await mkdtemp(join(checkDir('agent-roadmap'),'profile-'));
const folder = join(profile,'workspace');
const errors = [], calls = [], stderr = [];
let instance, crashStage, reached, preloadReached;
let pausePreload, failAdaptiveLoad=false, effectRetryIssued=false;
let terminalReceipt;
async function checkTerminal(page, workspace) {
  await writeFile(join(workspace,'terminal-proof.test.cjs'),
    "require('node:test')('terminal-proof-marker',()=>require('node:assert/strict').equal(6*7,42));");
  crashStage='terminal evidence';
  const terminalRun=await page.evaluate(()=>
    window.workspace.ask('Run tests with the PowerShell command node --test terminal-proof.test.cjs.',false,false));
  assert.equal(terminalRun.telemetry.outcome,'verified',terminalRun.answer);
  assert.equal(terminalReceipt.exitCode,0);
  assert.match(terminalReceipt.output,/terminal-proof-marker/);
  console.log('PASS a real terminal test command earns verified completion from its exit code and output.');
}
const until=async probe=>{
  const end=Date.now()+20000;
  while(Date.now()<end) {
    const result=await probe();
    if(result) return result;
    await new Promise(resolve=>setTimeout(resolve,80));
  }
  throw Error('Recovery timed out at '+crashStage);
};
const server = createServer(async(req,res)=>{
  let raw=''; for await (const chunk of req) raw+=chunk;
  const body=JSON.parse(raw || '{}');
  let reply={done:true};
  if (req.url==='/api/tags') reply={models:['gemma4:12b','gemma4:e4b-it-q4_K_M','embeddinggemma'].map(name=>({name}))};
  if (req.url==='/api/ps') reply={models:[]};
  if (req.url==='/api/version') reply={version:'0.40.21'};
  if (req.url==='/api/generate' && failAdaptiveLoad && body.model==='gemma4:e4b-it-q4_K_M') {
    res.writeHead(500);
    res.end(JSON.stringify({error:'fixture weights could not load'}));
    return;
  }
  if (req.url==='/api/embed') reply={embeddings:[body.input].flat().map(()=>[1,0,0])};
  if (req.url==='/api/generate' && pausePreload) {
    preloadReached=true;
    await pausePreload.promise;
    reply={done:true,total_duration:1000000};
  }
  if (req.url==='/api/chat') {
    calls.push(body.model);
    const task=body.messages.findLast(m=>m.role==='user')?.content || '';
    const tool=task.includes('CHECK_CALCULATOR') && body.messages.at(-1).role!=='tool';
    if (task.includes('ERROR_FIXTURE')) { res.writeHead(400); res.end('{"error":"fixture failure"}'); return; }
    if (task.includes('WAIT_FIXTURE')) return;
    reply={done:true,prompt_eval_count:210,eval_count:11,message:{role:'assistant',content:tool?'':'Done.',...(tool?{tool_calls:[{function:{name:'calculate',arguments:{expression:'6*7'}}}]}:{})}};
    if (['worktree review','automatic queue workspace'].includes(crashStage) &&
        task.includes('AUTO_DIR_WRITE') && body.messages.at(-1).role!=='tool') {
      reply.message={role:'assistant',content:'',tool_calls:[
        {function:{name:'workspace_write',arguments:{path:'anchor.txt',content:'READY'}}}
      ]};
    }
    if (task.includes('RECOVERY_FIXTURE')) {
      if (crashStage==='before' || (crashStage==='after' && body.messages.at(-1).role==='tool')) {
        reached=crashStage;
        return;
      }
      if (['approval','after'].includes(crashStage)) reply.message={role:'assistant',content:'',tool_calls:[
        {function:{name:'workspace_write',arguments:{path:'restart.txt',content:'READY'}}}
      ]};
    }
    if (task.includes('EXTERNAL_EFFECT_FIXTURE')) {
      if (crashStage==='external effect' || (crashStage==='external reconciliation' && !effectRetryIssued)) {
        const hasShell=body.tools?.some(tool=>tool.function.name==='shell_run');
        const action=hasShell
          ? {name:'shell_run',arguments:{command:'node effect-fixture.cjs'}}
          : {name:'tool_search',arguments:{query:'shell run PowerShell command'}};
        reply.message={role:'assistant',content:'',tool_calls:[{function:action}]};
        if (hasShell && crashStage==='external reconciliation') effectRetryIssued=true;
      }
      else reply.message.content='Stopped after the interruption so the existing receipt can be checked.';
    }
    if (crashStage==='terminal evidence') {
      const last=body.messages.at(-1);
      let result;
      if (last?.role==='tool') {
        try { result=JSON.parse(last.content); } catch { /* discovery result or compacted context */ }
      }
      if (Number.isInteger(result?.exitCode)) {
        terminalReceipt=result;
        reply.message.content='The terminal proof test passed.';
      } else {
        const hasShell=body.tools?.some(tool=>tool.function.name==='shell_run');
        const action=hasShell
          ? {name:'shell_run',arguments:{command:'node --test terminal-proof.test.cjs'}}
          : {name:'tool_search',arguments:{query:'shell run PowerShell command'}};
        reply.message={role:'assistant',content:'',tool_calls:[{function:action}]};
      }
    }
  }
  res.end(JSON.stringify(reply)+'\n');
});
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const host='http://127.0.0.1:'+server.address().port;
  const initial=migrateWorkspace();
  await mkdir(folder);
  initial.chats[0].folder=folder;
  initial.settings=normalizeSettings({ollamaUrl:host,ollamaAutoStart:false,pcAssistantEnabled:false,setupDone:true,artifactsFolder:folder,cpuAdvisor:false});
  await writeFile(join(profile,'workspace-v2.json'),JSON.stringify(initial));
  const journal=new RunJournal(join(profile,'agent-journal'));
  await journal.save({runId:'fixture',chatId:initial.activeId,task:'CHECK_CALCULATOR',folder,step:3,options:{plan:true}});
  await mkdir(join(profile,'agent-queue'));
  await writeFile(join(profile,'agent-queue','queue.json'),JSON.stringify([
    {id:'queue-crash',chatId:initial.activeId,source:'desktop',task:'INTERRUPTED_WITHOUT_CHECKPOINT',folder,status:'running'}
  ]));
  async function launch(){
  instance=await electron.launch({
    ...(process.env.NEBULA_ROADMAP_EXE ? {executablePath:process.env.NEBULA_ROADMAP_EXE,args:['--disable-gpu']}
      : {args:[fileURLToPath(new URL('./desktop.mjs',import.meta.url)),'--disable-gpu']}),
    timeout:40000,
    env:{...process.env,GEMMA_HARNESS_USER_DATA:profile,OLLAMA_HOST:host,NEBULA_APPS_ONLY:'1'}
  });
  instance.process().stderr.on('data',b=>{ stderr.push(String(b)); if (stderr.length > 20) stderr.shift(); });
  const page=await instance.firstWindow();
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(15000);
  await page.waitForFunction(()=>window.workspace && document.querySelector('#toggle-dock'));
  return page;
  }
  let page=await launch();
  if(process.env.NEBULA_ROADMAP_TERMINAL_ONLY==='1') {
    await checkTerminal(page,folder);
    assert.deepEqual(errors,[]);
  } else {
  await page.locator('#toggle-dock').click();
  await page.locator('[data-tab="activity"]').first().click();
  await page.locator('#agent-jobs summary').click();
  await page.locator('#job-list').getByText('No matching checkpoint was found.',{exact:false}).waitFor();
  await page.getByRole('button',{name:'Dismiss interrupted task',exact:true}).click();
  await page.locator('#job-list').getByText('cancelled',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Clear finished tasks',exact:true}).click();
  await page.locator('#job-list').getByText('INTERRUPTED_WITHOUT_CHECKPOINT',{exact:true}).waitFor({state:'detached'});
  assert.equal(calls.length,0,'an interrupted queue item without a checkpoint must never run');
  await page.locator('#agent-overview').filter({hasText:'1 recent runs · 0/0 actions verified'}).waitFor({state:'attached'});
  await page.locator('#job-recovery').getByText('Resume').click();
  await page.locator('#job-recovery section').waitFor({state:'detached'});
  await page.locator('.agent-outcome').first().waitFor();
  assert.equal((await journal.listInterrupted()).length,0);
  const stats=()=>page.evaluate(async()=> (await window.workspace.recentMetrics()).records);
  // The seeded run never finished, so startup gave it one interrupted row; its resumed run has its own.
  const [seeded,first]=await stats();
  assert.deepEqual([seeded.runId,seeded.status,seeded.outcome,seeded.reason],['fixture','interrupted','interrupted','restart']);
  assert.equal(first.toolCalls,1);
  assert.equal(first.outcome,'answered');
  const transcript=JSON.parse(await readFile(join(profile,'transcripts',first.runId+'.json'),'utf8'));
  assert.deepEqual(transcript.tools,['calculate']);
  await page.getByRole('button',{name:/Bad answer/}).first().click();
  await page.locator('#agent-overview').filter({hasText:'1 negative ratings'}).waitFor({state:'attached'});
  await page.locator('#intelligence summary').click();
  await page.locator('#agent-adaptive').check();
  for(const task of ['hello','Create file missing.txt containing READY']){
    await page.locator('#job-input').fill(task);
    await page.locator('#job-add').click();
    await page.locator('#job-list').getByText(task,{exact:true}).waitFor();
  }
  await page.locator('#job-run').click();
  await page.locator('#job-list').getByText('blocked',{exact:true}).waitFor();
  const metrics=await stats();
  assert.equal(metrics.length,4);
  assert.equal(metrics.filter(row=>row.runId==='fixture').length,1);
  assert.equal(metrics[2].profile,'fast');
  assert.equal(metrics[3].outcome,'blocked');
  assert.equal(metrics[3].corrections,2);
  await page.locator('#agent-overview').filter({hasText:'4 recent runs · 0/1 actions verified'}).waitFor();
  await page.evaluate(()=>window.workspace.ask('Open Fixture Editor',false,false));
  assert.deepEqual([(await stats()).at(-1).outcome,(await stats()).at(-1).reason],['blocked','missing-launch']);
  await page.evaluate(()=>window.workspace.ask('Draw a kid playing soccer',false,false,[],{image:true,direct:true}));
  assert.deepEqual([(await stats()).at(-1).status,(await stats()).at(-1).reason],['failed','refused']);
  await page.evaluate(()=>window.workspace.ask('ERROR_FIXTURE',false,false));
  assert.deepEqual([(await stats()).at(-1).status,(await stats()).at(-1).reason],['failed','runtime']);
  const waiting=page.evaluate(()=>window.workspace.ask('WAIT_FIXTURE',false,false));
  await page.waitForFunction(()=>document.getElementById('chat-state').textContent.includes('Working') || document.querySelector('.message.live') || document.querySelector('#stop:not([disabled])'));
  await page.evaluate(()=>window.workspace.cancel());
  await waiting;
  assert.equal((await stats()).at(-1).status,'cancelled');
  assert.equal((await journal.listInterrupted()).length,0);
  crashStage='GPU lease';
  pausePreload=Promise.withResolvers();
  const preload=page.evaluate(()=>window.workspace.preloadModel());
  await until(()=>preloadReached);
  const queuedChat=page.evaluate(()=>window.workspace.ask('SCHEDULER_FIXTURE',false,false));
  await until(()=>page.evaluate(async()=>{
    const {gpu}=(await window.workspace.recentMetrics()).scheduler;
    return gpu.queued===1 && gpu.active[0]?.ownerId==='model-preload';
  }));
  const beforeCancel=calls.length;
  await page.evaluate(()=>window.workspace.cancel());
  assert.equal((await queuedChat).telemetry.status,'cancelled');
  assert.equal(calls.length,beforeCancel);
  pausePreload.resolve();
  await preload;
  pausePreload=null;
  assert.deepEqual(await page.evaluate(async()=> {
    const {gpu}=(await window.workspace.recentMetrics()).scheduler;
    return [gpu.active.length,gpu.queued];
  }),[0,0]);
  assert.equal((await page.evaluate(()=>window.workspace.ask('SCHEDULER_FIXTURE',false,false))).telemetry.outcome,'answered');
  failAdaptiveLoad=true;
  const fallback = await page.evaluate(()=>window.workspace.ask('hello',false,false,[],{adaptive:true}));
  assert.equal(fallback.telemetry.profile,'smart');
  assert.equal(fallback.telemetry.outcome,'answered');
  assert.deepEqual(fallback.telemetry.fallbackFrom,{model:'gemma4:e4b-it-q4_K_M', profile:'fast'});
  assert.equal(calls.at(-1),'gemma4:12b');
  failAdaptiveLoad=false;
  console.log('PASS preload owns the GPU, a queued chat cancels before inference, and the next chat runs after release.');
  // Terminate only the Electron child we launched against this disposable profile.
  // Resume the same queued task across five exits, including a running repo check.
  const restart=async afterExit=>{
    const processExited=afterExit?once(instance.process(),'exit',{signal:AbortSignal.timeout(10000)}):null;
    const exited=instance.waitForEvent('close',{timeout:12000});
    const exitRequest=instance.evaluate(({app})=>app.exit(0)).catch(()=>{});
    if (processExited) {
      await processExited;
      await afterExit();
    }
    await exited;
    await exitRequest;
    instance=null;
    page=await launch();
    await until(()=>page.evaluate(async()=> (await window.workspace.agentJobs('list')).interrupted.length));
  };
  const recover=async reviewed=>{
    const id=(await page.evaluate(async()=> (await window.workspace.agentJobs('list')).interrupted[0].id));
    if (reviewed) await assert.rejects(page.evaluate(id=>window.workspace.agentJobs('resume',{id}),id),/Review possible effects/);
    return page.evaluate(([id,reviewed])=>{void window.workspace.agentJobs('resume',{id,reviewed});},[id,reviewed]);
  };
  await mkdir(join(folder,'.gemma'),{recursive:true});
  await writeFile(join(folder,'verify-fixture.cjs'), `
    const fs = require('node:fs');
    if (fs.existsSync('verify-release')) {
      fs.writeFileSync('verify-rerun', '');
    } else {
      fs.writeFileSync('verify-started', '');
      const deadline = Date.now() + 20000;
      const check = setInterval(() => {
        if (!fs.existsSync('verify-release') && Date.now() < deadline) return;
        clearInterval(check);
        if (fs.existsSync('verify-release')) fs.writeFileSync('verify-old-finished', '');
      }, 50);
    }
  `);
  await writeFile(join(folder,'.gemma','verify.json'),JSON.stringify({command:'node verify-fixture.cjs'}));
  const marker = name => access(join(folder,name)).then(()=>true,()=>false);
  crashStage='before';
  await page.evaluate(async()=>{
    await window.workspace.agentJobs('clearFinished');
    await window.workspace.agentJobs('enqueue',{task:'Create restart.txt containing READY for RECOVERY_FIXTURE'});
    void window.workspace.agentJobs('start');
  });
  await until(()=>reached==='before');
  await restart();
  crashStage='approval';
  await recover(false);
  const allow=()=>page.getByRole('button',{name:'Allow once',exact:true}).first();
  await allow().waitFor();
  assert.equal((await journal.listInterrupted())[0].pendingApproval.name,'workspace_write');
  await restart();
  crashStage='after';
  await recover(true);
  await allow().click();
  await until(()=>reached==='after');
  assert.equal(await readFile(join(folder,'restart.txt'),'utf8'),'READY');
  assert.equal((await journal.listInterrupted())[0].evidence.writtenDigests.length,1);
  await restart();
  crashStage='verification';
  await recover(false);
  await allow().waitFor();
  assert.equal((await journal.listInterrupted())[0].pendingApproval.name,'verify_gate');
  await restart();
  crashStage='executing verification';
  await recover(true);
  await allow().click();
  await until(()=>marker('verify-started'));
  const runningCheck=(await journal.listInterrupted())[0];
  assert.deepEqual(runningCheck.pendingTools,['verify_gate']);
  assert.equal(runningCheck.pendingApproval,null);
  await restart(()=>writeFile(join(folder,'verify-release'),''));
  await until(()=>marker('verify-old-finished'));
  assert.equal((await stats()).find(row=>row.runId===runningCheck.runId)?.reason,'tool');
  const pending=await page.evaluate(async()=>window.workspace.agentJobs('list'));
  assert.equal(pending.items[0].status,'interrupted');
  assert.equal(await marker('verify-rerun'),false);
  crashStage='finish';
  await recover(true);
  await allow().click();
  await until(()=>page.evaluate(async()=> (await window.workspace.agentJobs('list')).items[0]?.status==='verified'));
  assert.equal((await journal.listInterrupted()).length,0);
  assert.equal(await marker('verify-rerun'),true);
  const recovered=await stats();
  assert.deepEqual(recovered.slice(-6).map(r=>r.outcome),['interrupted','interrupted','interrupted','interrupted','interrupted','verified']);
  assert.equal(new Set(recovered.map(r=>r.runId)).size,recovered.length);
  // A separate ledger stands in for a service that can accept a write before
  // Nebula sees the receipt. A restart must not execute the command again.
  const ledger=join(profile,'external-receipts.log');
  const unblockEffect=()=>writeFile(join(folder,'effect-release'),'');
  await writeFile(join(folder,'effect-fixture.cjs'), `
    const fs = require('node:fs');
    fs.appendFileSync(${JSON.stringify(ledger)}, 'received\\n');
    const deadline = Date.now() + 20000;
    const wait = setInterval(() => {
      if (fs.existsSync('effect-release') || Date.now() >= deadline) clearInterval(wait);
    }, 50);
  `);
  crashStage='external effect';
  await page.evaluate(()=>{
    void window.workspace.ask('Run the PowerShell test command to record one receipt for EXTERNAL_EFFECT_FIXTURE',false,false);
  });
  const alwaysAllow=page.getByRole('button',{name:'Always allow this command here',exact:true});
  await alwaysAllow.click();
  await until(()=>access(ledger).then(()=>true,()=>false));
  assert.equal(await readFile(ledger,'utf8'),'received\n');
  const pendingEffect=(await journal.listInterrupted())[0];
  assert.deepEqual(pendingEffect.pendingTools,['shell_run']);
  await restart(unblockEffect);
  assert.equal(await readFile(ledger,'utf8'),'received\n','startup must not replay the command');
  crashStage='external reconciliation';
  await recover(true);
  const denyRetry=page.getByRole('button',{name:'Deny',exact:true}).first();
  await denyRetry.waitFor();
  assert.equal(await page.getByRole('button',{name:'Always allow this command here',exact:true}).count(),0,
    'a remembered permission must not allow replay');
  await denyRetry.click();
  await until(async()=>!(await journal.listInterrupted()).length);
  assert.equal(await readFile(ledger,'utf8'),'received\n','resume must not rerun a committed effect');
  console.log('PASS restart and reviewed resume did not repeat an external effect with a missing receipt.');
  crashStage='worktree review';
  const git=(...args)=>execFileSync('git',args,{cwd:folder,windowsHide:true,stdio:'pipe'});
  git('init');
  git('-c','user.name=Nebula Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Fixture');
  await page.evaluate(async()=>{
    await window.workspace.agentJobs('clearFinished');
    await window.workspace.agentJobs('enqueue',{task:'Create anchor.txt containing READY for AUTO_DIR_WRITE',worktree:true});
    await window.workspace.agentJobs('enqueue',{task:'Say hello after worktree review'});
    void window.workspace.agentJobs('start');
  });
  await allow().click();
  await until(()=>page.evaluate(async()=>{
    const {items,running}=await window.workspace.agentJobs('list');
    return !running && items[0]?.status==='verified' && items[1]?.status==='queued';
  }));
  const readChat=async()=>{
    const snapshot=JSON.parse(await readFile(join(profile,'workspace-v2.json'),'utf8'));
    return snapshot.chats.find(chat=>chat.id===snapshot.activeId);
  };
  const review=(await readChat()).pendingWorktree;
  assert.equal(await readFile(join(review.worktreePath,'anchor.txt'),'utf8'),'READY');
  assert.equal(await marker('anchor.txt'),false);
  await instance.close();
  instance=null;
  page=await launch();
  await assert.rejects(page.evaluate(()=>window.workspace.agentJobs('start')),/Review the isolated worktree/);
  assert.equal((await readChat()).pendingWorktree.worktreePath,review.worktreePath);
  await page.evaluate(()=>window.workspace.discardWorktree());
  assert.equal(await marker('anchor.txt'),false);
  crashStage='worktree follow-up';
  assert.deepEqual((await page.evaluate(()=>window.workspace.agentJobs('start'))).items.map(item=>item.status),['verified','answered']);
  console.log('PASS queued worktree changes stay isolated and require review after restart.');
  crashStage='automatic queue workspace';
  await page.evaluate(()=>window.workspace.newChat());
  await page.reload();
  await page.waitForFunction(()=>window.workspace && document.querySelector('#toggle-dock'));
  await page.evaluate(async()=>{
    await window.workspace.agentJobs('enqueue',{task:'Create anchor.txt containing READY for AUTO_DIR_WRITE'});
    await window.workspace.agentJobs('enqueue',{task:'Say hello for the queued follow-up'});
    void window.workspace.agentJobs('start');
  });
  await allow().waitFor();
  await page.evaluate(()=>window.workspace.agentJobs('pause'));
  await allow().click();
  await until(()=>page.evaluate(async()=>{
    const {items,running}=await window.workspace.agentJobs('list');
    return !running && items[0]?.status==='verified';
  }));
  const savedChat=JSON.parse(await readFile(join(profile,'workspace-v2.json'),'utf8'));
  const autoChat=savedChat.chats.find(chat=>chat.id===savedChat.activeId);
  assert.equal(autoChat.queueWorkspaceFolder,autoChat.folder);
  assert.equal(await readFile(join(autoChat.folder,'anchor.txt'),'utf8'),'READY');
  await instance.close();
  instance=null;
  page=await launch();
  crashStage='automatic queue follow-up';
  const remaining=await page.evaluate(()=>window.workspace.agentJobs('start'));
  assert.deepEqual(remaining.items.map(item=>item.status),['verified','answered']);
  console.log('PASS an unbound queued task can follow the workspace made by its queue after restart.');
  await checkTerminal(page,autoChat.folder);
  assert.deepEqual(errors,[]);
  console.log('PASS five forced exits, including an executing verification command, with fresh approval and proof after restart.');
  console.log('PASS desktop recovery, one interrupted row per unfinished run, transcript linkage, queued adaptive routing, blocked false completion, dashboard, failure, cancellation.');
  }
} catch (error) {
  console.error({errors,calls,stderr:stderr.join('').slice(-2000)});
  const page=instance?.windows()[0];
  if (page) console.error(await page.evaluate(()=>['job-list','job-status','agent-overview','chat-state','messages'].map(id=>document.getElementById(id)?.textContent.slice(-350))));
  throw error;
} finally {
  await writeFile(join(folder,'effect-release'),'').catch(()=>{});
  pausePreload?.resolve();
  await writeFile(join(folder,'verify-release'),'').catch(()=>{});
  if (instance) {
    await instance.windows()[0]?.evaluate(()=>window.workspace.cancel()).catch(()=>{});
    await instance.close();
  }
  server.closeAllConnections();
  server.close();
  await rm(profile,{recursive:true,force:true,maxRetries:5});
}

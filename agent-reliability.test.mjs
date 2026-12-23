import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PNG } from 'pngjs';
import { createRunMetrics, aggregateMetrics } from './run-metrics.mjs';
import { createAgentSession } from './agent-session.mjs';
import { checkImage, checkPixels, confirmEdit, withDocumentChecks } from './artifact-checks.mjs';
import { runAgent } from './agent.mjs';
import { TaskQueue } from './task-queue.mjs';
import { launchRequest, pcCandidate } from './pc-assistant.mjs';
import { routeTools, retryCount, availableProfile, preferWarmSmart } from './agent-routing.mjs';
import { RunEvidence } from './run-evidence.mjs';
import { regressionPlan, heldOutPass } from './regression-library.mjs';
import { better, evaluate, promoteGuidance } from './eval.mjs';
import { tasksForSplit } from './evals/tasks.mjs';

test('adaptive preflight checks the active backend and ignores unrelated failures', async()=>{
  const messages=[{role:'user',content:'fix this'},{role:'assistant',telemetry:{outcome:'partial',toolErrors:1}}];
  assert.equal(retryCount(messages,'unrelated'),0);
  const failures=retryCount(messages,'try again');
  assert.equal(failures,2);
  for(const backend of ['ollama','unsloth']){
    const s=Object.freeze({inferenceBackend:backend,qualityMode:true,fastModel:'of',unslothFastModel:'uf',cpuModel:'oq',unslothReviewModel:'uq',numPredict:4096});
    const model=backend[0];
    const options={adaptive:true,simple:true};
    assert.equal(await availableProfile(s,'hello',options,async()=>new Set(['other'])),s);
    assert.equal(await availableProfile(s,'hello',options,async()=>{throw Error('offline')}),s);
    assert.ok((await availableProfile(s,'hello',options,async()=>new Set([model+'f']))).useFast);
    assert.ok((await availableProfile(s,'retry',{adaptive:true,failures},async()=>new Set([model+'q']))).useCpuModel);
    let probes=0;
    const manual={...s,useFast:true};
    assert.equal(await availableProfile(manual,'retry',{adaptive:true,failures},async()=>{probes++;}),manual);
    assert.equal(probes,0);
  }
});

test('only comparable successful runs can prevent an expensive cold switch',async()=>{
  const base={schema:2,backend:'ollama',outcome:'answered',category:'general'};
  const warm={...base,profile:'smart',model:'s',wallTimeMs:100};
  const cold={...base,profile:'fast',model:'f',initialLoads:1,loadMs:300};
  const params={backend:'ollama',task:'hello',smart:'s',fast:'f'};
  assert.equal(preferWarmSmart([warm,warm,warm,cold,cold,{...cold,backend:'unsloth'}],params),false);
  assert.equal(preferWarmSmart([warm,warm,warm,cold,cold,cold],params),true);
  const s={model:'s',fastModel:'f'};
  assert.equal(await availableProfile(s,'hello',{adaptive:true,simple:true},async()=>new Set(['f']),async()=>true),s);
});

test('test and build commands stay with the coding agent',()=>{
  for (const task of ['Run the tests','Run npm test','please run all unit tests','Run the build']){
    assert.equal(pcCandidate(task),false);
    assert.equal(launchRequest(task),false);
  }
  assert.equal(launchRequest('Open Calculator'),true);
});

test('recovery carries only current valid files and requires fresh test evidence',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'nebula-resume-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const make=()=>new RunEvidence('Create saved.txt containing READY',{folder});
  const e=make();
  await e.prepare();
  await writeFile(join(folder,'saved.txt'),'READY');
  e.written('saved.txt','READY');
  e.observe('workspace_write',{path:'saved.txt'},{ok:true});
  e.observe('verify_gate',{command:'npm test'},{ok:true,exitCode:0});
  const checkpoint=e.snapshot();
  assert.ok(!JSON.stringify(checkpoint.writtenDigests).includes('READY'));
  const resumed=make();
  await resumed.prepare();
  await resumed.restore(checkpoint);
  assert.equal((await resumed.assess('Done.')).outcome,'verified');
  assert.deepEqual(resumed.snapshot().facts,[]);
  await writeFile(join(folder,'saved.txt'),'old');
  const stale=make();
  await stale.prepare();
  await stale.restore(checkpoint);
  assert.equal(stale.changed,false);
  assert.notEqual((await stale.assess('Done.')).outcome,'verified');
});

test('queue recovery resolves once in the right chat and preserves pending work',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'nebula-queue-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const q=new TaskQueue(folder);
  const first=await q.enqueue({task:'one',chatId:'a'});
  await q.enqueue({task:'two',chatId:'a'});
  await q.enqueue({task:'other',chatId:'b'});
  const restarted=new TaskQueue(folder);
  await q.drain(async()=>{
    q.pause();
    await restarted.load();
    assert.equal(restarted.get(first.id).status,'interrupted');
  });
  assert.equal(await restarted.resolveInterrupted(first.id,'b',{outcome:'verified'}),false);
  assert.equal(await restarted.resolveInterrupted(first.id,'a',{outcome:'verified'}),true);
  assert.equal(await restarted.resolveInterrupted(first.id,'a',{outcome:'cancelled'}),false);
  await restarted.clearFinished('a');
  await restarted.load();
  assert.deepEqual(restarted.list().map(x=>x.task),['two','other']);
  await restarted.drain(async (item,{signal})=>{
    await restarted.cancel(item.id);
    assert.ok(signal.aborted);
  },item=>item.chatId==='a');
  assert.deepEqual(restarted.list().map(x=>x.status),['cancelled','queued']);
  await restarted.forgetChat('a');
  assert.deepEqual(restarted.list().map(x=>x.task),['other']);
});

test('action denominator, labeled first choices, missing timing and percentiles',()=>{
  const row = {schema:2, model:'g', profile:'smart', category:'general', backend:'ollama'};
  const rows=['answered','verified','blocked','partial','cancelled','interrupted','failed'].map((outcome,i)=>({...row,outcome,wallTimeMs:(i+1)*10}));
  rows[0].correctFirstTool=true;
  rows[2].correctFirstTool=false;
  const [group,legacy]=aggregateMetrics([...rows,{model:'g'}]);
  assert.equal(group.verified,1);
  assert.equal(group.actions,4);
  assert.equal(group.p50Ms,30);
  assert.equal(group.p95Ms,70);
  assert.equal(group.avgPrefillMs,null);
  assert.equal(group.firstToolAccuracy,50);
  assert.equal(legacy.firstToolAccuracy,null);
  assert.deepEqual(aggregateMetrics([]),[]);
});

test('loads distinguish cold, already resident and returning models, peer attempts are separate',async()=>{
  const m=createRunMetrics({model:'a',expectedTools:['workspace_read']});
  m.recordLoad('a',{ms:7});
  m.recordLoad('b');
  m.recordLoad('a');
  m.recordTurn({modelLoaded:true, loadMs:1001});
  m.recordTool(true,'tool_search');
  m.recordTool(true,'workspace_read');
  await assert.rejects(m.trackPeer(async()=>{throw Error('peer')}));
  const r=m.finish();
  assert.deepEqual([r.initialLoads,r.modelReloads,r.estimatedLoads,r.loadMs],[2,2,1,1008]);
  assert.deepEqual([r.peerCalls,r.peerErrors,r.correctFirstTool],[1,1,true]);
  assert.equal(r.outputDurationMs,null);
  const warm=createRunMetrics({model:'c'});
  warm.recordResident();
  warm.recordLoad();
  assert.equal(warm.snapshot().modelReloads,1);
});

test('a failed chat save rolls back the tentative answer before a single failure row',async()=>{
  const rows=[], thread={messages:[]};
  const session=createAgentSession({settings:{},options:{},task:'test',store:{append:r=>rows.push(r)},journal:{remove:async()=>{}}});
  await assert.rejects(session.complete(thread,{content:'Done'},async()=>{throw Error('disk');}),{reason:'chat-save'});
  assert.equal(thread.messages.length,0);
  await session.finish('failed',{reason:'chat-save'});
  assert.deepEqual(rows.map(row=>row.status),['failed']);
});

test('visible app routes ambiguous requests without overriding a named editor or greeting',()=>{
  const tools=new Map(['pdf_read_page','md_read','video_state','photo_state','word_state'].map(name=>[name,{definition:{name}}]));
  const choose=task=>routeTools(task,tools,{activeApp:'pdf'});
  assert.ok(choose('Update this heading').has('pdf_read_page'));
  assert.ok(!choose('Open this in Photoshoot').has('pdf_read_page'));
  assert.ok(!choose('hello').has('pdf_read_page'));
});

test('image checks use actual pixels and dimensions, including the exact size and fully blank cases',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'nebula-pixel-test-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=join(folder,'output.png');
  const png=new PNG({width:100,height:80});
  png.data.fill(255);
  assert.match(checkPixels(png,'transparent PNG'),/transparent/);
  assert.equal(checkPixels(png,'opaque 104x80'),'');
  assert.match(checkPixels(png,'exactly 104x80'),/requested/);
  png.data.fill(0);
  assert.match(checkPixels(png,'transparent background'),/visible/);
  assert.match(checkPixels(png,'PNG'),/no visible pixels/);
  png.data[3]=255;
  await writeFile(file,PNG.sync.write(png));
  assert.ok((await checkImage(file,'transparent 100×80 PNG')).ok);
  await writeFile(file,'garbage');
  assert.ok(!(await checkImage(file,'PNG')).ok);
});

test('readback validates concrete changes across five editor families',()=>{
  const edits=[
    ['md_replace',{find:'old',replace:'new'},{text:'old'},{text:'new'}],
    ['word_command',{params:{text:'new'}},{text:'prior'},{text:'prior new'}],
    ['pdf_edit_text',{line:0,text:'new'},{text:'prior',lines:[{line:0,text:'prior'}]},{text:'new',lines:[{line:0,text:'new'}]}],
    ['video_command',{params:{name:'Scene'}},{tracks:[]},{tracks:[{name:'Scene'}]}],
    ['photo_add_text',{text:'Scene'},{current:{tab:'p',layers:[]}},{current:{tab:'p',layers:[{id:'a',text:'Scene'}]}}]
  ];
  for (const [name,args,before,after] of edits) {
    assert.equal(confirmEdit(name,args,before,after),true,name);
    assert.equal(confirmEdit(name,args,before,structuredClone(before)),false,name);
    assert.equal(confirmEdit(name,args,before,null),false,name);
  }
});

test('editor receipt without readback cannot verify or cause automatic duplicate edits',async()=>{
  const tool=(name,run)=>({definition:{type:'function',function:{name,description:name,parameters:{type:'object'}}},risk:'read',run});
  for (const apply of [false,true]){
    let edits=0,reads=0,assessment,text='old';
    const extraTools=withDocumentChecks([
      tool('md_read',async()=>{reads++;return {data:{text,tab:'1'}}}),
      tool('md_replace',async()=>{edits++;if(apply)text='new';return {data:{edited:{tab:'1'}}}})
    ]);
    let calls=0;
    await runAgent({task:'Edit the Margin document',extraTools,record:()=>{},
      infer:async()=>calls++?{content:'Done.'}:{tool_calls:[{function:{name:'md_replace',arguments:{find:'old',replace:'new'}}}]},
      hooks:{onFinish:info=>{assessment=info.assessment;}}});
    assert.equal(edits,1);
    assert.equal(reads,2);
    assert.equal(assessment.outcome,apply?'verified':'partial');
  }
});

test('wrong editor or an unchanged save cannot prove an edit', async()=>{
  for(const tool of ['word_command','pdf_save']){
    const e=new RunEvidence('Edit the PDF document');
    e.observe(tool,{}, {ok:true,documentVerified:true});
    assert.equal((await e.assess('Done.')).outcome,'partial');
  }
});

test('a save receipt cannot hide an unconfirmed editor change',async()=>{
  const e=new RunEvidence('Edit and save the document');
  e.observe('word_command',{}, {ok:true,documentVerified:false});
  e.observe('word_save',{}, {ok:true,documentVerified:true});
  assert.equal((await e.assess('Done.')).outcome,'partial');
});

test('evaluation rejects split leaks and preserves existing guidance on incomplete checks, errors or conflicts', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'nebula-guidance-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'guidance.md');
  await writeFile(file,'original');
  const report=(pass,error)=>({results:[{id:'test',pass,error}],passed:Number(pass),total:1});
  const valid=report(true);
  await assert.rejects(evaluate({only:[tasksForSplit('heldout')[0].id],split:'evolve'}),/requested split/);
  assert.equal(better(valid,report(false,'failed request')).accept,false);
  for(const failed of [report(false),report(true,'error'),{results:[]},{results:[{},{}]}]){
    assert.equal(await promoteGuidance(file,'original','candidate',valid,failed),false);
    assert.equal(await readFile(file,'utf8'),'original');
  }
  await assert.rejects(promoteGuidance(file,'stale','candidate',valid,valid),/changed/);
  assert.equal(await readFile(file,'utf8'),'original');
  assert.equal(await promoteGuidance(file,'original','candidate',valid,valid),true);
  assert.equal(await readFile(file,'utf8'),'candidate\n');
});

test('regression recommendations use training IDs only and never disclose tasks',()=>{
  const rows=['missing-file','missing-image','missing-office','missing-code','missing-test','missing-document','verification','syntax','checklist','response-verification','stalled','runtime'].map(reason=>({schema:2,reason,rating:'down',task:'sensitive example'}));
  const plan=regressionPlan(rows), ids=new Set(tasksForSplit('evolve').map(t=>t.id));
  assert.ok(plan.length>3);
  assert.ok(plan.every(item=>ids.has(item.id)));
  assert.ok(!JSON.stringify(plan).includes('sensitive'));
  assert.ok(plan.some(item=>item.id==='office-unavailable') && plan.some(item=>item.id==='image-unavailable'), 'missing-capability reasons have a case');
  assert.deepEqual(regressionPlan([{schema:2,status:'interrupted',reason:'runtime'}]),[]);
  const before={results:[{id:'a',pass:true},{id:'b',pass:false}]};
  assert.ok(heldOutPass(before,before));
  assert.ok(!heldOutPass(before,{results:[{id:'a',pass:false},{id:'b',pass:true}]}));
  assert.ok(!heldOutPass(before,{results:[{id:'a',pass:true},{id:'b',error:'runtime'}]}));
});

test('a PDF line edit by find is confirmed only when the page shows the line with just that text replaced', () => {
  const page = lines => ({ id: 'p', lines: lines.map((text, line) => ({ line, text })), text: lines.join('\n') });
  const before = page(['Lease term starts Novmber 2026.', 'Rent is 1850 per month.']);
  const fixed = page(['Lease term starts November 2026.', 'Rent is 1850 per month.']);
  assert.equal(confirmEdit('pdf_edit_text', { id: 'p', page: 1, find: 'Novmber', text: 'November' }, before, fixed), true, 'substring by find');
  assert.equal(confirmEdit('pdf_edit_text', { id: 'p', page: 1, find: 'Lease term starts Novmber 2026.', text: 'Lease term starts November 2026.' }, before, fixed), true, 'whole line by find');
  assert.equal(confirmEdit('pdf_edit_text', { id: 'p', page: 1, line: 0, text: 'Lease term starts November 2026.' }, before, fixed), true, 'whole line by number');
  // The line replaced by the single word: what the find/replace misreading produced before pdf_edit_text kept the rest.
  const clobbered = page(['November', 'Rent is 1850 per month.']);
  assert.equal(confirmEdit('pdf_edit_text', { id: 'p', page: 1, find: 'Novmber', text: 'November' }, before, clobbered), false);
  // A fix on the wrong line is the task's problem, not the tool's: run-evidence checks the old text is gone from the saved file.
});

test('editor read-backs are snapshots: an editor that mutates the state object it returned still proves a real change', async () => {
  const tool = (name, run) => ({ definition: { type: 'function', function: { name, description: name, parameters: { type: 'object' } } }, risk: 'read', run });
  // The held-out v2 video fixture returned { ...state } and pushed into the shared clips array on import.
  const state = { sequence: 'Main', clips: [] };
  const [, importTool] = withDocumentChecks([
    tool('video_state', async () => ({ data: { ...state } })),
    tool('video_import', async () => { state.clips.push({ name: 'intro.mp4' }); return { data: { imported: ['intro.mp4'] } }; })
  ]);
  assert.equal((await importTool.run({ paths: ['intro.mp4'] })).data.documentVerified, true);
});

test('an exact repeat of a proven edit that changes nothing does not cancel an earlier save', async () => {
  const tool = (name, run) => ({ definition: { type: 'function', function: { name, description: name, parameters: { type: 'object' } } }, risk: 'read', run });
  let heading = false;
  const tools = withDocumentChecks([
    tool('word_state', async () => ({ data: { text: 'Annual Overview', heading1: heading } })),
    tool('word_command', async args => { if (args.command === 'style.heading1') heading = true; return { data: { ok: true } }; })
  ]);
  const command = tools.find(t => t.definition.function.name === 'word_command');
  const first = (await command.run({ command: 'style.heading1', params: {} })).data;
  assert.equal(first.documentVerified, true);
  const again = (await command.run({ command: 'style.heading1', params: {} })).data;
  assert.equal(again.documentVerified, false, 'a repeat proves nothing new');
  assert.equal(again.documentRepeat, true);
  // A different command that changes nothing is not a repeat: it stays an unproven edit.
  assert.equal((await command.run({ command: 'style.heading2', params: {} })).data.documentRepeat, undefined);

  const { RunEvidence } = await import('./run-evidence.mjs');
  const evidence = new RunEvidence('In Margin Word, apply Heading 1 and save overview.docx.', {});
  evidence.observe('word_command', { command: 'style.heading1', params: {} }, { ok: true, documentVerified: true });
  evidence.observe('word_save', { name: 'overview' }, { ok: true, documentVerified: true, receipt: { path: 'C:/x/overview.docx', sha256: 'a'.repeat(64) } });
  evidence.observe('word_command', { command: 'style.heading1', params: {} }, { ok: true, documentVerified: false, documentRepeat: true });
  assert.equal((await evidence.assess('Applied Heading 1 and saved overview.docx.')).outcome, 'verified');
  evidence.observe('word_command', { command: 'text.insert', params: { text: 'more' } }, { ok: true, documentVerified: false });
  assert.notEqual((await evidence.assess('Applied Heading 1 and saved overview.docx.')).outcome, 'verified', 'a real unproven edit after the save still cancels it');
});

test('word file.new on an already blank document is proven by the blank editor', () => {
  const blank = { text: '' };
  assert.equal(confirmEdit('word_command', { command: 'file.new' }, blank, { text: '' }), true);
  assert.equal(confirmEdit('word_command', { command: 'file.new' }, { text: 'Draft' }, { text: '' }), true);
  assert.equal(confirmEdit('word_command', { command: 'file.new' }, blank, { text: 'Left over' }), false);
  assert.equal(confirmEdit('word_command', { command: 'file.new' }, blank, null), false);
});

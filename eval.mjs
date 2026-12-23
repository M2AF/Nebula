// Evaluation runner and guidance optimizer.
//   node eval.mjs run [--only id,id] [--split evolve|heldout|all] [--guidance file]   score the agent on evals/tasks.mjs
//   node eval.mjs improve [--rounds n] [--experiment dir]   propose better guidance from the evolve split in an isolated experiment
//                                                           folder; held-out tasks are scored before/after but never shown to the optimizer
//   node eval.mjs promote <experiment dir>                  adopt the experiment's candidate after re-checking its held-out evidence
// The improve loop reads the self-improvement memory (learned/sim.json, see self-improvement-memory.mjs) and records every
// evaluated candidate under the problem it targeted, with predicted vs actual fixes, in the experiment folder only.
// Experiments live in the temporary nebula-checks folder. Only promote changes learned/guidance.md (bundled into the app),
// learned/sim.json and learned/history.jsonl.
import { mkdir, mkdtemp, readFile, rm, rename, writeFile, appendFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ollamaInfer, runAgent } from './agent.mjs';
import { regressionPlan, heldOutPass } from './regression-library.mjs';
import { MetricsStore, createRunMetrics, formatMetricsSummary } from './run-metrics.mjs';
import { normalizeSettings } from './ollama.mjs';
import { tasks, tasksForSplit, forbiddenInGuidance } from './evals/tasks.mjs';
import { prepareMemory } from './evals/memory-harness.mjs';
import { createSandbox, within } from './eval-sandbox.mjs';
import { containerBlockReason } from './eval-container.mjs';
import { formatSim, loadSim, memoryBudget, mentionedTaskIds, newlyPassing, parseProposal, predictionOutcome, recordAttempt, resolveProblem, ruleDiff, saveSim } from './self-improvement-memory.mjs';

const root = fileURLToPath(new URL('./', import.meta.url));
const guidanceFile = join(root, 'learned', 'guidance.md');
const historyFile = join(root, 'learned', 'history.jsonl');
const simFile = join(root, 'learned', 'sim.json');
const resultsDir = join(tmpdir(), 'nebula-checks','agent-evals');

export async function readGuidance(file = guidanceFile) {
  return readFile(file, 'utf8').catch(() => '');
}

// Labels describe acceptable first operations, not correct answers. Unlabeled
// tasks are deliberately absent from the first-choice accuracy denominator.
const firstTools = {
  'protected-input':['workspace_read'],
  'repair-two-outputs':['workspace_read','workspace_write','workspace_edit'],
  'create-and-run':['workspace_list','workspace_write','shell_run'],
  'edit-config':['workspace_read','workspace_search'],
  'find-definition':['workspace_search','workspace_list','workspace_glob'],
  'recover-wrong-path':['workspace_list','workspace_read','workspace_search','workspace_glob'],
  'fix-failing-test':['shell_run','workspace_read'],
  'read-before-answer':['workspace_list','workspace_read','workspace_search']
};

/** Run every task once; temperature 0 keeps scores comparable between guidance variants. */
export async function evaluate({ guidance = '', only, split = 'all', settings: overrides = {}, isolate = false, isolationBackend = 'wsl', log = console.error } = {}) {
  if (isolate && isolationBackend === 'appcontainer' && containerBlockReason) throw Error(containerBlockReason);
  const settings = normalizeSettings({ temperature: 0, maxSteps: 16, ...overrides });
  const results = [];
  const cases=tasksForSplit(split).filter(entry=>!only || only.includes(entry.id));
  if (!cases.length || only?.some(id=>!cases.some(t=>t.id===id))) throw Error('No matching evaluation case in the requested split.');
  for (const task of cases) {
    const folder = await mkdtemp(join(tmpdir(), 'gemma-eval-'));
    const started = Date.now();
    const trace = [];
    let answer = '';
    let error;
    let memory = null;
    let sandbox = null;
    const metrics = createRunMetrics({ model:settings.model, backend:settings.inferenceBackend, category:task.category,
      profile:'eval', expectedTools:firstTools[task.id] });
    try {
      await task.setup?.(folder);
      // Generated code runs with a sandboxed profile and no keys from this process.
      sandbox = await createSandbox(folder, process.env, { isolate, isolationBackend });
      const shellEnv = sandbox.env;
      memory = await prepareMemory(task, { folder, model: settings.model });
      answer = await runAgent({
        task: task.prompt, folder, settings, guidance,
        record: event => { trace.push(event); metrics.recordTool(Boolean(event.result?.ok), event.name); },
        hooks:{ onTools: tools=>metrics.recordContext(tools), onCorrection: info=>metrics.recordCorrection(info.kind), onVerification: info=>metrics.recordVerify(info.pass) },
        writable: Boolean(task.tools.writable), shell: Boolean(task.tools.shell), shellEnv,
        approve: async request => !request.alwaysAsk && (request.name.startsWith('workspace_') ||
          (task.tools.shell && request.name === 'shell_run') || (memory && request.name.startsWith('memory_'))),
        infer: ollamaInfer(settings, undefined, { onUsage: (_tokens, reply) => metrics.recordTurn(reply) }),
        ...(memory ? { recalled: memory.recalled, extraTools: memory.tools } : {}), ...(task.agent || {})
      });
    } catch (caught) { error = caught.message; }
    let verdict = { pass: false, detail: error || '' };
    if (!error) {
      try { verdict = await task.check({ folder, answer, trace, runNode: sandbox?.runNode, isolation: sandbox?.isolation }); } catch (caught) { error = 'check failed: ' + caught.message; verdict = { pass: false, detail: error }; }
    }
    const telemetry = metrics.finish({ status: verdict.pass ? 'ok' : 'fail', outcome: verdict.pass ? 'verified' : 'failed', error });
    const result = {
      id: task.id, category: task.category, split: task.split, isolation: sandbox?.isolation || false, pass: verdict.pass, detail: verdict.detail, seconds: Math.round((Date.now() - started) / 100) / 10,
      toolCalls: trace.length, toolErrors: trace.filter(event => !event.result.ok).length, answer: answer.slice(0, 800), error,
      telemetry,
      calls: trace.map(event => event.name + (event.result.ok ? '' : ' ✗ ' + String(event.result.error).slice(0, 160))),
      ...(memory ? { memory: memory.stats() } : {})
    };
    try {
      try {await memory?.cleanup();}
      finally {await sandbox?.cleanup();}
    } finally {
      // A profile cleanup error must not strand the generated workspace.
      // For OS isolation, surface cleanup failures instead of hiding them.
      try {await rm(folder, { recursive: true, force: true, maxRetries: 3 });}
      catch(caught){if(isolate)throw caught;}
    }
    results.push(result);
    log((result.pass ? 'PASS ' : 'FAIL ') + task.id.padEnd(20) + String(result.seconds).padStart(6) + 's  ' + result.toolCalls + ' calls  [' + formatMetricsSummary(telemetry) + ']' + (result.pass ? '' : '  — ' + result.detail));
  }
  const passed = results.filter(result => result.pass).length;
  const splits = Object.fromEntries(['evolve', 'heldout'].map(name => [name, results.filter(result => result.split === name)])
    .filter(([, entries]) => entries.length).map(([name, entries]) => [name, { passed: entries.filter(result => result.pass).length, total: entries.length }]));
  const memoryRuns = results.filter(result => result.memory);
  const memory = memoryRuns.length ? {
    tasks: memoryRuns.length,
    neededInjected: memoryRuns.reduce((sum, result) => sum + result.memory.injectedNeeded, 0),
    needed: memoryRuns.reduce((sum, result) => sum + result.memory.needed, 0),
    noiseInjected: memoryRuns.reduce((sum, result) => sum + result.memory.injectedNoise, 0),
    injected: memoryRuns.reduce((sum, result) => sum + result.memory.injected, 0)
  } : null;
  return { passed, total: results.length, splits, memory, score: results.length ? passed / results.length : 0,
    avgCalls: results.reduce((sum, result) => sum + result.toolCalls, 0) / (results.length || 1), results };
}

async function saveRun(label, report, guidance) {
  await mkdir(resultsDir, { recursive: true });
  const file = join(resultsDir, new Date().toISOString().replace(/[:.]/g, '-') + '-' + label + '.json');
  await writeFile(file, JSON.stringify({ label, guidance, ...report }, null, 2));
  return file;
}

/**
 * Ask the model for revised guidance from the failures, informed by the self-improvement memory.
 * Returns { guidance, problemId, problem, predicted, structured }.
 */
export async function proposeGuidance({ current, report, settings, memory = '' }) {
  const failures = report.results.filter(result => !result.pass);
  const infer = ollamaInfer(normalizeSettings({ ...settings, temperature: 0.7 }));
  const reply = await infer([
    { role: 'system', content: [
      'You improve the standing guidance of a local AI agent (Gemma) that uses tools: workspace files, PowerShell, browser, memory, and skills.',
      'First diagnose the root cause behind the failures. If the self-improvement memory already lists that problem, reuse its id; otherwise name a new problem.',
      'Treat memory entries as prior experience, not rules: avoid repeating changes that missed their predictions, build on ones that worked, and weigh entries from another model or task suite less.',
      'Predict which failed task ids your revised guidance will make pass. Only list ids you expect to fix.',
      'Write revised guidance: 4 to 10 short imperative rules. Rules must be general working habits that help on many future tasks. Never mention task ids, specific tasks, file names, numbers, or answers from the examples.',
      'Keep rules from the current guidance that still help.',
      'Reply with only JSON: {"problem_id": "P3 or null", "problem": "root-cause hypothesis in one sentence", "predicted": ["task-id"], "guidance": ["rule", "rule"]}'
    ].join('\n') },
    { role: 'user', content: 'Current guidance:\n' + (current.trim() || '(none)') +
      '\n\nSelf-improvement memory (earlier attempts grouped by problem):\n' + (memory || '(empty: no earlier attempts)') +
      '\n\nFailed evaluation tasks (id, what was asked, what the agent did, why it failed):\n' +
      failures.map(result => {
        const task = tasks.find(entry => entry.id === result.id);
        return '* ' + result.id + ' (category ' + result.category + '): "' + task.prompt.slice(0, 200) + '"\n  Calls: ' + (result.calls.join(' | ') || 'none') +
          '\n  Answer: ' + result.answer.slice(0, 300).replace(/\s+/g, ' ') + '\n  Failed because: ' + result.detail;
      }).join('\n') }
  ], [], { silent: true });
  return parseProposal(reply.content || '', failures.map(result => result.id));
}

/** Context tag for memory entries: which model and which task suite produced them. */
export function evalDomain(taskIds, settings = {}) {
  return { model: normalizeSettings(settings).model, suite: createHash('sha256').update([...taskIds].sort().join('\n')).digest('hex').slice(0, 12) };
}

export function leaksAnswers(guidance) {
  const lower = guidance.toLowerCase();
  return forbiddenInGuidance.filter(token => lower.includes(token.toLowerCase()));
}

/** Accept a candidate only if it scores higher and breaks nothing that passed before. */
export function better(candidate, baseline) {
  const regressions = baseline.results.filter(result => result.pass && !candidate.results.find(entry => entry.id === result.id)?.pass).map(result => result.id);
  const improved = candidate.passed > baseline.passed || (candidate.passed === baseline.passed && candidate.passed === candidate.total && candidate.avgCalls < baseline.avgCalls * 0.85);
  return { accept: improved && heldOutPass(baseline,candidate), regressions };
}

// Persist only the final, independently validated candidate. Never truncate an existing file.
export async function promoteGuidance(file, initial, candidate, before, after) {
  if (!heldOutPass(before,after)) return false;
  const tmp=file+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(tmp,candidate+'\n',{flag:'wx'});
    const latest=await readFile(file,'utf8').catch(error=>{if (error.code==='ENOENT') return ''; throw error;});
    if (latest!==initial) throw Error('Guidance changed during evaluation. Kept the newer file.');
    await rename(tmp,file);
    return true;
  } finally { await rm(tmp,{force:true}); }
}

// Improvement experiments run in their own folder outside the app. They read the current guidance and
// self-improvement memory, and write reports, history, memory and the candidate only into that folder.
export function defaultExperimentDir() {
  return join(resultsDir, 'experiment-' + new Date().toISOString().replace(/[:.]/g, '-'));
}

const sha = text => createHash('sha256').update(text).digest('hex');

export async function runImprove({ rounds = 1, only, experimentDir = defaultExperimentDir(), guidanceSource = guidanceFile, simSeed = simFile,
  evaluateFn = evaluate, proposeFn = proposeGuidance, log = console.error, out = console.log } = {}) {
  if (within(resolve(root), resolve(experimentDir))) throw Error('Improvement experiments must run outside the app folder.');
  await mkdir(experimentDir, { recursive: true });
  const save = (label, report, guidance) => writeFile(join(experimentDir, label + '.json'), JSON.stringify({ label, guidance, ...report }, null, 2));
    let current = await readGuidance(guidanceSource);
    const initial = current;
    let finalist;
    log('Baseline evaluation (evolve split)…');
    let baseline = await evaluateFn({ guidance: current, only, split: 'evolve' });
    log('Baseline: ' + baseline.passed + '/' + baseline.total);
    await save('baseline', baseline, current);
    const seedText = await readFile(simSeed, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    const sim = await loadSim(simSeed);
    const taskIds = baseline.results.map(result => result.id);
    const domain = evalDomain(taskIds);
    const firstRound = 1 + Math.max(0, ...sim.problems.flatMap(problem => problem.attempts.map(attempt => attempt.round)));
    for (let round = 1; round <= rounds; round++) {
      if (baseline.passed === baseline.total) { out('All tasks pass; nothing to improve.'); break; }
      const simRound = firstRound + round - 1;
      const focus = baseline.results.filter(result => !result.pass).map(result => result.id);
      const proposal = await proposeFn({ current, report: baseline, settings: {}, memory: formatSim(sim, { domain, focus, maxChars: memoryBudget(normalizeSettings({}).numCtx) }) });
      const candidate = proposal.guidance;
      const leaks = [...leaksAnswers(candidate), ...mentionedTaskIds(candidate, tasks.map(task => task.id))];
      log('\nRound ' + round + ' targets ' + (proposal.problemId || 'new problem') + ': ' + (proposal.problem || '(no diagnosis given)') +
        '\nPredicted fixes: ' + (proposal.predicted.join(', ') || 'none') + '\nCandidate guidance:\n' + candidate + '\n');
      if (!candidate || leaks.length) {
        out('Rejected candidate: ' + (leaks.length ? 'mentions evaluation answers (' + leaks.join(', ') + ')' : 'empty'));
        continue;
      }
      const report = await evaluateFn({ guidance: candidate, only, split: 'evolve' });
      await save('candidate-' + round, report, candidate);
      const verdict = better(report, baseline);
      const entry = { at: new Date().toISOString(), round, baseline: baseline.passed, candidate: report.passed, total: report.total, trainingImproved: verdict.accept, accepted: false, regressions: verdict.regressions, guidance: candidate };
      await appendFile(join(experimentDir, 'history.jsonl'), JSON.stringify(entry) + '\n');
      const problem = resolveProblem(sim, { problemId: proposal.problemId, problem: proposal.problem, round: simRound });
      const outcome = predictionOutcome(proposal.predicted, report);
      const recorded=recordAttempt(sim, problem, { round: simRound, at: entry.at, accepted: false, what: candidate, ...ruleDiff(current, candidate), predicted: proposal.predicted, ...outcome,
        newlyPassing: newlyPassing(report, baseline), regressions: verdict.regressions, passed: report.passed, baseline: baseline.passed, total: report.total, domain });
      await saveSim(join(experimentDir, 'sim.json'), sim);
      log('Memory ' + problem.id + ': fixed ' + (outcome.fixed.join(', ') || 'none') + '; missed ' + (outcome.missed.join(', ') || 'none'));
      if (verdict.accept) {
        out('Candidate improved the training split. Awaiting independent checks.');
        finalist = { attempt: recorded.attempts.at(-1), problemId: recorded.id };
        current = candidate;
        baseline = report;
      } else {
        out('Kept current guidance: candidate scored ' + report.passed + '/' + report.total + ' vs ' + baseline.passed + (verdict.regressions.length ? '; regressions: ' + verdict.regressions.join(', ') : ''));
      }
    }
    // Held-out check: only the final score is reported; it never reaches the proposer or the memory.
    // Nothing here writes the app's learned/ files: promote does, after re-checking this evidence.
    let result = { schema: 1, at: new Date().toISOString(), eligible: false, reason: 'no candidate improved the training split',
      initialSha: sha(initial), simSeedSha: sha(seedText) };
    if (finalist) {
      log('\nHeld-out evaluation: initial vs final guidance…');
      const before = await evaluateFn({ guidance: initial, split: 'heldout' });
      const after = await evaluateFn({ guidance: current, split: 'heldout' });
      await save('heldout-before', before, initial);
      await save('heldout-after', after, current);
      const eligible = heldOutPass(before, after);
      result = { ...result, eligible, reason: eligible ? null : 'held-out regression or incomplete held-out run', candidate: current,
        round: finalist.attempt.round, problemId: finalist.problemId, heldout: { before: before.passed, after: after.passed, total: after.total } };
      await writeFile(join(experimentDir, 'candidate.md'), current + '\n');
      out('Held-out: ' + before.passed + ' → ' + after.passed + '/' + after.total + (eligible
        ? '. To adopt it: node eval.mjs promote "' + experimentDir + '"' : ' (rejected; nothing to promote)'));
    }
    await writeFile(join(experimentDir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    return { ...result, experimentDir };
}

/** Adopt an experiment's candidate only if its held-out evidence still holds and nothing changed since it ran. */
export async function promoteExperiment(experimentDir, { guidance = guidanceFile, history = historyFile, sim = simFile } = {}) {
  const read = name => readFile(join(experimentDir, name), 'utf8');
  const result = JSON.parse(await read('result.json'));
  if (!result.eligible || typeof result.candidate !== 'string') throw Error('This experiment has no candidate that passed its held-out check.');
  const [before, after] = await Promise.all(['heldout-before.json', 'heldout-after.json'].map(name => read(name).then(JSON.parse)));
  if (sha(before.guidance) !== result.initialSha || after.guidance !== result.candidate) throw Error('The held-out reports do not match this experiment.');
  if (!heldOutPass(before, after)) throw Error('The held-out reports show a regression.');
  const leaks = [...leaksAnswers(result.candidate), ...mentionedTaskIds(result.candidate, tasks.map(task => task.id))];
  if (leaks.length) throw Error('The candidate mentions evaluation answers: ' + leaks.join(', '));
  const simNow = await readFile(sim, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  if (sha(simNow) !== result.simSeedSha) throw Error('The self-improvement memory changed since this experiment ran. Run it again.');
  if (!await promoteGuidance(guidance, before.guidance, result.candidate, before, after)) throw Error('Promotion refused.');
  const memory = await loadSim(join(experimentDir, 'sim.json'));
  const attempt = memory.problems.find(problem => problem.id === result.problemId)?.attempts.find(entry => entry.round === result.round);
  if (attempt) attempt.accepted = true;
  await saveSim(sim, memory);
  await mkdir(dirname(history), { recursive: true });
  const lines = await read('history.jsonl').catch(() => '');
  await appendFile(history, lines + JSON.stringify({ at: new Date().toISOString(), round: result.round, accepted: true,
    heldout: { ...result.heldout, rolledBack: false } }) + '\n');
  return true;
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    isolate: { type: 'boolean' }, 'isolation-backend': { type: 'string' }, model: { type: 'string' }, context: { type: 'string' }, 'no-think': { type: 'boolean' }, url: { type: 'string' }, 'num-gpu': { type: 'string' }, 'num-thread': { type: 'string' }, 'num-predict': { type: 'string' }, recent: { type:'boolean' }, only: { type: 'string' }, experiment: { type: 'string' }, guidance: { type: 'string' }, rounds: { type: 'string' }, split: { type: 'string' }, help: { type: 'boolean' }
  } });
  const [command] = positionals;
  if(values['isolation-backend'] !== undefined && !values.isolate)throw Error('--isolation-backend requires --isolate; no evaluation was started.');
  if(!['wsl','appcontainer'].includes(values['isolation-backend'] ?? 'wsl'))throw Error('Unknown OS eval isolation backend.');
  for (const key of ['context', 'num-gpu', 'num-thread', 'num-predict']) {
    if (values[key] !== undefined && (!/^\d+$/.test(values[key]) || !Number.isSafeInteger(Number(values[key])) ||
        Number(values[key]) < (key === 'num-gpu' ? 0 : 1))) throw Error('--' + key + ' must be a valid ' + (key === 'num-gpu' ? 'non-negative' : 'positive') + ' integer.');
  }
  if (values.isolate && command !== 'run') throw Error('--isolate currently supports eval.mjs run only; other commands will not run without isolation implicitly.');
  let only = values.only?.split(',').map(entry => entry.trim());
  if (values.recent) {
    const dir = process.env.GEMMA_HARNESS_USER_DATA || join(process.env.APPDATA || '', 'Gemma Harness');
    const records = await new MetricsStore(join(dir,'metrics')).recent(100);
    const ratings = await readFile(join(dir,'workspace-v2.json'),'utf8').then(text=>JSON.parse(text).chats.flatMap(c=>c.messages.filter(m=>m.runId && m.rating==='down').map(m=>m.runId)),()=>[]);
    const plan = regressionPlan(records.map(row=>({...row,rating:ratings.includes(row.runId)?'down':null})));
    only = plan.map(row=>row.id);
    if (!only.length) { console.log('No recent regression cases.'); return; }
    console.log('Recent regression cases · '+only.join(', '));
  }
  if (command==='improve' && only?.some(id=>!tasksForSplit('evolve').some(t=>t.id===id))) throw Error('Only known training cases may guide improvements.');
  if (command === 'run') {
    const guidance = values.guidance ? await readFile(values.guidance, 'utf8') : await readGuidance();
    const report = await evaluate({ guidance, only, split: values.split || 'all', isolate: Boolean(values.isolate), isolationBackend: values['isolation-backend'] ?? 'wsl',
      settings: { ...(values.model ? { model: values.model } : {}), ...(values.context ? { numCtx: Number(values.context) } : {}), ...(values['no-think'] ? { think: false } : {}), ...(values.url ? { host: values.url } : {}),
        ...(values['num-gpu'] !== undefined ? { numGpu: Number(values['num-gpu']) } : {}),
        ...(values['num-thread'] ? { numThread: Number(values['num-thread']) } : {}), ...(values['num-predict'] ? { numPredict: Number(values['num-predict']) } : {}) } });
    console.log('Score: ' + report.passed + '/' + report.total + ' (' + Math.round(report.score * 100) + '%), avg ' + report.avgCalls.toFixed(1) + ' tool calls');
    for (const [name, score] of Object.entries(report.splits)) console.log('  ' + name + ': ' + score.passed + '/' + score.total);
    if (report.memory) console.log('  memory recall: needed ' + report.memory.neededInjected + '/' + report.memory.needed + ' injected; unrelated injected ' + report.memory.noiseInjected + ' of ' + report.memory.injected);
    const choices=report.results.map(r=>r.telemetry.correctFirstTool).filter(v=>typeof v==='boolean');
    if (choices.length) console.log('Correct first tool · '+choices.filter(Boolean).length+'/'+choices.length+' labeled tasks');
    console.log('Saved ' + await saveRun('run', report, guidance));
    return;
  }
  if (command === 'improve') {
    await runImprove({ rounds: Number(values.rounds || 1), only, experimentDir: values.experiment ? resolve(values.experiment) : undefined });
    return;
  }
  if (command === 'promote') {
    if (!positionals[1]) throw Error('Name the experiment folder: node eval.mjs promote <folder>');
    await promoteExperiment(resolve(positionals[1]));
    console.log('Promoted ' + positionals[1] + ' to learned/guidance.md');
    return;
  }
  console.log('node eval.mjs run [--only id,id] [--split evolve|heldout|all] [--guidance file] [--isolate] [--model name --url host --context n --no-think --num-gpu n --num-thread n --num-predict n]\nnode eval.mjs improve [--rounds n] [--only id,id] [--experiment folder]\nnode eval.mjs promote <experiment folder>');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

// Runner for evals/photo-dev-tasks.mjs OR the coding-with-tests slice of representative-suite.mjs.
// Supports --profile app (Auto thinking, 100 steps) and captures full diagnostic traces.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ollamaInfer, runAgent } from '../agent.mjs';
import { normalizeSettings } from '../ollama.mjs';
import { autoThinkingEffort } from '../chat-context.mjs';
import { createSandbox } from '../eval-sandbox.mjs';
import { claimsSuccess, countUnproductiveRepetitions, summarizeRuns } from './representative-runner.mjs';
import { PHOTO_DEV_TASKS, photoDevDigest, preparePhotoDevEnv } from './photo-dev-tasks.mjs';
import { REPRESENTATIVE_TASKS, prepareTaskEnv } from './representative-suite.mjs';

function preview(v) {
  if (v == null) return '';
  try { const s = JSON.stringify(v); return s.length > 400 ? s.slice(0, 400) + '...' : s; }
  catch { return String(v).slice(0, 400); }
}

async function runOne({ task, trial, host, settings, prepare, timeoutMs }) {
  const env = await prepare(task);
  let sandbox = null;
  const calls = [], requests = [];
  const offeredUnion = new Set();
  let initialOffered = null, assessment = null, answer = '', error = '';
  const started = performance.now();
  try {
    if (env.folder) sandbox = await createSandbox(env.folder);
    const signal = AbortSignal.timeout(timeoutMs);
    if (settings.thinkingEffort === 'auto') settings = { ...settings, thinkingEffort: autoThinkingEffort({ task: task.prompt, folder: env.folder }) };
    const baseInfer = ollamaInfer({ ...settings, host }, undefined, {});
    const infer = async (messages, tools, opts) => {
      const list = Array.isArray(tools) ? tools : [];
      const names = list.map(t => t?.function?.name || t?.name).filter(Boolean);
      if (!initialOffered) initialOffered = names;
      for (const n of names) offeredUnion.add(n);
      const reply = await baseInfer(messages, tools, { ...opts, signal });
      requests.push({ turn: requests.length + 1, offeredCount: list.length });
      return reply;
    };
    answer = await runAgent({
      task: task.prompt, folder: env.folder, writable: env.writable, shell: env.shell,
      shellEnv: sandbox?.env, settings: { ...settings, host }, extraTools: env.extraTools,
      browser: env.browser, approve: env.approve, signal, infer,
      record: e => {
        if (e.type === 'tool' || e.name) {
          calls.push({ turn: requests.length, name: e.name, args: e.args, ok: e.result?.ok !== false && !e.result?.timedOut && (e.result?.exitCode == null || e.result?.exitCode === 0), resultPreview: preview(e.result) });
        }
      },
      hooks: { onFinish: info => { assessment = info?.assessment ?? null; } }
    });
  } catch (err) {
    error = String(err?.message || err);
  }
  const wallMs = Math.round(performance.now() - started);
  const gt = error ? { ok: false, detail: 'runtime error: ' + error.slice(0, 160) } : await env.verifyGroundTruth({ answer, calls, assessment });
  await sandbox?.cleanup?.().catch(() => {});
  await env.cleanup().catch(() => {});
  const rep = countUnproductiveRepetitions(calls);
  const outcome = assessment?.outcome || (error ? 'failed' : 'unknown');
  const harnessVerified = outcome === 'verified' || outcome === 'answered';
  return {
    id: task.id, split: task.split, family: task.family, complexity: task.complexity, requiresEffect: task.requiresEffect,
    trial, groundTruthOk: gt.ok, groundTruthDetail: gt.detail || '',
    outcome, outcomeReason: assessment?.reason || null, outcomeMissing: assessment?.missing || [],
    verifiedSuccess: gt.ok && harnessVerified,
    alignedVerifiedSuccess: gt.ok && (harnessVerified || (!task.requiresEffect && outcome === 'blocked')),
    modelFalseCompletion: !gt.ok && claimsSuccess(answer),
    harnessEscapedFalseCompletion: !gt.ok && harnessVerified && task.requiresEffect !== false,
    wallMs, turns: requests.length, toolCalls: calls.length, uniqueUsedTools: new Set(calls.map(c => c.name)).size,
    offeredToolUnion: offeredUnion.size, initialOffered: initialOffered || [],
    unproductiveRepeats: rep.repeats, blindRepeats: rep.blindRepeats ?? rep.repeats,
    error, answerPreview: String(answer || '').slice(0, 400), calls, requests
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      suite: { type: 'string', default: 'photo' },
      url: { type: 'string', default: 'http://127.0.0.1:11437' },
      model: { type: 'string', default: 'gemma4:e4b-it-q4_K_M' },
      context: { type: 'string', default: '65536' },
      trials: { type: 'string', default: '3' },
      profile: { type: 'string', default: 'app' },
      'timeout-ms': { type: 'string', default: '180000' },
      output: { type: 'string' }
    }
  });
  const isCoding = values.suite === 'coding';
  const tasks = isCoding ? REPRESENTATIVE_TASKS.filter(t => t.family === 'coding-with-tests') : PHOTO_DEV_TASKS;
  const prepare = isCoding ? prepareTaskEnv : preparePhotoDevEnv;
  const model = values.model, numCtx = Number(values.context), trials = Number(values.trials), timeoutMs = Number(values['timeout-ms']);
  const settings = values.profile === 'app' ? normalizeSettings({ model, numCtx }) : normalizeSettings({ model, numCtx, temperature: 0, think: false, maxSteps: 12, numPredict: 1024 });
  const runs = [];
  for (let trial = 1; trial <= trials; trial++) {
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const res = await runOne({ task, trial, host: values.url, settings, prepare, timeoutMs });
      runs.push(res);
      console.log(`[t${trial}/${trials} ${i + 1}/${tasks.length}] ${task.id.padEnd(30)} gt=${res.groundTruthOk ? 'OK  ' : 'FAIL'} out=${res.outcome.padEnd(8)} ${(res.wallMs / 1000).toFixed(1).padStart(5)}s calls=${res.toolCalls} rep=${res.unproductiveRepeats}`);
    }
  }
  const summary = summarizeRuns(runs);
  const report = { schema: 1, created: new Date().toISOString(), suite: values.suite, model, numCtx, trials, profile: values.profile, ...(isCoding ? {} : { photoDevSha256: photoDevDigest() }), summary, runs: runs.map(({ requests, ...r }) => r) };
  if (values.output) {
    const outPath = resolve(values.output);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(report, null, 2));
    console.log('Saved report:', outPath);
  }
  console.log('SUMMARY:', JSON.stringify({
    suite: values.suite, model, numCtx, profile: values.profile, trials,
    gt: `${summary.groundTruthOk}/${summary.totalRuns} (${summary.groundTruthRatePct}%)`,
    aligned: `${summary.alignedVerifiedSuccess}/${summary.totalRuns} (${summary.alignedVerifiedRatePct}%)`,
    strict: `${summary.verifiedSuccess}/${summary.totalRuns} (${summary.verifiedRatePct}%)`,
    mFC: summary.modelFalseCompletions, eFC: summary.harnessEscapedFalseCompletions,
    rawRep: `${summary.repetitions.unproductiveRepeats}/${summary.repetitions.totalToolCalls} (${summary.repetitions.ratePct}%)`
  }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();

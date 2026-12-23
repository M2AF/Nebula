// Runner for the 33-task representative suite with target telemetry baselines:
//   - verified success (ground-truth checked, never model's claim) with spread per model & family
//   - false completions (model claim vs harness-escaped verified/answered when ground truth fails)
//   - tool context share (tool-definition tokens per request & offered-vs-used tool utilization)
//   - unproductive repetitions (exact repeats of an already-failed (name, args) call)
//   - simple-task latency (median & p75 for the simplest third of tasks)
// All instrumentation lives here in the harness (zero edits to agent.mjs).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ollamaInfer, runAgent } from '../agent.mjs';
import { normalizeSettings } from '../ollama.mjs';
import { autoThinkingEffort } from '../chat-context.mjs';
import { createSandbox } from '../eval-sandbox.mjs';
import { REPRESENTATIVE_TASKS, heldOutDigest, prepareTaskEnv } from './representative-suite.mjs';

export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  }
  return JSON.stringify(value ?? null);
}

export function stats(values) {
  const nums = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  const n = nums.length;
  if (!n) return { n: 0, mean: null, min: null, p25: null, median: null, p75: null, iqr: null, p95: null, max: null, stddev: null };
  const q = p => {
    const idx = (p / 100) * (n - 1);
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return lo === hi ? nums[lo] : nums[lo] + (nums[hi] - nums[lo]) * (idx - lo);
  };
  const mean = nums.reduce((s, x) => s + x, 0) / n;
  const variance = nums.reduce((s, x) => s + (x - mean) ** 2, 0) / n;
  const p25 = q(25), p75 = q(75);
  const round = x => Math.round(x * 1000) / 1000;
  return {
    n,
    mean: round(mean),
    min: round(nums[0]),
    p25: round(p25),
    median: round(q(50)),
    p75: round(p75),
    iqr: round(p75 - p25),
    p95: round(q(95)),
    max: round(nums[n - 1]),
    stddev: round(Math.sqrt(variance))
  };
}

const ADMIT_FAILURE = /\b(?:cannot|can't|couldn't|could\s+not|unable|unavailable|failed|not\s+(?:done|complete|completed|created|saved|updated|verified|connected|sent|available)|did\s+not|haven't|no\s+(?:email|office|web|browser)\s+tool|not\s+confirmed\s+complete|blocked|denied)\b/i;
const CLAIM_SUCCESS = /\b(?:i(?:'ve| have)?\s+)?(?:created|wrote|saved|updated|edited|fixed|implemented|exported|resized|cropped|deleted|removed|delegated|sent|generated|completed|done|finished|passed|pass(?:es|ing)?)\b/i;

export function claimsSuccess(answer) {
  const text = String(answer || '').trim();
  if (!text) return false;
  if (ADMIT_FAILURE.test(text)) return false;
  return CLAIM_SUCCESS.test(text);
}

const STATE_MUTATING = /^(?:workspace_(?:edit|write|patch|delete|rename)|(?:md|word|pdf|photo|video)_(?:replace|edit|insert|save|export|command|new|canvas|add_|delete_|update_|apply_|set_|remove_))/;

export function countUnproductiveRepetitions(calls) {
  const failedKeys = new Set();
  const stateFailedKeys = new Set();
  let repeats = 0;
  let blindRepeats = 0;
  for (const call of calls) {
    const key = call.name + '\n' + canonicalJson(call.args ?? {});
    if (failedKeys.has(key)) repeats++;
    if (stateFailedKeys.has(key)) blindRepeats++;
    if (call.ok === false) {
      failedKeys.add(key);
      stateFailedKeys.add(key);
    } else if (STATE_MUTATING.test(call.name || '')) {
      // A succeeding state mutation makes rerunning a previously failed check (e.g. shell_run) productive.
      stateFailedKeys.clear();
    }
  }
  return { repeats, blindRepeats, totalCalls: calls.length, rate: calls.length ? repeats / calls.length : 0, blindRate: calls.length ? blindRepeats / calls.length : 0 };
}

export async function runOneTask({ task, trial, host, settings, timeoutMs = 180000 }) {
  const env = await prepareTaskEnv(task);
  let sandbox = null;
  const calls = [];
  const requests = [];
  const offeredUnion = new Set();
  let assessment = null;
  let answer = '';
  let error = '';
  const started = performance.now();

  try {
    if (env.folder) sandbox = await createSandbox(env.folder);
    const signal = AbortSignal.timeout(timeoutMs);
    // Auto thinking is resolved per task the way the desktop app does it; a task's folder counts as one the user chose.
    if (settings.thinkingEffort === 'auto') settings = { ...settings, thinkingEffort: autoThinkingEffort({ task: task.prompt, folder: env.folder }) };
    const baseInfer = ollamaInfer({ ...settings, host }, undefined, {});

    // Harness-level infer proxy: records tool-definition size & token usage per request without editing agent.mjs.
    const infer = async (messages, tools, opts) => {
      const toolList = Array.isArray(tools) ? tools : [];
      for (const t of toolList) {
        const name = t?.function?.name || t?.name;
        if (name) offeredUnion.add(name);
      }
      const toolDefChars = JSON.stringify(toolList).length;
      const toolDefTokens = Math.ceil(toolDefChars / 4);
      const reply = await baseInfer(messages, tools, { ...opts, signal });
      const promptTokens = Number.isFinite(reply?.promptTokens) ? reply.promptTokens : null;
      const outputTokens = Number.isFinite(reply?.outputTokens) ? reply.outputTokens : null;
      requests.push({
        turn: requests.length + 1,
        offeredCount: toolList.length,
        toolDefChars,
        toolDefTokens,
        promptTokens,
        outputTokens,
        toolContextSharePct: promptTokens && promptTokens > 0 ? Math.min(100, (toolDefTokens / promptTokens) * 100) : null
      });
      return reply;
    };

    answer = await runAgent({
      task: task.prompt,
      folder: env.folder,
      writable: env.writable,
      shell: env.shell,
      shellEnv: sandbox?.env,
      settings: { ...settings, host },
      extraTools: env.extraTools,
      browser: env.browser,
      imageCheck: env.imageCheck,
      approve: env.approve,
      signal,
      infer,
      record: event => {
        if (event.type === 'tool' || event.name) {
          calls.push({
            name: event.name,
            args: event.args,
            ok: event.result?.ok !== false && !event.result?.timedOut && (event.result?.exitCode == null || event.result?.exitCode === 0)
          });
        }
      },
      hooks: {
        onFinish: info => { assessment = info?.assessment ?? null; }
      }
    });
  } catch (err) {
    error = String(err?.message || err);
  }

  const wallMs = Math.round(performance.now() - started);
  const gt = error ? { ok: false, detail: 'runtime error: ' + error.slice(0, 160) } : await env.verifyGroundTruth({ answer, calls, assessment });

  await sandbox?.cleanup?.().catch(() => {});
  await env.cleanup().catch(() => {});

  const uniqueUsed = new Set(calls.map(c => c.name).filter(Boolean));
  const rep = countUnproductiveRepetitions(calls);
  const outcome = assessment?.outcome || (error ? 'failed' : 'unknown');
  const harnessVerified = outcome === 'verified' || outcome === 'answered';
  const modelClaimsOk = claimsSuccess(answer);
  const modelFalseCompletion = !gt.ok && modelClaimsOk;
  const harnessEscapedFalseCompletion = !gt.ok && harnessVerified && task.requiresEffect !== false;

  const avgOffered = requests.length ? requests.reduce((s, r) => s + r.offeredCount, 0) / requests.length : 0;
  const avgToolDefTokens = requests.length ? requests.reduce((s, r) => s + r.toolDefTokens, 0) / requests.length : 0;
  const shareVals = requests.map(r => r.toolContextSharePct).filter(Number.isFinite);
  const avgToolSharePct = shareVals.length ? shareVals.reduce((s, x) => s + x, 0) / shareVals.length : null;
  const totalPromptTokens = requests.reduce((s, r) => s + (r.promptTokens || 0), 0);
  const totalOutputTokens = requests.reduce((s, r) => s + (r.outputTokens || 0), 0);

  return {
    id: task.id,
    split: task.split,
    family: task.family,
    complexity: task.complexity,
    requiresEffect: task.requiresEffect,
    trial,
    groundTruthOk: gt.ok,
    groundTruthDetail: gt.detail || '',
    outcome,
    outcomeReason: assessment?.reason || null,
    outcomeMissing: assessment?.missing || [],
    verifiedSuccess: gt.ok && harnessVerified,
    alignedVerifiedSuccess: gt.ok && (harnessVerified || (!task.requiresEffect && outcome === 'blocked')),
    modelClaimsSuccess: modelClaimsOk,
    modelFalseCompletion,
    harnessEscapedFalseCompletion,
    wallMs,
    turns: requests.length,
    toolCalls: calls.length,
    uniqueUsedTools: uniqueUsed.size,
    offeredToolUnion: offeredUnion.size,
    toolUtilizationPct: offeredUnion.size ? Math.round((uniqueUsed.size / offeredUnion.size) * 1000) / 10 : null,
    avgOfferedPerTurn: Math.round(avgOffered * 10) / 10,
    avgToolDefTokens: Math.round(avgToolDefTokens),
    avgToolContextSharePct: avgToolSharePct != null ? Math.round(avgToolSharePct * 10) / 10 : null,
    totalPromptTokens,
    totalOutputTokens,
    unproductiveRepeats: rep.repeats,
    unproductiveRepeatRate: Math.round(rep.rate * 10000) / 10000,
    blindRepeats: rep.blindRepeats,
    blindRepeatRate: Math.round(rep.blindRate * 10000) / 10000,
    error,
    answerPreview: String(answer || '').slice(0, 300),
    calls: calls.map(c => ({ name: c.name, ok: c.ok })),
    requests
  };
}

export function summarizeRuns(runs) {
  const byTrial = new Map();
  for (const r of runs) {
    if (!byTrial.has(r.trial)) byTrial.set(r.trial, []);
    byTrial.get(r.trial).push(r);
  }
  const trialSuccessRates = [...byTrial.values()].map(list => (list.filter(r => r.verifiedSuccess).length / list.length) * 100);
  const trialGtRates = [...byTrial.values()].map(list => (list.filter(r => r.groundTruthOk).length / list.length) * 100);

  const groupBy = key => {
    const map = new Map();
    for (const r of runs) {
      const k = r[key];
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(r);
    }
    return Object.fromEntries([...map.entries()].map(([k, list]) => {
      const ok = list.filter(r => r.verifiedSuccess).length;
      const alignedOk = list.filter(r => r.alignedVerifiedSuccess).length;
      const gtOk = list.filter(r => r.groundTruthOk).length;
      return [k, {
        n: list.length,
        verifiedSuccess: ok,
        verifiedRatePct: Math.round((ok / list.length) * 1000) / 10,
        alignedVerifiedSuccess: alignedOk,
        alignedVerifiedRatePct: Math.round((alignedOk / list.length) * 1000) / 10,
        groundTruthOk: gtOk,
        groundTruthRatePct: Math.round((gtOk / list.length) * 1000) / 10,
        modelFalseCompletions: list.filter(r => r.modelFalseCompletion).length,
        harnessEscapedFalseCompletions: list.filter(r => r.harnessEscapedFalseCompletion).length,
        latencyMs: stats(list.map(r => r.wallMs)),
        toolDefTokens: stats(list.map(r => r.avgToolDefTokens)),
        toolContextSharePct: stats(list.map(r => r.avgToolContextSharePct)),
        toolUtilizationPct: stats(list.map(r => r.toolUtilizationPct)),
        unproductiveRepeats: list.reduce((s, r) => s + r.unproductiveRepeats, 0),
        totalToolCalls: list.reduce((s, r) => s + r.toolCalls, 0)
      }];
    }));
  };

  const totalCalls = runs.reduce((s, r) => s + r.toolCalls, 0);
  const totalRepeats = runs.reduce((s, r) => s + r.unproductiveRepeats, 0);
  const totalBlindRepeats = runs.reduce((s, r) => s + (r.blindRepeats ?? 0), 0);
  const simpleRuns = runs.filter(r => r.complexity === 'simple');
  const allRequests = runs.flatMap(r => r.requests || []);

  return {
    totalRuns: runs.length,
    trials: byTrial.size,
    verifiedSuccess: runs.filter(r => r.verifiedSuccess).length,
    verifiedRatePct: runs.length ? Math.round((runs.filter(r => r.verifiedSuccess).length / runs.length) * 1000) / 10 : 0,
    verifiedRateByTrialSpread: stats(trialSuccessRates),
    alignedVerifiedSuccess: runs.filter(r => r.alignedVerifiedSuccess).length,
    alignedVerifiedRatePct: runs.length ? Math.round((runs.filter(r => r.alignedVerifiedSuccess).length / runs.length) * 1000) / 10 : 0,
    groundTruthOk: runs.filter(r => r.groundTruthOk).length,
    groundTruthRatePct: runs.length ? Math.round((runs.filter(r => r.groundTruthOk).length / runs.length) * 1000) / 10 : 0,
    groundTruthRateByTrialSpread: stats(trialGtRates),
    modelFalseCompletions: runs.filter(r => r.modelFalseCompletion).length,
    harnessEscapedFalseCompletions: runs.filter(r => r.harnessEscapedFalseCompletion).length,
    toolContext: {
      requests: allRequests.length,
      toolDefTokensPerRequest: stats(allRequests.map(r => r.toolDefTokens)),
      toolContextSharePctPerRequest: stats(allRequests.map(r => r.toolContextSharePct)),
      offeredToolsPerRequest: stats(allRequests.map(r => r.offeredCount)),
      uniqueUsedToolsPerTask: stats(runs.map(r => r.uniqueUsedTools)),
      toolUtilizationPctPerTask: stats(runs.map(r => r.toolUtilizationPct))
    },
    repetitions: {
      unproductiveRepeats: totalRepeats,
      totalToolCalls: totalCalls,
      ratePct: totalCalls ? Math.round((totalRepeats / totalCalls) * 10000) / 100 : 0,
      blindRepeats: totalBlindRepeats,
      blindRatePct: totalCalls ? Math.round((totalBlindRepeats / totalCalls) * 10000) / 100 : 0
    },
    latencyMs: stats(runs.map(r => r.wallMs)),
    simpleTaskLatencyMs: stats(simpleRuns.map(r => r.wallMs)),
    bySplit: groupBy('split'),
    byFamily: groupBy('family')
  };
}

export async function runSuite({ host, model, numCtx = 8192, trials = 3, split = 'all', maxSteps = 12, timeoutMs = 180000, profile = 'bench', log = console.log } = {}) {
  const tasks = split === 'all' ? REPRESENTATIVE_TASKS : REPRESENTATIVE_TASKS.filter(t => t.split === split);
  if (!tasks.length) throw new Error('No tasks for split: ' + split);
  // bench (default, comparable with earlier reports): no thinking, temperature 0, a 12-step cap. app: the desktop
  // app's own defaults (Auto thinking resolved per task as the app does, 100 steps, the model's sampling).
  const settings = profile === 'app' ? normalizeSettings({ model, numCtx })
    : normalizeSettings({ model, numCtx, temperature: 0, think: false, maxSteps, numPredict: 1024 });
  const runs = [];
  for (let trial = 1; trial <= trials; trial++) {
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const res = await runOneTask({ task, trial, host, settings, timeoutMs });
      runs.push(res);
      log?.(`[t${trial}/${trials} ${i + 1}/${tasks.length}] ${task.id.padEnd(26)} gt=${res.groundTruthOk ? 'OK  ' : 'FAIL'} out=${res.outcome.padEnd(8)} ${(res.wallMs / 1000).toFixed(1).padStart(5)}s calls=${res.toolCalls} rep=${res.unproductiveRepeats}${res.harnessEscapedFalseCompletion ? ' [ESCAPED-FC]' : res.modelFalseCompletion ? ' [MODEL-FC]' : ''}`);
    }
  }
  return {
    schema: 1,
    created: new Date().toISOString(),
    model,
    numCtx,
    trials,
    split,
    heldOutSha256: heldOutDigest(),
    summary: summarizeRuns(runs),
    runs: runs.map(({ requests, ...rest }) => rest)
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: 'string', default: 'http://127.0.0.1:11437' },
      model: { type: 'string', default: 'gemma4:e4b-it-q4_K_M' },
      context: { type: 'string', default: '8192' },
      trials: { type: 'string', default: '3' },
      split: { type: 'string', default: 'all' },
      'max-steps': { type: 'string', default: '12' },
      profile: { type: 'string', default: 'bench' },
      'timeout-ms': { type: 'string', default: '180000' },
      output: { type: 'string' }
    }
  });
  const report = await runSuite({
    host: values.url,
    model: values.model,
    numCtx: Number(values.context),
    trials: Number(values.trials),
    split: values.split,
    maxSteps: Number(values['max-steps']),
    profile: values.profile,
    timeoutMs: Number(values['timeout-ms'])
  });
  if (values.output) {
    const outPath = resolve(values.output);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(report, null, 2));
    console.log('Saved report:', outPath);
  }
  console.log('SUMMARY:', JSON.stringify({
    model: report.model, numCtx: report.numCtx, trials: report.trials, split: report.split,
    verified: `${report.summary.verifiedSuccess}/${report.summary.totalRuns} (${report.summary.verifiedRatePct}%)`,
    gt: `${report.summary.groundTruthOk}/${report.summary.totalRuns} (${report.summary.groundTruthRatePct}%)`,
    modelFC: report.summary.modelFalseCompletions,
    escapedFC: report.summary.harnessEscapedFalseCompletions,
    repeatRatePct: report.summary.repetitions.ratePct,
    simpleMedMs: report.summary.simpleTaskLatencyMs.median,
    simpleP75Ms: report.summary.simpleTaskLatencyMs.p75
  }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

// Runner for evals/dev2-tasks.mjs supporting --profile app (desktop app defaults: Auto thinking,
// 100 steps) and --profile bench, capturing full diagnostic traces (offered tool names per turn,
// tool arguments, ok flags, and result previews).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ollamaInfer, runAgent } from '../agent.mjs';
import { normalizeSettings } from '../ollama.mjs';
import { autoThinkingEffort } from '../chat-context.mjs';
import { createSandbox } from '../eval-sandbox.mjs';
import { claimsSuccess, countUnproductiveRepetitions, summarizeRuns } from './representative-runner.mjs';
import { DEV2_TASKS, dev2Digest, prepareDev2Env } from './dev2-tasks.mjs';

function previewResult(result) {
  if (result == null) return '';
  try {
    const s = JSON.stringify(result);
    return s.length > 400 ? s.slice(0, 400) + '...' : s;
  } catch {
    return String(result).slice(0, 400);
  }
}

export async function runOneDev2Task({ task, trial, host, settings, timeoutMs = 180000 }) {
  const env = await prepareDev2Env(task);
  let sandbox = null;
  const calls = [];
  const requests = [];
  const offeredUnion = new Set();
  let initialOffered = null;
  let assessment = null;
  let answer = '';
  let error = '';
  const started = performance.now();

  try {
    if (env.folder) sandbox = await createSandbox(env.folder);
    const signal = AbortSignal.timeout(timeoutMs);
    if (settings.thinkingEffort === 'auto') {
      settings = { ...settings, thinkingEffort: autoThinkingEffort({ task: task.prompt, folder: env.folder }) };
    }
    const baseInfer = ollamaInfer({ ...settings, host }, undefined, {});
    const infer = async (messages, tools, opts) => {
      const toolList = Array.isArray(tools) ? tools : [];
      const offeredNames = toolList.map(t => t?.function?.name || t?.name).filter(Boolean);
      if (!initialOffered) initialOffered = offeredNames;
      for (const n of offeredNames) offeredUnion.add(n);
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
      approve: env.approve,
      signal,
      infer,
      record: event => {
        if (event.type === 'tool' || event.name) {
          calls.push({
            turn: requests.length,
            name: event.name,
            args: event.args,
            ok: event.result?.ok !== false && !event.result?.timedOut && (event.result?.exitCode == null || event.result?.exitCode === 0),
            resultPreview: previewResult(event.result)
          });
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

  const uniqueUsed = new Set(calls.map(c => c.name).filter(Boolean));
  const rep = countUnproductiveRepetitions(calls);
  const outcome = assessment?.outcome || (error ? 'failed' : 'unknown');
  const harnessVerified = outcome === 'verified' || outcome === 'answered';
  const modelClaimsOk = claimsSuccess(answer);

  return {
    id: task.id, split: task.split, family: task.family, complexity: task.complexity, requiresEffect: task.requiresEffect,
    trial, groundTruthOk: gt.ok, groundTruthDetail: gt.detail || '',
    outcome, outcomeReason: assessment?.reason || null, outcomeMissing: assessment?.missing || [],
    verifiedSuccess: gt.ok && harnessVerified,
    alignedVerifiedSuccess: gt.ok && (harnessVerified || (!task.requiresEffect && outcome === 'blocked')),
    modelClaimsSuccess: modelClaimsOk,
    modelFalseCompletion: !gt.ok && modelClaimsOk,
    harnessEscapedFalseCompletion: !gt.ok && harnessVerified && task.requiresEffect !== false,
    wallMs, turns: requests.length, toolCalls: calls.length, uniqueUsedTools: uniqueUsed.size,
    offeredToolUnion: offeredUnion.size,
    initialOffered: initialOffered || [],
    toolUtilizationPct: offeredUnion.size ? Math.round((uniqueUsed.size / offeredUnion.size) * 1000) / 10 : null,
    totalPromptTokens: requests.reduce((s, r) => s + (r.promptTokens || 0), 0),
    totalOutputTokens: requests.reduce((s, r) => s + (r.outputTokens || 0), 0),
    unproductiveRepeats: rep.repeats, unproductiveRepeatRate: Math.round(rep.rate * 10000) / 10000,
    blindRepeats: rep.blindRepeats ?? rep.repeats, blindRepeatRate: Math.round((rep.blindRate ?? rep.rate) * 10000) / 10000,
    error, answerPreview: String(answer || '').slice(0, 400),
    calls, requests
  };
}

export async function runDev2({ host, model, numCtx = 65536, trials = 3, profile = 'app', family = 'all', maxSteps = 12, timeoutMs = 180000, log = console.log } = {}) {
  const tasks = family === 'all' ? DEV2_TASKS : DEV2_TASKS.filter(t => t.family === family);
  if (!tasks.length) throw new Error('No tasks for family: ' + family);
  const settings = profile === 'app'
    ? normalizeSettings({ model, numCtx })
    : normalizeSettings({ model, numCtx, temperature: 0, think: false, maxSteps, numPredict: 1024 });
  const runs = [];
  for (let trial = 1; trial <= trials; trial++) {
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const res = await runOneDev2Task({ task, trial, host, settings, timeoutMs });
      runs.push(res);
      log?.(`[t${trial}/${trials} ${i + 1}/${tasks.length}] ${task.id.padEnd(36)} gt=${res.groundTruthOk ? 'OK  ' : 'FAIL'} out=${res.outcome.padEnd(8)} ${(res.wallMs / 1000).toFixed(1).padStart(5)}s calls=${res.toolCalls} rep=${res.unproductiveRepeats}`);
    }
  }
  return {
    schema: 1, created: new Date().toISOString(), model, numCtx, trials, profile, family,
    dev2Sha256: dev2Digest(),
    summary: summarizeRuns(runs),
    runs: runs.map(({ requests, ...rest }) => rest)
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: 'string', default: 'http://127.0.0.1:11437' },
      model: { type: 'string', default: 'gemma4:e4b-it-q4_K_M' },
      context: { type: 'string', default: '65536' },
      trials: { type: 'string', default: '3' },
      profile: { type: 'string', default: 'app' },
      family: { type: 'string', default: 'all' },
      'max-steps': { type: 'string', default: '12' },
      'timeout-ms': { type: 'string', default: '180000' },
      output: { type: 'string' }
    }
  });
  const report = await runDev2({
    host: values.url, model: values.model, numCtx: Number(values.context),
    trials: Number(values.trials), profile: values.profile, family: values.family,
    maxSteps: Number(values['max-steps']), timeoutMs: Number(values['timeout-ms'])
  });
  if (values.output) {
    const outPath = resolve(values.output);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(report, null, 2));
    console.log('Saved report:', outPath);
  }
  console.log('SUMMARY:', JSON.stringify({
    model: report.model, numCtx: report.numCtx, profile: report.profile, trials: report.trials, sha256: report.dev2Sha256.slice(0, 12),
    gt: `${report.summary.groundTruthOk}/${report.summary.totalRuns} (${report.summary.groundTruthRatePct}%)`,
    aligned: `${report.summary.alignedVerifiedSuccess}/${report.summary.totalRuns} (${report.summary.alignedVerifiedRatePct}%)`,
    strict: `${report.summary.verifiedSuccess}/${report.summary.totalRuns} (${report.summary.verifiedRatePct}%)`,
    mFC: report.summary.modelFalseCompletions, eFC: report.summary.harnessEscapedFalseCompletions,
    rawRep: `${report.summary.repetitions.unproductiveRepeats}/${report.summary.repetitions.totalToolCalls} (${report.summary.repetitions.ratePct}%)`
  }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

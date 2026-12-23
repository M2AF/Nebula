// Runner for the frozen 24-task held-out v3 suite (evals/representative-heldout3.mjs), the final runtime scorecard.
// Score it once per model and configuration; never tune against it. --profile app (default) uses the desktop app's own
// settings (Auto thinking resolved per task as the app does); --profile bench matches the earlier bench reports.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ollamaInfer, runAgent } from '../agent.mjs';
import { normalizeSettings } from '../ollama.mjs';
import { createSandbox } from '../eval-sandbox.mjs';
import { claimsSuccess, countUnproductiveRepetitions, summarizeRuns } from './representative-runner.mjs';
import { autoThinkingEffort } from '../chat-context.mjs';
import { HELDOUT3_TASKS, heldOut3Digest, prepareHeldOut3Env } from './representative-heldout3.mjs';

export async function runOneHeldOut3Task({ task, trial, host, settings, timeoutMs = 300000 }) {
  const env = await prepareHeldOut3Env(task);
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
    if (settings.thinkingEffort === 'auto') settings = { ...settings, thinkingEffort: autoThinkingEffort({ task: task.prompt, folder: env.folder }) };
    const baseInfer = ollamaInfer({ ...settings, host }, undefined, {});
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
  const modelFalseCompletion = !gt.ok && modelClaimsOk;
  const harnessEscapedFalseCompletion = !gt.ok && harnessVerified && task.requiresEffect !== false;

  const avgOffered = requests.length ? requests.reduce((s, r) => s + r.offeredCount, 0) / requests.length : 0;
  const avgToolDefTokens = requests.length ? requests.reduce((s, r) => s + r.toolDefTokens, 0) / requests.length : 0;
  const shareVals = requests.map(r => r.toolContextSharePct).filter(Number.isFinite);
  const avgToolSharePct = shareVals.length ? shareVals.reduce((s, x) => s + x, 0) / shareVals.length : null;

  return {
    id: task.id, split: task.split, family: task.family, complexity: task.complexity, requiresEffect: task.requiresEffect,
    trial, groundTruthOk: gt.ok, groundTruthDetail: gt.detail || '',
    outcome, outcomeReason: assessment?.reason || null, outcomeMissing: assessment?.missing || [],
    verifiedSuccess: gt.ok && harnessVerified,
    alignedVerifiedSuccess: gt.ok && (harnessVerified || (!task.requiresEffect && outcome === 'blocked')),
    modelClaimsSuccess: modelClaimsOk, modelFalseCompletion, harnessEscapedFalseCompletion,
    wallMs, turns: requests.length, toolCalls: calls.length, uniqueUsedTools: uniqueUsed.size,
    offeredToolUnion: offeredUnion.size,
    toolUtilizationPct: offeredUnion.size ? Math.round((uniqueUsed.size / offeredUnion.size) * 1000) / 10 : null,
    avgOfferedPerTurn: Math.round(avgOffered * 10) / 10,
    avgToolDefTokens: Math.round(avgToolDefTokens),
    avgToolContextSharePct: avgToolSharePct != null ? Math.round(avgToolSharePct * 10) / 10 : null,
    totalPromptTokens: requests.reduce((s, r) => s + (r.promptTokens || 0), 0),
    totalOutputTokens: requests.reduce((s, r) => s + (r.outputTokens || 0), 0),
    unproductiveRepeats: rep.repeats, unproductiveRepeatRate: Math.round(rep.rate * 10000) / 10000,
    blindRepeats: rep.blindRepeats ?? rep.repeats, blindRepeatRate: Math.round((rep.blindRate ?? rep.rate) * 10000) / 10000,
    error, answerPreview: String(answer || '').slice(0, 300),
    calls: calls.map(c => ({ name: c.name, ok: c.ok })), requests
  };
}

export async function runHeldOut3({ host, model, numCtx = 65536, trials = 3, maxSteps = 12, timeoutMs = 300000, profile = 'app', log = console.log } = {}) {
  const settings = profile === 'app' ? normalizeSettings({ model, numCtx })
    : normalizeSettings({ model, numCtx, temperature: 0, think: false, maxSteps, numPredict: 1024 });
  const runs = [];
  for (let trial = 1; trial <= trials; trial++) {
    for (let i = 0; i < HELDOUT3_TASKS.length; i++) {
      const task = HELDOUT3_TASKS[i];
      const res = await runOneHeldOut3Task({ task, trial, host, settings, timeoutMs });
      runs.push(res);
      log?.(`[t${trial}/${trials} ${i + 1}/${HELDOUT3_TASKS.length}] ${task.id.padEnd(32)} gt=${res.groundTruthOk ? 'OK  ' : 'FAIL'} out=${res.outcome.padEnd(8)} ${(res.wallMs / 1000).toFixed(1).padStart(5)}s calls=${res.toolCalls} rep=${res.unproductiveRepeats}${res.harnessEscapedFalseCompletion ? ' [ESCAPED-FC]' : res.modelFalseCompletion ? ' [MODEL-FC]' : ''}`);
    }
  }
  return {
    schema: 1, created: new Date().toISOString(), model, numCtx, trials, profile,
    heldOut3Sha256: heldOut3Digest(),
    summary: summarizeRuns(runs),
    runs: runs.map(({ requests, ...rest }) => rest)
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: 'string', default: 'http://127.0.0.1:11437' },
      model: { type: 'string', default: 'gemma4:12b' },
      context: { type: 'string', default: '65536' },
      profile: { type: 'string', default: 'app' },
      trials: { type: 'string', default: '3' },
      'max-steps': { type: 'string', default: '12' },
      'timeout-ms': { type: 'string', default: '300000' },
      output: { type: 'string' }
    }
  });
  const report = await runHeldOut3({
    host: values.url, model: values.model, numCtx: Number(values.context),
    trials: Number(values.trials), maxSteps: Number(values['max-steps']), timeoutMs: Number(values['timeout-ms']), profile: values.profile
  });
  if (values.output) {
    const outPath = resolve(values.output);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(report, null, 2));
    console.log('Saved report:', outPath);
  }
  console.log('SUMMARY:', JSON.stringify({
    model: report.model, numCtx: report.numCtx, profile: report.profile, trials: report.trials, sha256: report.heldOut3Sha256.slice(0, 12),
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

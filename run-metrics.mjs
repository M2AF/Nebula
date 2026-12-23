// Lightweight per-run telemetry for Nebula (turns, tokens, prefill latency, tok/s, model reloads, verify rate).
// Persisted as compact JSONL under userData/metrics/runs.jsonl so optimizations can be measured empirically.
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createRunMetrics({
  runId = randomUUID(),
  model = '',
  profile = 'smart',
  worktreeUsed = false,
  backend = 'ollama', category = 'general', adaptive = false, expectedTools = []
} = {}) {
  const startedAt = Date.now();
  let turns = 0;
  let toolCalls = 0;
  let toolErrors = 0;
  let promptTokens = 0;
  let peakPromptTokens = 0;
  let completionTokens = 0;
  let promptEvalDurationMs = 0;
  let outputDurationMs = 0;
  let modelReloads = 0, initialLoads = 0, estimatedLoads = 0, loadMs = null;
  let measuredPrefills = 0, measuredOutputs = 0, peerCalls = 0, peerMs = 0, peerErrors = 0;
  let fallbackFrom;
  const resident = new Set(), labels = new Set(expectedTools);
  let firstChoice = null;
  let verifyPassed = null;
  let finished = null;
  let firstActionMs = null, peakTools = 0, peakSchemaBytes = 0, corrections = 0, stalls = 0;
  const failures = new Set(), recovered = new Set();
  const used = new Set();

  return {
    runId,
    recordFallback(nextModel) {
      fallbackFrom = { model, profile };
      model = nextModel;
      profile = 'smart';
    },
    recordResident(id = model) { resident.add(id); },
    recordLoad(id = model, { estimated = false, ms } = {}) {
      if (resident.has(id)) modelReloads++;
      else initialLoads++;
      resident.add(id);
      if (estimated) estimatedLoads++;
      if (Number.isFinite(ms)) loadMs = (loadMs || 0) + Math.round(ms);
    },
    async trackPeer(fn) {
      const start = Date.now();
      peerCalls++;
      try { return await fn(); }
      catch (error) { peerErrors++; throw error; }
      finally { peerMs += Date.now() - start; }
    },
    recordTurn(reply = {}) {
      if (reply.modelLoaded) this.recordLoad(model, { estimated:true, ms:reply.loadMs });
      resident.add(model);
      turns++;
      const pTokens = Number(reply.promptTokens) || 0;
      const oTokens = Number(reply.outputTokens) || 0;
      promptTokens += pTokens;
      if (pTokens > peakPromptTokens) peakPromptTokens = pTokens;
      completionTokens += oTokens;
      if (Number.isFinite(reply.promptSeconds) && reply.promptSeconds > 0) {
        measuredPrefills++;
        promptEvalDurationMs += Math.round(reply.promptSeconds * 1000);
      }
      if (Number.isFinite(reply.outputSeconds) && reply.outputSeconds > 0) {
        measuredOutputs++;
        outputDurationMs += Math.round(reply.outputSeconds * 1000);
      }
    },
    recordContext(tools) {
      peakTools = Math.max(peakTools, tools.length);
      peakSchemaBytes = Math.max(peakSchemaBytes, Buffer.byteLength(JSON.stringify(tools)));
    },
    recordCorrection(kind) { corrections++; if (kind === 'stalled') stalls++; },
    recordTool(ok, name = '') {
      if (ok && !['tool_search','todo_write','skill_load'].includes(name)) firstActionMs ??= Date.now() - startedAt;
      if (labels.size && name && !['tool_search','skill_load','todo_write','verify_gate'].includes(name)) firstChoice ??= labels.has(name);
      used.add(name);
      if (!ok) failures.add(name);
      else if (failures.has(name)) recovered.add(name);
      toolCalls++;
      if (!ok) toolErrors++;
    },
    recordReload(count = 1) {
      modelReloads += Math.max(0, Number(count) || 0);
    },
    recordVerify(passed) {
      verifyPassed = Boolean(passed);
    },
    snapshot() {
      const wallTimeMs = Math.max(0, Date.now() - startedAt);
      const tokPerSec = measuredOutputs === turns && outputDurationMs > 0
        ? Math.round((completionTokens / (outputDurationMs / 1000)) * 10) / 10
        : null;
      return {
        runId,
        at: new Date(startedAt).toISOString(),
        model,
        profile,
        ...(fallbackFrom ? { fallbackFrom } : {}),
        worktreeUsed: Boolean(worktreeUsed),
        schema: 2, backend, category, adaptive, firstActionMs, peakTools, peakSchemaBytes,
        uniqueTools: used.size, failedTools: failures.size, recoveredTools: recovered.size, corrections, stalls,
        turns,
        toolCalls,
        toolErrors,
        promptTokens,
        peakPromptTokens,
        completionTokens,
        initialLoads, estimatedLoads, loadMs, peerCalls, peerMs, peerErrors,
        correctFirstTool: labels.size ? firstChoice === true : null,
        promptEvalDurationMs: turns && measuredPrefills === turns ? promptEvalDurationMs : null,
        outputDurationMs: turns && measuredOutputs === turns ? outputDurationMs : null,
        tokPerSec,
        modelReloads,
        wallTimeMs,
        verifyPassed
      };
    },
    finish({ status = 'ok', outcome = null, reason = null, error = null } = {}) {
      if (finished) return finished;
      finished = {
        ...this.snapshot(),
        status, outcome, reason, ...(error ? { error: 'runtime' } : {})
      };
      return finished;
    }
  };
}

/** Compact one-line summary for Activity panel / CLI / eval logs. */
export function formatMetricsSummary(summary) {
  if (!summary) return '';
  const parts = [];
  parts.push(summary.turns + (summary.turns === 1 ? ' turn' : ' turns'));
  if (summary.tokPerSec !== null && summary.tokPerSec !== undefined) parts.push(summary.tokPerSec + ' tok/s');
  if (summary.promptEvalDurationMs > 0) parts.push((summary.promptEvalDurationMs / 1000).toFixed(1) + 's prefill');
  parts.push((summary.modelReloads || 0) + (summary.modelReloads === 1 ? ' reload' : ' reloads'));
  parts.push(summary.toolCalls + ' tools');
  if (summary.outcome) parts.push(summary.outcome);
  else if (summary.verifyPassed === true) parts.push('verified');
  else if (summary.verifyPassed === false) parts.push('verify failed');
  return parts.join(' · ');
}

export class MetricsStore {
  constructor(dir) {
    this.dir = dir;
    this.file = join(dir, 'runs.jsonl');
    this.writing = Promise.resolve();
  }

  /** Appends one row. A failed write rejects for its caller; later writes still run. */
  append(summary) {
    const write = this.writing.then(async () => {
      await mkdir(this.dir, { recursive: true });
      await appendFile(this.file, JSON.stringify(summary) + '\n', 'utf8');
    });
    this.writing = write.catch(() => {});
    return write;
  }

  /** runId -> status of every recorded run. */
  async statuses() {
    return new Map((await this.recent(Infinity)).map(row => [row.runId, row.status]));
  }

  async recent(limit = 50) {
    try {
      const raw = await readFile(this.file, 'utf8');
      const lines = raw.split(/\r?\n/).filter(Boolean);
      return lines.slice(-Math.max(1, limit)).map(line => {
        try { return JSON.parse(line); } catch { return null; }
      }).filter(Boolean);
    } catch {
      return [];
    }
  }
}

// Nearest rank. Return null for missing samples rather than a fabricated zero.
function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a,b) => a-b);
  return sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null;
}

export function aggregateMetrics(records = []) {
  const byModel = new Map();
  for (const r of records) {
    const key = [r.schema || 1, r.backend, r.category].join('/') + (r.model || 'unknown') + ' [' + (r.profile || 'smart') + ']';
    let bucket = byModel.get(key);
    if (!bucket) {
      bucket = { schema: r.schema || 1, backend: r.backend || 'legacy', category: r.category || 'unknown',
        timings: [], actionTimes: [], loads: 0, estimated: 0, peerCalls: 0, peerMs: 0, peerErrors: 0,
        choices: 0, correct: 0, prefillCount: 0,
        tools: 0, errors: 0, stalls: 0, recovered: 0, failures: 0, verified: 0, actions: 0, actionRuns: 0, firstMs: 0, tokens: 0, verifiedTokens: 0, outcomes: {}, model: r.model || 'unknown', profile: r.profile || 'smart', runs: 0, turns: 0, tokPerSecSum: 0, tokPerSecCount: 0, prefillMs: 0, reloads: 0, verifyTotal: 0, verifyPass: 0 };
      byModel.set(key, bucket);
    }
    bucket.runs++;
    bucket.tools += r.toolCalls || 0;
    bucket.errors += r.toolErrors || 0;
    bucket.stalls += r.stalls || 0;
    bucket.recovered += r.recoveredTools || 0;
    bucket.failures += r.failedTools || 0;
    if (Number.isFinite(r.firstActionMs)) { bucket.firstMs += r.firstActionMs; bucket.actionRuns++; }
    const outcome = r.outcome || 'unknown';
    bucket.outcomes[outcome] = (bucket.outcomes[outcome] || 0) + 1;
    const tokens = (r.promptTokens || 0) + (r.completionTokens || 0);
    bucket.tokens += tokens;
    // The denominator is completed action attempts. Cancelled and interrupted runs remain visible separately.
    if (['verified','partial','blocked','failed'].includes(outcome)) bucket.actions++;
    if (!['interrupted','cancelled'].includes(outcome)) {
      bucket.timings.push(r.wallTimeMs);
      bucket.actionTimes.push(r.firstActionMs);
      if (typeof r.correctFirstTool === 'boolean') { bucket.choices++; bucket.correct += Number(r.correctFirstTool); }
    }
    bucket.loads += r.initialLoads || 0;
    bucket.estimated += r.estimatedLoads || 0;
    bucket.peerCalls += r.peerCalls || 0;
    bucket.peerMs += r.peerMs || 0;
    bucket.peerErrors += r.peerErrors || 0;
    if (outcome === 'verified') { bucket.verified++; bucket.verifiedTokens += tokens; }
    bucket.turns += r.turns || 0;
    if (Number.isFinite(r.tokPerSec)) { bucket.tokPerSecSum += r.tokPerSec; bucket.tokPerSecCount++; }
    if (Number.isFinite(r.promptEvalDurationMs) && r.promptEvalDurationMs > 0) {
      bucket.prefillMs += r.promptEvalDurationMs;
      bucket.prefillCount++;
    }
    bucket.reloads += r.modelReloads || 0;
    if (r.verifyPassed !== null && r.verifyPassed !== undefined) {
      bucket.verifyTotal++;
      if (r.verifyPassed) bucket.verifyPass++;
    }
  }
  return [...byModel.values()].map(b => ({
    schema: b.schema, backend: b.backend, category: b.category, outcomes: b.outcomes,
    tools: b.tools, errors: b.errors, stalls: b.stalls, verified: b.verified, actions: b.actions,
    avgFirstActionMs: b.actionRuns ? Math.round(b.firstMs / b.actionRuns) : null,
    tokensPerVerified: b.verified ? Math.round(b.verifiedTokens / b.verified) : null,
    recoveryRate: b.failures ? Math.round(100 * b.recovered / b.failures) : null,
    model: b.model,
    profile: b.profile,
    runs: b.runs,
    avgTurns: Math.round((b.turns / b.runs) * 10) / 10,
    avgTokPerSec: b.tokPerSecCount ? Math.round((b.tokPerSecSum / b.tokPerSecCount) * 10) / 10 : null,
    avgPrefillMs: b.prefillCount ? Math.round(b.prefillMs / b.prefillCount) : null,
    initialLoads: b.loads, estimatedLoads: b.estimated, peerCalls:b.peerCalls, peerMs:b.peerMs, peerErrors:b.peerErrors,
    p50Ms: percentile(b.timings,.5), p95Ms: percentile(b.timings,.95), p95FirstActionMs: percentile(b.actionTimes,.95),
    labeledRuns: b.choices, firstToolAccuracy: b.choices ? Math.round(100*b.correct/b.choices) : null,
    totalReloads: b.reloads,
    verifyPassRate: b.verifyTotal ? Math.round((b.verifyPass / b.verifyTotal) * 1000) / 10 : null
  }));
}

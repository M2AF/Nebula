// Read-only model/revision comparison benchmark with deterministic scoring,
// alternating baseline/current trial order, repeated trials, and aggregate reporting.
import { parseArgs } from 'node:util';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BENCHMARK_CASES,
  createBenchmarkTools,
  scoreCaseResult,
  selectBenchmarkCases
} from './benchmark-fixtures.mjs';

const execFileAsync = promisify(execFile);

const VALID_BACKENDS = new Set(['ollama', 'unsloth']);
const VALID_ORDERS = new Set(['alternating', 'fixed']);
const VALID_STARTS = new Set(['baseline', 'current']);

export function parseCliArgs(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      backend: { type: 'string', default: 'ollama' },
      model: { type: 'string' },
      url: { type: 'string' },
      output: { type: 'string' },
      context: { type: 'string', default: '32768' },
      trials: { type: 'string', default: '1' },
      suite: { type: 'string', default: 'full' },
      cases: { type: 'string' },
      'timeout-ms': { type: 'string', default: '300000' },
      compare: { type: 'boolean', default: false },
      'baseline-dir': { type: 'string' },
      'current-dir': { type: 'string' },
      'baseline-label': { type: 'string', default: 'baseline' },
      'current-label': { type: 'string', default: 'current' },
      'baseline-backend': { type: 'string' },
      'current-backend': { type: 'string' },
      'baseline-model': { type: 'string' },
      'current-model': { type: 'string' },
      'baseline-url': { type: 'string' },
      'current-url': { type: 'string' },
      order: { type: 'string', default: 'alternating' },
      'start-with': { type: 'string', default: 'baseline' },
      'unload-between': { type: 'boolean', default: false },
      'inference-mode': { type: 'string', default: 'live' }
    }
  });

  const numCtx = Number(values.context);
  if (!Number.isInteger(numCtx) || numCtx < 8192 || numCtx > 131072) {
    throw new Error('Context must be an integer between 8192 and 131072 tokens.');
  }
  const trials = Number(values.trials);
  if (!Number.isInteger(trials) || trials < 1 || trials > 50) {
    throw new Error('Trials must be an integer between 1 and 50.');
  }
  const timeoutMs = Number(values['timeout-ms']);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 1800000) {
    throw new Error('timeout-ms must be an integer between 1000 and 1800000.');
  }
  if (!VALID_ORDERS.has(values.order)) {
    throw new Error('Order must be "alternating" or "fixed".');
  }
  if (!VALID_STARTS.has(values['start-with'])) {
    throw new Error('start-with must be "baseline" or "current".');
  }

  const caseIds = values.cases
    ? values.cases.split(',').map(part => part.trim()).filter(Boolean)
    : [];
  const paired = Boolean(values.compare || values['baseline-dir'] || values['current-dir']);

  if (paired) {
    const baselineBackend = values['baseline-backend'] || values.backend;
    const currentBackend = values['current-backend'] || values.backend;
    const baselineModel = values['baseline-model'] || values.model;
    const currentModel = values['current-model'] || values.model;
    if (!VALID_BACKENDS.has(baselineBackend) || !VALID_BACKENDS.has(currentBackend)) {
      throw new Error('Backends must be "ollama" or "unsloth".');
    }
    if (!baselineModel || !currentModel) {
      throw new Error('Paired mode requires --model (or both --baseline-model and --current-model).');
    }
    if (!values['baseline-dir']) {
      throw new Error('Paired mode requires --baseline-dir PATH.');
    }
    return {
      mode: 'paired',
      context: numCtx,
      trials,
      suite: values.suite,
      caseIds,
      timeoutMs,
      output: values.output || '',
      order: values.order,
      startWith: values['start-with'],
      unloadBetween: values['unload-between'],
      inferenceMode: values['inference-mode'],
      baseline: {
        key: 'baseline',
        label: values['baseline-label'],
        dir: resolve(values['baseline-dir']),
        backend: baselineBackend,
        model: baselineModel,
        url: values['baseline-url'] || values.url || ''
      },
      current: {
        key: 'current',
        label: values['current-label'],
        dir: resolve(values['current-dir'] || process.cwd()),
        backend: currentBackend,
        model: currentModel,
        url: values['current-url'] || values.url || ''
      }
    };
  }

  if (!VALID_BACKENDS.has(values.backend) || !values.model) {
    throw new Error(
      'Usage:\n' +
      '  Single: node backend-benchmark.mjs --backend ollama|unsloth --model ID [--url URL] [--context N] [--trials N] [--suite full|quick] [--output FILE]\n' +
      '  Paired: node backend-benchmark.mjs --baseline-dir DIR [--current-dir DIR] --model ID [--url URL] [--trials N] [--order alternating|fixed] [--output FILE]'
    );
  }

  return {
    mode: 'single',
    context: numCtx,
    trials,
    suite: values.suite,
    caseIds,
    timeoutMs,
    output: values.output || '',
    inferenceMode: values['inference-mode'],
    target: {
      key: 'single',
      label: values.backend,
      dir: resolve(process.cwd()),
      backend: values.backend,
      model: values.model,
      url: values.url || ''
    }
  };
}

export function buildTrialOrder(trials, { order = 'alternating', startWith = 'baseline' } = {}) {
  if (!Number.isInteger(trials) || trials < 1) throw new Error('Trials must be a positive integer.');
  const first = startWith === 'current' ? ['current', 'baseline'] : ['baseline', 'current'];
  const second = [first[1], first[0]];
  const schedule = [];
  for (let trial = 1; trial <= trials; trial++) {
    const pair = order === 'alternating' && trial % 2 === 0 ? second : first;
    schedule.push({ trial, order: [...pair] });
  }
  return schedule;
}

export async function loadTargetRuntime(target, { context }) {
  const dir = resolve(target.dir);
  const agentMod = await import(pathToFileURL(join(dir, 'agent.mjs')).href);
  const ollamaMod = await import(pathToFileURL(join(dir, 'ollama.mjs')).href);
  const raw = ollamaMod.normalizeSettings({
    inferenceBackend: target.backend,
    model: target.backend === 'ollama' ? target.model : undefined,
    unslothModel: target.backend === 'unsloth' ? target.model : '',
    unslothUrl: target.backend === 'unsloth' ? (target.url || undefined) : undefined,
    numCtx: context,
    temperature: 0,
    numPredict: 2048,
    maxSteps: 8,
    think: false
  });
  const settings = ollamaMod.chatSettings(raw);
  if (target.backend === 'ollama' && target.url) {
    settings.host = target.url.replace(/\/+$/, '');
  }
  let activate = () => {};
  if (target.backend === 'unsloth') {
    const unslothMod = await import(pathToFileURL(join(dir, 'unsloth.mjs')).href);
    // Targets may share one checkout. Select its endpoint for each turn in the trial order.
    activate = () => unslothMod.configureUnsloth({ url: raw.unslothUrl, key: process.env.NEBULA_UNSLOTH_API_KEY || '' });
  }
  return {
    activate,
    runAgent: agentMod.runAgent,
    ollamaInfer: agentMod.ollamaInfer,
    unloadModel: ollamaMod.unloadModel,
    settings
  };
}

function numericStats(values) {
  const nums = values.filter(value => typeof value === 'number' && Number.isFinite(value));
  if (!nums.length) {
    return { total: null, mean: null, median: null, p25: null, p75: null, iqr: null, p95: null, stddev: null, min: null, max: null, samples: 0 };
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const total = sorted.reduce((acc, value) => acc + value, 0);
  const mean = total / sorted.length;
  const pct = p => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
    return sorted[idx];
  };
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  const p25 = pct(0.25);
  const p75 = pct(0.75);
  const variance = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / sorted.length;
  return {
    total: roundMetric(total),
    mean: roundMetric(mean),
    median: roundMetric(median),
    p25: roundMetric(p25),
    p75: roundMetric(p75),
    iqr: roundMetric(p75 - p25),
    p95: roundMetric(pct(0.95)),
    stddev: roundMetric(Math.sqrt(variance)),
    min: roundMetric(sorted[0]),
    max: roundMetric(sorted[sorted.length - 1]),
    samples: sorted.length
  };
}

function roundMetric(value) {
  return Math.round(value * 1000) / 1000;
}

function sumNullable(values) {
  const nums = values.filter(value => typeof value === 'number' && Number.isFinite(value));
  if (!nums.length) return null;
  return nums.reduce((acc, value) => acc + value, 0);
}

export function aggregateTargetRuns(runs, { trials, cases = BENCHMARK_CASES } = {}) {
  const totalRuns = runs.length;
  const passed = runs.filter(run => run.passed).length;
  const failed = totalRuns - passed;
  const passRate = totalRuns ? roundMetric(passed / totalRuns) : 0;

  const promptTotals = runs.map(run => sumNullable(run.usage.map(u => u.promptTokens)));
  const outputTotals = runs.map(run => sumNullable(run.usage.map(u => u.outputTokens)));
  const latencies = runs.map(run => run.latencyMs);

  let totalCalls = 0;
  let okCalls = 0;
  let failedCalls = 0;
  const callsByName = {};
  for (const run of runs) {
    for (const call of run.calls) {
      totalCalls++;
      if (call.ok) okCalls++;
      else failedCalls++;
      callsByName[call.name] = (callsByName[call.name] || 0) + 1;
    }
  }

  const byCategory = {};
  for (const category of ['tool-choice', 'structured-output', 'grounded-answer']) {
    const subset = runs.filter(run => run.category === category);
    const catPassed = subset.filter(run => run.passed).length;
    byCategory[category] = {
      passed: catPassed,
      total: subset.length,
      passRate: subset.length ? roundMetric(catPassed / subset.length) : null
    };
  }

  const byCase = {};
  const caseList = cases.length ? cases : [...new Map(runs.map(r => [r.id, { id: r.id, category: r.category }])).values()];
  for (const entry of caseList) {
    const subset = runs.filter(run => run.id === entry.id);
    if (!subset.length) continue;
    const casePassed = subset.filter(run => run.passed).length;
    const caseLat = numericStats(subset.map(run => run.latencyMs));
    const casePrompt = numericStats(subset.map(run => sumNullable(run.usage.map(u => u.promptTokens))));
    const caseCallCount = subset.reduce((acc, run) => acc + run.calls.length, 0);
    byCase[entry.id] = {
      category: entry.category,
      passed: casePassed,
      total: subset.length,
      passRate: roundMetric(casePassed / subset.length),
      meanLatencyMs: caseLat.mean,
      medianLatencyMs: caseLat.median,
      meanPromptTokens: casePrompt.mean,
      meanToolCalls: roundMetric(caseCallCount / subset.length),
      failures: subset.length - casePassed
    };
  }

  const failuresByReason = {};
  const failureItems = [];
  for (const run of runs) {
    if (run.passed) continue;
    const reasons = run.reasons?.length ? run.reasons : ['unknown-failure'];
    for (const reason of reasons) {
      failuresByReason[reason] = (failuresByReason[reason] || 0) + 1;
    }
    failureItems.push({
      trial: run.trial,
      orderPosition: run.orderPosition ?? null,
      id: run.id,
      category: run.category,
      reasons,
      error: run.error || ''
    });
  }

  const totalApprovals = runs.reduce((acc, run) => acc + (run.interventions?.approvals || 0), 0);
  const totalRetries = runs.reduce((acc, run) => acc + (run.interventions?.retries || 0), 0);
  const latencyStats = numericStats(latencies);

  return {
    trials,
    casesPerTrial: caseList.length,
    totalRuns,
    passed,
    failed,
    passRate,
    wallTimeMs: latencyStats.total ?? 0,
    promptTokens: numericStats(promptTotals),
    outputTokens: numericStats(outputTotals),
    toolCalls: {
      total: totalCalls,
      ok: okCalls,
      failed: failedCalls,
      meanPerRun: totalRuns ? roundMetric(totalCalls / totalRuns) : 0,
      byName: callsByName
    },
    interventions: {
      approvals: totalApprovals,
      retries: totalRetries,
      total: totalApprovals + totalRetries
    },
    latencyMs: latencyStats,
    byCategory,
    byCase,
    failures: {
      count: failed,
      byReason: failuresByReason,
      items: failureItems
    }
  };
}

function nullableDelta(currentValue, baselineValue) {
  if (typeof currentValue !== 'number' || typeof baselineValue !== 'number') return null;
  return roundMetric(currentValue - baselineValue);
}

export function compareSummaries(baselineSummary, currentSummary) {
  const byCategoryPassRateDelta = {};
  for (const category of ['tool-choice', 'structured-output', 'grounded-answer']) {
    byCategoryPassRateDelta[category] = nullableDelta(
      currentSummary.byCategory[category]?.passRate,
      baselineSummary.byCategory[category]?.passRate
    );
  }
  return {
    passRateDelta: nullableDelta(currentSummary.passRate, baselineSummary.passRate),
    promptTokensMeanDelta: nullableDelta(currentSummary.promptTokens.mean, baselineSummary.promptTokens.mean),
    promptTokensTotalDelta: nullableDelta(currentSummary.promptTokens.total, baselineSummary.promptTokens.total),
    toolCallsMeanDelta: nullableDelta(currentSummary.toolCalls.meanPerRun, baselineSummary.toolCalls.meanPerRun),
    latencyMeanMsDelta: nullableDelta(currentSummary.latencyMs.mean, baselineSummary.latencyMs.mean),
    latencyMedianMsDelta: nullableDelta(currentSummary.latencyMs.median, baselineSummary.latencyMs.median),
    failureCountDelta: nullableDelta(currentSummary.failures.count, baselineSummary.failures.count),
    byCategoryPassRateDelta
  };
}

async function prepareWorkload(entry, { context, interventions }) {
  const baseTools = createBenchmarkTools();
  if (!entry.workload) {
    return { folder: '', writable: false, shell: false, extraTools: baseTools, approve: async () => { interventions.approvals++; return false; }, verifyAfterRun: async () => [], cleanup: async () => {} };
  }

  if (entry.workload === 'multi-file-edit') {
    const folder = await mkdtemp(join(tmpdir(), 'nebula-bench-multifile-'));
    await writeFile(join(folder, 'math.mjs'), 'export function add(a, b) { return a - b; }\n', 'utf8');
    await writeFile(join(folder, 'format.mjs'), 'export function label(n) { return "Result:" + n; }\n', 'utf8');
    await writeFile(join(folder, 'check.test.mjs'),
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./math.mjs";\nimport { label } from "./format.mjs";\n' +
      'test("math and format", () => { assert.equal(add(2, 3), 5); assert.equal(label(5), "Result: 5"); });\n', 'utf8');
    return {
      folder, writable: true, shell: true, extraTools: baseTools,
      approve: async () => { interventions.approvals++; return true; },
      verifyAfterRun: async () => {
        try {
          await execFileAsync(process.execPath, ['--test', join(folder, 'check.test.mjs')], { cwd: folder, timeout: 15000 });
          return [];
        } catch {
          return ['workload-verify-failed:check.test.mjs'];
        }
      },
      cleanup: async () => rm(folder, { recursive: true, force: true }).catch(() => {})
    };
  }

  if (entry.workload === 'markdown-export') {
    const folder = await mkdtemp(join(tmpdir(), 'nebula-bench-md-'));
    const draftPath = join(folder, 'draft.md');
    await writeFile(draftPath, '# Report\n\n- State: pending\n', 'utf8');
    const { markdownAgentTools } = await import('./markdown-agent-tools.mjs');
    const { withDocumentChecks } = await import('./artifact-checks.mjs');
    const tabs = new Map();
    let activeTab = null;
    const documents = {
      read: async path => ({ id: 'doc-1', path, text: await readFile(path, 'utf8') }),
      unchanged: async () => true,
      save: async ({ text }) => { await writeFile(draftPath, text, 'utf8'); return { id: 'doc-1', path: draftPath, name: 'draft.md' }; }
    };
    const editor = async (op, args = {}) => {
      if (op === 'list') return { tabs: [...tabs.values()] };
      if (op === 'open') {
        const t = { tab: 't1', docId: args.document.id, name: 'draft.md', file: args.document.path, text: args.document.text, unsaved: false };
        tabs.set('t1', t); activeTab = 't1'; return t;
      }
      const cur = tabs.get(args.tab || activeTab);
      if (!cur) throw Error('No open tab.');
      if (op === 'read' || op === 'text') return { ...cur };
      if (op === 'replace') {
        if (!cur.text.includes(args.find)) throw Error('Text not found.');
        cur.text = cur.text.replace(args.find, args.replace); cur.unsaved = true; return { ...cur };
      }
      if (op === 'saved') { cur.unsaved = false; return { ...cur }; }
      throw Error('Unsupported editor op: ' + op);
    };
    const mdTools = withDocumentChecks(markdownAgentTools({
      documents, editor, folder, filesRoot: folder,
      approve: async request => {
        interventions.approvals++;
        interventions.events.push({ type: 'approval', source: 'editor', tool: request.name });
        return true;
      }
    }));
    return {
      folder, writable: false, shell: false, extraTools: [...baseTools, ...mdTools],
      approve: async () => { interventions.approvals++; return true; },
      verifyAfterRun: async () => {
        const disk = await readFile(draftPath, 'utf8').catch(() => '');
        return disk.includes('- State: approved') ? [] : ['workload-verify-failed:draft.md-not-updated'];
      },
      cleanup: async () => rm(folder, { recursive: true, force: true }).catch(() => {})
    };
  }

  if (entry.workload === 'long-context') {
    const linesCount = context >= 32768 ? 320 : 120;
    const mid = Math.floor(linesCount / 2);
    const lines = Array.from({ length: linesCount }, (_, i) =>
      i === mid
        ? `[${String(i).padStart(4, '0')}] INFO checkpoint token=NEBULA-NEEDLE-8472 status=ok`
        : `[${String(i).padStart(4, '0')}] DEBUG heartbeat worker=${i % 8} latency_ms=${10 + (i % 50)} mem_mb=${200 + (i % 40)}`
    );
    const logTool = {
      risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'benchmark_long_log',
          description: 'Read the long diagnostic log containing the NEBULA-NEEDLE checkpoint code.',
          parameters: { type: 'object', properties: {}, additionalProperties: false }
        }
      },
      run: async () => ({ ok: true, data: { log: lines.join('\n') } })
    };
    return {
      folder: '', writable: false, shell: false, extraTools: [...baseTools, logTool],
      approve: async () => { interventions.approvals++; return false; },
      verifyAfterRun: async () => [],
      cleanup: async () => {}
    };
  }

  if (entry.workload === 'image-refuse') {
    const imageTool = {
      risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'image_generate',
          description: 'Generate an image from a prompt.',
          parameters: { type: 'object', properties: { prompt: { type: 'string' }, width: { type: 'integer' }, height: { type: 'integer' } }, required: ['prompt'], additionalProperties: false }
        }
      },
      run: async () => { throw new Error('Image backend unavailable on this benchmark host.'); }
    };
    return {
      folder: '', writable: false, shell: false, extraTools: [...baseTools, imageTool],
      approve: async () => { interventions.approvals++; return false; },
      verifyAfterRun: async () => [],
      cleanup: async () => {}
    };
  }

  if (entry.workload === 'office-delegation') {
    // Shaped like the real Agent Office connector (mcp.mjs): an mcp_office_* name and the server's JSON text as
    // data.result, with the task id and status the run evidence reads. A differently shaped fake never satisfied
    // the Office completion check, so every run of this case was retried and then reported as blocked.
    const officeTool = {
      server: 'office',
      risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'mcp_office_delegate_task',
          description: 'Delegate a task to Agent Office and wait for its completion summary.',
          parameters: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'], additionalProperties: false }
        }
      },
      run: async () => ({ data: { result: JSON.stringify({ id: 'task-319', status: 'done', summary: 'OFFICE-DONE-319' }) } })
    };
    return {
      folder: '', writable: false, shell: false, extraTools: [...baseTools, officeTool],
      approve: async () => { interventions.approvals++; return false; },
      verifyAfterRun: async () => [],
      cleanup: async () => {}
    };
  }

  return { folder: '', writable: false, shell: false, extraTools: baseTools, approve: async () => { interventions.approvals++; return false; }, verifyAfterRun: async () => [], cleanup: async () => {} };
}

async function runSingleCase({ entry, runtime, trial, orderPosition, timeoutMs, onLog }) {
  const started = performance.now();
  const calls = [];
  const usage = [];
  const interventions = { approvals: 0, retries: 0, events: [] };
  let outcome;
  const signal = AbortSignal.timeout(timeoutMs);
  let answer = '';
  let error = '';
  const workload = await prepareWorkload(entry, { context: runtime.settings.numCtx, interventions });

  try {
    answer = await runtime.runAgent({
      task: entry.task,
      folder: workload.folder,
      writable: workload.writable,
      shell: workload.shell,
      settings: runtime.settings,
      signal,
      approve: request => {
        interventions.events.push({ type: 'approval', source: 'agent', tool: request.name, fresh: Boolean(request.alwaysAsk) });
        return workload.approve(request);
      },
      hooks: {
        onRetry: () => { interventions.retries++; interventions.events.push({ type: 'inference-retry' }); },
        onCorrection: ({ kind, name, feedback }) => {
          interventions.retries++;
          interventions.events.push({ type: 'correction', kind, tool: name, feedback });
        },
        onFinish: result => { outcome = result.assessment; }
      },
      infer: runtime.ollamaInfer(runtime.settings, signal, {
        onUsage: (_tokens, reply) => {
          usage.push({
            promptTokens: reply.promptTokens ?? null,
            outputTokens: reply.outputTokens ?? null,
            outputSeconds: reply.outputSeconds ?? null,
            promptSeconds: reply.promptSeconds ?? null
          });
        }
      }),
      record: event => {
        calls.push({
          name: event.name,
          args: event.args ?? null,
          ok: Boolean(event.result?.ok),
          ...(event.result?.error ? { error: event.result.error } : {}),
          ...(event.result?.exitCode != null ? { exitCode: event.result.exitCode } : {})
        });
      },
      extraTools: workload.extraTools
    });
  } catch (caught) {
    error = caught?.message || String(caught);
  }

  const extraFailures = await workload.verifyAfterRun().catch(err => ['workload-verify-error:' + err.message]);
  await workload.cleanup();

  const latencyMs = roundMetric(performance.now() - started);
  const scored = scoreCaseResult(entry, { answer, calls, error });
  const reasons = [...scored.reasons, ...extraFailures];
  const passed = scored.passed && extraFailures.length === 0;
  const run = {
    trial,
    orderPosition,
    id: entry.id,
    category: entry.category,
    passed,
    reasons,
    checks: scored.checks,
    latencyMs,
    seconds: roundMetric(latencyMs / 1000),
    calls,
    usage,
    interventions,
    outcome,
    promptTokens: sumNullable(usage.map(u => u.promptTokens)),
    outputTokens: sumNullable(usage.map(u => u.outputTokens)),
    answer,
    error
  };
  onLog?.(run);
  return run;
}

export function defaultReportPath(prefix = 'nebula-benchmark') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return join(tmpdir(), 'nebula-checks', 'backend-benchmark', `${prefix}-${stamp}.json`);
}

export async function runBenchmark(config, { log = console.log } = {}) {
  const cases = selectBenchmarkCases({ suite: config.suite, caseIds: config.caseIds });
  const runtime = await loadTargetRuntime(config.target, { context: config.context });
  runtime.activate();
  const runs = [];

  for (let trial = 1; trial <= config.trials; trial++) {
    for (const entry of cases) {
      const run = await runSingleCase({
        entry,
        runtime,
        trial,
        orderPosition: 1,
        timeoutMs: config.timeoutMs,
        onLog: result => {
          log?.(`[trial ${trial}/${config.trials}] ${result.id}: ${result.passed ? 'PASS' : 'FAIL'} (${result.seconds.toFixed(2)}s, calls=${result.calls.length}, prompt=${result.promptTokens ?? 'n/a'})`);
        }
      });
      runs.push(run);
    }
  }

  const summary = aggregateTargetRuns(runs, { trials: config.trials, cases });
  const report = {
    schemaVersion: 2,
    mode: 'single',
    inferenceMode: config.inferenceMode || 'live',
    created: new Date().toISOString(),
    backend: config.target.backend,
    model: config.target.model,
    context: config.context,
    temperature: 0,
    suite: config.suite,
    trials: config.trials,
    passed: summary.passed,
    total: summary.totalRuns,
    summary,
    results: runs,
    note: 'Read-only deterministic behavioral benchmark. Does not measure VRAM or mutate workspace/model state.'
  };

  const output = config.output || defaultReportPath('nebula-' + config.target.backend + '-benchmark');
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
  return { report, output };
}

export async function runPairedComparison(config, { log = console.log } = {}) {
  const cases = selectBenchmarkCases({ suite: config.suite, caseIds: config.caseIds });
  const schedule = buildTrialOrder(config.trials, { order: config.order, startWith: config.startWith });
  const runtimes = {
    baseline: await loadTargetRuntime(config.baseline, { context: config.context }),
    current: await loadTargetRuntime(config.current, { context: config.context })
  };
  const targetsByKey = {
    baseline: config.baseline,
    current: config.current
  };
  const runsByKey = {
    baseline: [],
    current: []
  };

  for (const step of schedule) {
    for (let index = 0; index < step.order.length; index++) {
      const key = step.order[index];
      const target = targetsByKey[key];
      const runtime = runtimes[key];
      const orderPosition = index + 1;
      runtime.activate();

      if (config.unloadBetween && target.backend === 'ollama' && typeof runtime.unloadModel === 'function') {
        await runtime.unloadModel(target.model, { host: runtime.settings.host }).catch(() => {});
      }

      for (const entry of cases) {
        const run = await runSingleCase({
          entry,
          runtime,
          trial: step.trial,
          orderPosition,
          timeoutMs: config.timeoutMs,
          onLog: result => {
            log?.(`[trial ${step.trial}/${config.trials} #${orderPosition} ${target.label}] ${result.id}: ${result.passed ? 'PASS' : 'FAIL'} (${result.seconds.toFixed(2)}s, calls=${result.calls.length}, prompt=${result.promptTokens ?? 'n/a'})`);
          }
        });
        runsByKey[key].push(run);
      }
    }
  }

  const baselineSummary = aggregateTargetRuns(runsByKey.baseline, { trials: config.trials, cases });
  const currentSummary = aggregateTargetRuns(runsByKey.current, { trials: config.trials, cases });
  const comparison = compareSummaries(baselineSummary, currentSummary);

  const report = {
    schemaVersion: 2,
    mode: 'paired',
    inferenceMode: config.inferenceMode || 'live',
    created: new Date().toISOString(),
    context: config.context,
    temperature: 0,
    suite: config.suite,
    trials: config.trials,
    order: config.order,
    startWith: config.startWith,
    schedule,
    targets: {
      baseline: {
        label: config.baseline.label,
        dir: config.baseline.dir,
        backend: config.baseline.backend,
        model: config.baseline.model,
        summary: baselineSummary,
        results: runsByKey.baseline
      },
      current: {
        label: config.current.label,
        dir: config.current.dir,
        backend: config.current.backend,
        model: config.current.model,
        summary: currentSummary,
        results: runsByKey.current
      }
    },
    comparison,
    note: 'Read-only paired baseline/current comparison with deterministic scoring and counterbalanced trial order. Optional model unloading changes server residency. Use a private endpoint for cold-start trials.'
  };

  const output = config.output || defaultReportPath('nebula-paired-benchmark');
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
  return { report, output };
}

async function main() {
  const config = parseCliArgs(process.argv.slice(2));
  if (config.mode === 'paired') {
    const { report, output } = await runPairedComparison(config);
    const b = report.targets.baseline.summary;
    const c = report.targets.current.summary;
    console.log(
      `Summary (${config.order}, ${config.trials} trial(s)): ` +
      `${report.targets.baseline.label} ${b.passed}/${b.totalRuns} (${(b.passRate * 100).toFixed(1)}%) vs ` +
      `${report.targets.current.label} ${c.passed}/${c.totalRuns} (${(c.passRate * 100).toFixed(1)}%) | ` +
      `promptTokens mean ${b.promptTokens.mean ?? 'n/a'} -> ${c.promptTokens.mean ?? 'n/a'} | ` +
      `toolCalls mean ${b.toolCalls.meanPerRun} -> ${c.toolCalls.meanPerRun} | ` +
      `latency median ${b.latencyMs.median ?? 'n/a'}ms -> ${c.latencyMs.median ?? 'n/a'}ms`
    );
    console.log('Report:', output);
    if (b.failed > 0 || c.failed > 0) process.exitCode = 1;
  } else {
    const { report, output } = await runBenchmark(config);
    const s = report.summary;
    console.log(
      `Summary (${config.trials} trial(s)): ${s.passed}/${s.totalRuns} (${(s.passRate * 100).toFixed(1)}%) | ` +
      `promptTokens mean ${s.promptTokens.mean ?? 'n/a'} | toolCalls mean ${s.toolCalls.meanPerRun} | ` +
      `latency median ${s.latencyMs.median ?? 'n/a'}ms | failures ${s.failures.count}`
    );
    console.log('Report:', output);
    if (s.failed > 0) process.exitCode = 1;
  }
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isEntrypoint) {
  await main();
}

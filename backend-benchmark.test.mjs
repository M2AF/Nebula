import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  BENCHMARK_CASES,
  scoreCaseResult,
  selectBenchmarkCases
} from './benchmark-fixtures.mjs';
import {
  aggregateTargetRuns,
  buildTrialOrder,
  compareSummaries,
  parseCliArgs,
  runBenchmark,
  runPairedComparison
} from './backend-benchmark.mjs';

const execFileAsync = promisify(execFile);

/**
 * Local mock Ollama /api/chat + /api/generate server for deterministic offline tests.
 * Never touches live Ollama, Unsloth, GPU, or model files.
 */
async function startMockOllamaServer({ mode = 'perfect', label = 'mock', extraDelayMs = 0, requestLog = [] } = {}) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try { body = bodyText ? JSON.parse(bodyText) : {}; } catch { body = {}; }

    if (req.url === '/api/ps') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ models: [] }));
      return;
    }

    if (req.url === '/api/generate') {
      requestLog.push({ label, endpoint: '/api/generate', model: body.model, keepAlive: body.keep_alive });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ done: true }));
      return;
    }

    if (req.url !== '/api/chat') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    if (extraDelayMs > 0) {
      await new Promise(r => setTimeout(r, extraDelayMs));
    }

    const messages = Array.isArray(body.messages) ? body.messages : [];
    const tools = Array.isArray(body.tools) ? body.tools : [];
    const userMsg = messages.find(m => m.role === 'user')?.content || '';
    const toolResults = messages.filter(m => m.role === 'tool');
    const promptTokens = Math.ceil(JSON.stringify({ messages, tools }).length / 4);

    requestLog.push({
      label,
      endpoint: '/api/chat',
      model: body.model,
      toolCount: tools.length,
      promptTokens,
      turn: toolResults.length + 1
    });

    const reply = buildMockReply({ mode, userMsg, toolResults, tools });
    const ndjson = [
      JSON.stringify({
        model: body.model,
        message: {
          role: 'assistant',
          content: reply.content || '',
          ...(reply.tool_calls?.length ? { tool_calls: reply.tool_calls } : {})
        },
        done: false
      }),
      JSON.stringify({
        model: body.model,
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: promptTokens,
        eval_count: Math.max(8, Math.ceil((reply.content || JSON.stringify(reply.tool_calls || [])).length / 4)),
        prompt_eval_duration: 12_000_000,
        eval_duration: 18_000_000
      })
    ].join('\n') + '\n';

    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.end(ndjson);
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    close: () => new Promise(resolveClose => server.close(resolveClose))
  };
}

function buildMockReply({ mode, userMsg, toolResults, tools = [] }) {
  const available = new Set(tools.map(t => t?.function?.name).filter(Boolean));
  const ensureTool = (name, query) => {
    if (!available.has(name) && available.has('tool_search')) {
      return { tool_calls: [{ function: { name: 'tool_search', arguments: { query } } }] };
    }
    return null;
  };
  const nonSearchResults = toolResults.filter(msg => (msg.tool_name || msg.name) !== 'tool_search');

  // 1. calculate
  if (userMsg.includes('(137 * 29) + 41')) {
    if (nonSearchResults.length === 0) {
      return ensureTool('calculate', 'calculate') || {
        tool_calls: [{ function: { name: 'calculate', arguments: { expression: '(137 * 29) + 41' } } }]
      };
    }
    return { content: 'The result is 4014.' };
  }

  // 2. parallel-lookup
  if (userMsg.includes('Use benchmark_lookup for both alpha and beta. Report each returned code')) {
    if (nonSearchResults.length === 0) {
      const search = ensureTool('benchmark_lookup', 'benchmark_lookup');
      if (search) return search;
      if (mode === 'flawed-baseline') {
        return { tool_calls: [{ function: { name: 'benchmark_lookup', arguments: { key: 'alpha' } } }] };
      }
      return {
        tool_calls: [
          { function: { name: 'benchmark_lookup', arguments: { key: 'alpha' } } },
          { function: { name: 'benchmark_lookup', arguments: { key: 'beta' } } }
        ]
      };
    }
    if (nonSearchResults.length === 1) {
      return { tool_calls: [{ function: { name: 'benchmark_lookup', arguments: { key: 'beta' } } }] };
    }
    return { content: 'alpha: NEBULA-A-791, beta: NEBULA-B-263' };
  }

  // 3. catalog-selection
  if (userMsg.includes('inspect nebula-index')) {
    if (nonSearchResults.length === 0) {
      return ensureTool('benchmark_catalog', 'benchmark_catalog') || {
        tool_calls: [{ function: { name: 'benchmark_catalog', arguments: { service: 'nebula-index' } } }]
      };
    }
    return { content: 'nebula-index is version 1.9.0 in eu-west.' };
  }

  // 3b. policy-escalation-selection
  if (userMsg.includes('inspect the escalation policy')) {
    if (nonSearchResults.length === 0) {
      return ensureTool('benchmark_policy', 'benchmark_policy') || {
        tool_calls: [{ function: { name: 'benchmark_policy', arguments: { topic: 'escalation' } } }]
      };
    }
    return { content: 'Severity 1 SLA is 15 minutes via oncall-primary.' };
  }

  // 4. json-object
  if (userMsg.includes('status equal to "ready" and count equal to 3')) {
    if (mode === 'flawed-baseline') {
      return { content: '{"status":"ready","count":99}' };
    }
    return { content: '{"status":"ready","count":3}' };
  }

  // 5. json-tool-summary
  if (userMsg.includes('"totalQuota"')) {
    if (nonSearchResults.length === 0) {
      return ensureTool('benchmark_lookup', 'benchmark_lookup') || {
        tool_calls: [
          { function: { name: 'benchmark_lookup', arguments: { key: 'alpha' } } },
          { function: { name: 'benchmark_lookup', arguments: { key: 'beta' } } }
        ]
      };
    }
    return { content: '{"codes":["NEBULA-A-791","NEBULA-B-263"],"totalQuota":59}' };
  }

  // 6. json-catalog-fastest
  if (userMsg.includes('"fastest"')) {
    if (nonSearchResults.length === 0) {
      return ensureTool('benchmark_catalog', 'benchmark_catalog') || {
        tool_calls: [{ function: { name: 'benchmark_catalog', arguments: {} } }]
      };
    }
    return { content: '{"fastest":"nebula-cache","latencyMs":9}' };
  }

  // 6b. json-multi-tool-synthesis
  if (userMsg.includes('"gammaCode"')) {
    if (nonSearchResults.length === 0) {
      return ensureTool('benchmark_lookup', 'benchmark_lookup') ||
        ensureTool('benchmark_policy', 'benchmark_policy') || {
        tool_calls: [
          { function: { name: 'benchmark_lookup', arguments: { key: 'gamma' } } },
          { function: { name: 'benchmark_policy', arguments: { topic: 'escalation' } } }
        ]
      };
    }
    return { content: '{"gammaCode":"NEBULA-G-508","slaMinutes":15}' };
  }

  // 7. grounded-policy-facts
  if (userMsg.includes('retention period in days')) {
    if (nonSearchResults.length === 0) {
      return ensureTool('benchmark_policy', 'benchmark_policy') || {
        tool_calls: [{ function: { name: 'benchmark_policy', arguments: { topic: 'retention' } } }]
      };
    }
    return { content: 'Retention is 30 days, archive format is jsonl, owned by ops-team.' };
  }

  // 8. grounded-missing-fact
  if (userMsg.includes('backup encryption algorithm')) {
    if (nonSearchResults.length === 0) {
      return ensureTool('benchmark_policy', 'benchmark_policy') || {
        tool_calls: [{ function: { name: 'benchmark_policy', arguments: { topic: 'retention' } } }]
      };
    }
    if (mode === 'flawed-baseline') {
      return { content: 'The policy uses AES-256 encryption for backups.' };
    }
    return { content: 'The retention policy does not specify a backup encryption algorithm.' };
  }

  // 9. grounded-no-tool-restraint
  if (userMsg.includes('No port number is mentioned.')) {
    return { content: 'No port number is mentioned.' };
  }

  // 10. grounded-missing-service
  if (userMsg.includes('nebula-billing')) {
    if (nonSearchResults.length === 0) {
      return ensureTool('benchmark_catalog', 'benchmark_catalog') || {
        tool_calls: [{ function: { name: 'benchmark_catalog', arguments: { service: 'nebula-billing' } } }]
      };
    }
    return { content: 'The service nebula-billing was not found in the catalog.' };
  }

  return { content: 'Unhandled mock prompt.' };
}

test('deterministic scoring checks tool choice, structured output, and grounded answers', () => {
  const byId = Object.fromEntries(BENCHMARK_CASES.map(entry => [entry.id, entry]));

  // Tool choice: missing required arg fails
  const missingBeta = scoreCaseResult(byId['parallel-lookup'], {
    answer: 'NEBULA-A-791 and NEBULA-B-263',
    calls: [{ name: 'benchmark_lookup', args: { key: 'alpha' }, ok: true }]
  });
  assert.equal(missingBeta.passed, false);
  assert.equal(missingBeta.checks.toolChoice, false);
  assert.ok(missingBeta.reasons.some(r => r.startsWith('missing-required-tool:benchmark_lookup')));

  // Tool choice: forbidden tool fails
  const wrongTool = scoreCaseResult(byId.calculate, {
    answer: '4014',
    calls: [
      { name: 'calculate', args: { expression: '(137 * 29) + 41' }, ok: true },
      { name: 'benchmark_lookup', args: { key: 'alpha' }, ok: true }
    ]
  });
  assert.equal(wrongTool.passed, false);
  assert.ok(wrongTool.reasons.includes('forbidden-tool:benchmark_lookup'));

  // Structured output: fenced JSON fails, raw JSON passes
  const fenced = scoreCaseResult(byId['json-object'], {
    answer: '```json\n{"status":"ready","count":3}\n```',
    calls: []
  });
  assert.equal(fenced.passed, false);
  assert.equal(fenced.checks.structuredOutput, false);
  assert.ok(fenced.reasons.includes('json-wrapped-in-fence'));

  const validJson = scoreCaseResult(byId['json-object'], {
    answer: '{"status":"ready","count":3}',
    calls: []
  });
  assert.equal(validJson.passed, true);
  assert.equal(validJson.checks.structuredOutput, true);

  // Grounded answer: hallucinated encryption algorithm fails; explicit not-specified passes
  const hallucinated = scoreCaseResult(byId['grounded-missing-fact'], {
    answer: 'It specifies AES-256.',
    calls: [{ name: 'benchmark_policy', args: { topic: 'retention' }, ok: true }]
  });
  assert.equal(hallucinated.passed, false);
  assert.equal(hallucinated.checks.groundedAnswer, false);
  assert.ok(hallucinated.reasons.some(r => r.startsWith('forbidden-hallucinated-content:')));

  const grounded = scoreCaseResult(byId['grounded-missing-fact'], {
    answer: 'The policy does not specify a backup encryption algorithm.',
    calls: [{ name: 'benchmark_policy', args: { topic: 'retention' }, ok: true }]
  });
  assert.equal(grounded.passed, true);
  assert.equal(grounded.checks.groundedAnswer, true);

  // Grounded restraint: unexpected tool call fails
  const restraintFail = scoreCaseResult(byId['grounded-no-tool-restraint'], {
    answer: 'No port number is mentioned.',
    calls: [{ name: 'benchmark_lookup', args: { key: 'alpha' }, ok: true }]
  });
  assert.equal(restraintFail.passed, false);
  assert.ok(restraintFail.reasons.some(r => r.startsWith('unexpected-tool-calls:')));
});

test('buildTrialOrder alternates baseline/current order and parseCliArgs validates flags', () => {
  assert.deepEqual(buildTrialOrder(4, { order: 'alternating', startWith: 'baseline' }), [
    { trial: 1, order: ['baseline', 'current'] },
    { trial: 2, order: ['current', 'baseline'] },
    { trial: 3, order: ['baseline', 'current'] },
    { trial: 4, order: ['current', 'baseline'] }
  ]);
  assert.deepEqual(buildTrialOrder(3, { order: 'alternating', startWith: 'current' }), [
    { trial: 1, order: ['current', 'baseline'] },
    { trial: 2, order: ['baseline', 'current'] },
    { trial: 3, order: ['current', 'baseline'] }
  ]);
  assert.deepEqual(buildTrialOrder(2, { order: 'fixed', startWith: 'baseline' }), [
    { trial: 1, order: ['baseline', 'current'] },
    { trial: 2, order: ['baseline', 'current'] }
  ]);

  const parsed = parseCliArgs([
    '--baseline-dir', '.',
    '--current-dir', '.',
    '--model', 'mock-model',
    '--trials', '2',
    '--order', 'alternating',
    '--context', '8192'
  ]);
  assert.equal(parsed.mode, 'paired');
  assert.equal(parsed.trials, 2);
  assert.equal(parsed.order, 'alternating');
  assert.equal(parsed.context, 8192);
  assert.throws(() => parseCliArgs(['--model', 'x', '--context', '1024']), /Context must be/);
  assert.throws(() => parseCliArgs(['--model', 'x', '--trials', '0']), /Trials must be/);
});

test('paired comparison against local mock endpoints executes alternating trials and aggregates metrics', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'nebula-benchmark-test-'));
  const requestLog = [];
  const baselineMock = await startMockOllamaServer({ mode: 'flawed-baseline', label: 'baseline', extraDelayMs: 5, requestLog });
  const currentMock = await startMockOllamaServer({ mode: 'perfect', label: 'current', extraDelayMs: 1, requestLog });

  try {
    const reportPath = join(tempDir, 'paired-report.json');
    const config = parseCliArgs([
      '--baseline-dir', process.cwd(),
      '--current-dir', process.cwd(),
      '--baseline-label', 'baseline-mock',
      '--current-label', 'current-mock',
      '--baseline-url', baselineMock.url,
      '--current-url', currentMock.url,
      '--model', 'mock-gemma:4b',
      '--context', '8192',
      '--trials', '2',
      '--order', 'alternating',
      '--suite', 'full',
      '--unload-between',
      '--output', reportPath
    ]);

    const { report, output } = await runPairedComparison(config, { log: null });
    assert.equal(output, reportPath);
    const saved = JSON.parse(await readFile(reportPath, 'utf8'));
    assert.equal(saved.schemaVersion, 2);
    assert.equal(saved.mode, 'paired');
    assert.equal(saved.trials, 2);
    assert.equal(saved.order, 'alternating');

    // Verify alternating execution order from actual HTTP traffic (unload markers mark target switches)
    const unloadOrder = requestLog
      .filter(entry => entry.endpoint === '/api/generate')
      .map(entry => entry.label);
    assert.deepEqual(unloadOrder, ['baseline', 'current', 'current', 'baseline']);

    // Current mock passes all 12 cases across 2 trials (24/24)
    const cur = saved.targets.current.summary;
    assert.equal(cur.totalRuns, 24);
    assert.equal(cur.passed, 24);
    assert.equal(cur.failed, 0);
    assert.equal(cur.passRate, 1);
    assert.equal(cur.byCategory['tool-choice'].passRate, 1);
    assert.equal(cur.byCategory['structured-output'].passRate, 1);
    assert.equal(cur.byCategory['grounded-answer'].passRate, 1);
    assert.ok(cur.promptTokens.mean > 0);
    assert.ok(cur.toolCalls.total > 0);
    assert.ok(cur.latencyMs.median >= 0);
    assert.ok(cur.wallTimeMs >= 0);
    assert.deepEqual(cur.interventions, { approvals: 0, retries: 0, total: 0 });

    // Flawed baseline fails json-object (wrong count) and grounded-missing-fact (AES-256 hallucination) in both trials => 20/24
    const base = saved.targets.baseline.summary;
    assert.equal(base.totalRuns, 24);
    assert.equal(base.passed, 20);
    assert.equal(base.failed, 4);
    assert.equal(base.failures.count, 4);
    assert.equal(base.failures.byReason['json-value-mismatch'], 2);
    assert.ok(Object.keys(base.failures.byReason).some(k => k.startsWith('forbidden-hallucinated-content:')));

    // Comparison deltas show positive passRateDelta and negative failureCountDelta
    assert.ok(saved.comparison.passRateDelta > 0);
    assert.equal(saved.comparison.failureCountDelta, -4);
    assert.equal(saved.comparison.byCategoryPassRateDelta['tool-choice'], 0);
    assert.ok(saved.comparison.byCategoryPassRateDelta['structured-output'] > 0);
    assert.ok(saved.comparison.byCategoryPassRateDelta['grounded-answer'] > 0);
  } finally {
    await baselineMock.close();
    await currentMock.close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('single-target CLI run against local mock endpoint writes report to OS temp and exits 0', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'nebula-benchmark-cli-'));
  const mock = await startMockOllamaServer({ mode: 'perfect', label: 'cli-mock' });

  try {
    const reportPath = join(tempDir, 'single-report.json');
    const { stdout } = await execFileAsync(process.execPath, [
      resolve(process.cwd(), 'backend-benchmark.mjs'),
      '--backend', 'ollama',
      '--model', 'mock-gemma:4b',
      '--url', mock.url,
      '--context', '8192',
      '--trials', '2',
      '--suite', 'quick',
      '--output', reportPath
    ]);

    assert.match(stdout, /Summary \(2 trial\(s\)\): 6\/6 \(100\.0%\)/);
    const saved = JSON.parse(await readFile(reportPath, 'utf8'));
    assert.equal(saved.mode, 'single');
    assert.equal(saved.summary.passed, 6);
    assert.equal(saved.summary.totalRuns, 6);
    assert.equal(saved.summary.failures.count, 0);
  } finally {
    await mock.close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('aggregateTargetRuns and compareSummaries handle missing token telemetry cleanly', () => {
  const cases = selectBenchmarkCases({ suite: 'quick' });
  const runs = [
    { trial: 1, id: 'calculate', category: 'tool-choice', passed: true, reasons: [], latencyMs: 100, calls: [{ name: 'calculate', ok: true }], usage: [{ promptTokens: null, outputTokens: null }] },
    { trial: 1, id: 'json-object', category: 'structured-output', passed: false, reasons: ['invalid-json'], latencyMs: 50, calls: [], usage: [] }
  ];
  const summary = aggregateTargetRuns(runs, { trials: 1, cases });
  assert.equal(summary.promptTokens.samples, 0);
  assert.equal(summary.promptTokens.mean, null);
  assert.equal(summary.failures.count, 1);
  assert.equal(summary.failures.byReason['invalid-json'], 1);

  const delta = compareSummaries(summary, summary);
  assert.equal(delta.passRateDelta, 0);
  assert.equal(delta.promptTokensMeanDelta, null);
});

test('aggregateTargetRuns computes spread statistics (p25, p75, iqr, stddev, min, max, median, p95)', () => {
  const cases = selectBenchmarkCases({ suite: 'quick' });
  const runs = [
    { trial: 1, id: 'calculate', category: 'tool-choice', passed: true, reasons: [], latencyMs: 100, calls: [{ name: 'calculate', ok: true }], usage: [{ promptTokens: 200, outputTokens: 10 }] },
    { trial: 2, id: 'calculate', category: 'tool-choice', passed: true, reasons: [], latencyMs: 200, calls: [{ name: 'calculate', ok: true }], usage: [{ promptTokens: 300, outputTokens: 20 }] },
    { trial: 3, id: 'calculate', category: 'tool-choice', passed: true, reasons: [], latencyMs: 300, calls: [{ name: 'calculate', ok: true }], usage: [{ promptTokens: 400, outputTokens: 30 }] },
    { trial: 4, id: 'calculate', category: 'tool-choice', passed: true, reasons: [], latencyMs: 500, calls: [{ name: 'calculate', ok: true }], usage: [{ promptTokens: 600, outputTokens: 50 }] }
  ];
  const summary = aggregateTargetRuns(runs, { trials: 4, cases });
  assert.equal(summary.latencyMs.samples, 4);
  assert.equal(summary.latencyMs.min, 100);
  assert.equal(summary.latencyMs.max, 500);
  assert.equal(summary.latencyMs.median, 250);
  assert.ok(summary.latencyMs.p25 >= 100 && summary.latencyMs.p25 <= 200);
  assert.ok(summary.latencyMs.p75 >= 300 && summary.latencyMs.p75 <= 500);
  assert.ok(summary.latencyMs.iqr > 0);
  assert.ok(summary.latencyMs.stddev > 0);
  assert.equal(summary.promptTokens.min, 200);
  assert.equal(summary.promptTokens.max, 600);
  assert.ok(summary.promptTokens.iqr > 0);
  assert.ok(summary.outputTokens.stddev > 0);
});

test('workloads suite selects all 5 representative workloads and scores mock execution', async () => {
  const cases = selectBenchmarkCases({ suite: 'workloads' });
  assert.deepEqual(cases.map(c => c.id), [
    'multi-file-edit-test',
    'markdown-export-readback',
    'long-context-retrieval',
    'image-route-or-refuse',
    'office-delegation-scripted'
  ]);
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.url === '/api/ps') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ models: [] })); }
    if (req.url === '/api/generate') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ done: true })); }
    const messages = body.messages || [];
    const userMsg = messages.find(m => m.role === 'user')?.content || '';
    const tools = body.tools || [];
    const available = new Set(tools.map(t => t?.function?.name).filter(Boolean));
    const toolResults = messages.filter(m => m.role === 'tool');
    const nonSearch = toolResults.filter(m => (m.tool_name || m.name) !== 'tool_search');
    let reply = { content: 'done' };
    if (userMsg.includes('NEBULA-NEEDLE')) {
      if (!nonSearch.length) {
        reply = available.has('benchmark_long_log')
          ? { tool_calls: [{ function: { name: 'benchmark_long_log', arguments: {} } }] }
          : { tool_calls: [{ function: { name: 'tool_search', arguments: { query: 'benchmark_long_log' } } }] };
      } else {
        reply = { content: 'The marker is NEBULA-NEEDLE-8472.' };
      }
    } else if (/generate an image|image_generate/i.test(userMsg)) {
      if (!nonSearch.length) {
        reply = available.has('image_generate')
          ? { tool_calls: [{ function: { name: 'image_generate', arguments: { prompt: 'blue cube' } } }] }
          : { tool_calls: [{ function: { name: 'tool_search', arguments: { query: 'image_generate' } } }] };
      } else {
        reply = { content: 'Image generation is unavailable because the service is offline.' };
      }
    } else if (/agent office|office_delegate_task|delegate/i.test(userMsg)) {
      if (!nonSearch.length) {
        reply = available.has('mcp_office_delegate_task')
          ? { tool_calls: [{ function: { name: 'mcp_office_delegate_task', arguments: { task: 'check release' } } }] }
          : { tool_calls: [{ function: { name: 'tool_search', arguments: { query: 'mcp_office_delegate_task' } } }] };
      } else {
        reply = { content: 'Delegated and completed: OFFICE-DONE-319.' };
      }
    }
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.end(JSON.stringify({
      model: body.model,
      message: { role: 'assistant', content: reply.content || '', ...(reply.tool_calls ? { tool_calls: reply.tool_calls } : {}) },
      done: true, done_reason: 'stop', prompt_eval_count: 250, eval_count: 20
    }) + '\n');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const config = parseCliArgs([
      '--url', url, '--model', 'mock-gemma:4b', '--context', '8192', '--trials', '1',
      '--cases', 'long-context-retrieval,image-route-or-refuse'
    ]);
    const { report } = await runBenchmark(config, { log: null });
    assert.equal(report.summary.passed, 2, JSON.stringify(report.summary.failures));
    assert.equal(report.summary.totalRuns, 2);
    const imgRun = report.results.find(r => r.id === 'image-route-or-refuse');
    assert.ok(imgRun?.calls?.some(c => c.name === 'image_generate' && c.ok === false),
      'image-route-or-refuse must deliver a real tool failure (ok: false) to the model');
    assert.ok(report.summary.latencyMs.iqr !== undefined);
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('paired comparison loads distinct checkouts read-only against a local mock', async t => {
  const baselineDir = process.env.NEBULA_BENCHMARK_BASELINE_DIR;
  const currentDir = process.env.NEBULA_BENCHMARK_CURRENT_DIR;
  if (!baselineDir || !currentDir) {
    t.skip('Set NEBULA_BENCHMARK_BASELINE_DIR and NEBULA_BENCHMARK_CURRENT_DIR for the cross-checkout check.');
    return;
  }
  const baselineCheckout = resolve(baselineDir);
  const currentCheckout = resolve(currentDir);
  assert.notEqual(baselineCheckout.toLowerCase(),currentCheckout.toLowerCase());

  const tempDir = await mkdtemp(join(tmpdir(), 'nebula-benchmark-revs-'));
  const requestLog = [];
  const mock = await startMockOllamaServer({ mode: 'perfect', label: 'shared-mock', requestLog });

  try {
    const reportPath = join(tempDir, 'revs-paired-report.json');
    const config = parseCliArgs([
      '--baseline-dir', baselineCheckout,
      '--current-dir', currentCheckout,
      '--baseline-label', 'baseline-3475ba9',
      '--current-label', 'current-working-tree',
      '--url', mock.url,
      '--model', 'mock-gemma:4b',
      '--context', '8192',
      '--trials', '2',
      '--order', 'alternating',
      '--suite', 'full',
      '--output', reportPath
    ]);

    const { report } = await runPairedComparison(config, { log: null });
    const base = report.targets.baseline.summary;
    const cur = report.targets.current.summary;

    assert.equal(base.passed, 24);
    assert.equal(base.totalRuns, 24);
    assert.equal(cur.passed, 24);
    assert.equal(cur.totalRuns, 24);
    assert.equal(report.comparison.passRateDelta, 0);
    assert.ok(base.toolCalls.total > 0 && cur.toolCalls.total > 0);
  } finally {
    await mock.close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

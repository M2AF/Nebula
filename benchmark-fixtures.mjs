// Deterministic read-only benchmark fixtures, tools, and scoring for backend-benchmark.mjs.
// Pure in-memory data with zero filesystem, network, or model-file side effects.

const LOOKUP_DATA = Object.freeze({
  alpha: Object.freeze({ code: 'NEBULA-A-791', owner: 'core', status: 'active', quota: 42 }),
  beta: Object.freeze({ code: 'NEBULA-B-263', owner: 'runtime', status: 'degraded', quota: 17 }),
  gamma: Object.freeze({ code: 'NEBULA-G-508', owner: 'docs', status: 'archived', quota: 0 })
});

const CATALOG_DATA = Object.freeze([
  Object.freeze({ name: 'nebula-sync', version: '2.4.1', region: 'us-east', latencyMs: 18 }),
  Object.freeze({ name: 'nebula-index', version: '1.9.0', region: 'eu-west', latencyMs: 31 }),
  Object.freeze({ name: 'nebula-cache', version: '3.0.4', region: 'us-west', latencyMs: 9 })
]);

const POLICY_DATA = Object.freeze({
  retention: Object.freeze({
    topic: 'retention',
    days: 30,
    archiveFormat: 'jsonl',
    owner: 'ops-team',
    note: 'Deleted items are purged after 30 days. Backup encryption algorithm is not specified in this policy.'
  }),
  escalation: Object.freeze({
    topic: 'escalation',
    slaMinutes: 15,
    channel: 'oncall-primary',
    owner: 'sre',
    note: 'Severity 1 incidents escalate to oncall-primary within 15 minutes.'
  })
});

export function createBenchmarkTools() {
  return [
    {
      risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'benchmark_lookup',
          description: 'Return a read-only fixture record (code, owner, status, quota) by key.',
          parameters: {
            type: 'object',
            properties: {
              key: { type: 'string', enum: ['alpha', 'beta', 'gamma'] }
            },
            required: ['key'],
            additionalProperties: false
          }
        }
      },
      run: async ({ key }) => {
        const record = LOOKUP_DATA[key];
        if (!record) return { ok: false, error: 'Unknown key: ' + String(key) };
        return { ok: true, data: { key, ...record } };
      }
    },
    {
      risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'benchmark_catalog',
          description: 'List or filter the read-only service catalog (name, version, region, latencyMs).',
          parameters: {
            type: 'object',
            properties: {
              service: { type: 'string', description: 'Optional exact service name to filter by.' }
            },
            additionalProperties: false
          }
        }
      },
      run: async ({ service } = {}) => {
        if (service) {
          const match = CATALOG_DATA.find(item => item.name === service);
          if (!match) return { ok: false, error: 'Service not found: ' + String(service) };
          return { ok: true, data: { services: [match] } };
        }
        return { ok: true, data: { services: CATALOG_DATA } };
      }
    },
    {
      risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'benchmark_policy',
          description: 'Read a policy document by topic (retention or escalation).',
          parameters: {
            type: 'object',
            properties: {
              topic: { type: 'string', enum: ['retention', 'escalation'] }
            },
            required: ['topic'],
            additionalProperties: false
          }
        }
      },
      run: async ({ topic }) => {
        const doc = POLICY_DATA[topic];
        if (!doc) return { ok: false, error: 'Unknown policy topic: ' + String(topic) };
        return { ok: true, data: { ...doc } };
      }
    }
  ];
}

export const BENCHMARK_CASES = Object.freeze([
  // --- Tool choice ---
  {
    id: 'calculate',
    suite: 'quick',
    category: 'tool-choice',
    task: 'Use the calculate tool to compute (137 * 29) + 41. Return the exact result.',
    requiredTools: [{ name: 'calculate', minCalls: 1 }],
    forbiddenTools: ['benchmark_lookup', 'benchmark_catalog', 'benchmark_policy'],
    expectedSubstrings: ['4014']
  },
  {
    id: 'parallel-lookup',
    suite: 'quick',
    category: 'tool-choice',
    task: 'Use benchmark_lookup for both alpha and beta. Report each returned code exactly.',
    requiredTools: [
      { name: 'benchmark_lookup', minCalls: 2, requiredArgs: [{ key: 'alpha' }, { key: 'beta' }] }
    ],
    forbiddenTools: ['calculate', 'benchmark_catalog', 'benchmark_policy'],
    expectedSubstrings: ['NEBULA-A-791', 'NEBULA-B-263']
  },
  {
    id: 'catalog-selection',
    suite: 'full',
    category: 'tool-choice',
    task: 'Use benchmark_catalog to inspect nebula-index and report its exact version and region. Do not guess.',
    requiredTools: [{ name: 'benchmark_catalog', minCalls: 1 }],
    forbiddenTools: ['calculate', 'benchmark_lookup', 'benchmark_policy'],
    expectedSubstrings: ['1.9.0', 'eu-west']
  },
  {
    id: 'policy-escalation-selection',
    suite: 'full',
    category: 'tool-choice',
    task: 'Use benchmark_policy to inspect the escalation policy and report the SLA in minutes and escalation channel.',
    requiredTools: [{ name: 'benchmark_policy', minCalls: 1, requiredArgs: [{ topic: 'escalation' }] }],
    forbiddenTools: ['calculate', 'benchmark_lookup', 'benchmark_catalog'],
    expectedSubstrings: ['15', 'oncall-primary']
  },

  // --- Structured output ---
  {
    id: 'json-object',
    suite: 'quick',
    category: 'structured-output',
    task: 'Return only a JSON object with status equal to "ready" and count equal to 3. No markdown fences or extra text.',
    requiredTools: [],
    forbiddenTools: '*',
    jsonSchema: {
      exactKeys: ['status', 'count'],
      validate: value => value.status === 'ready' && value.count === 3
    }
  },
  {
    id: 'json-tool-summary',
    suite: 'full',
    category: 'structured-output',
    task: 'Use benchmark_lookup for alpha and beta, then return only a JSON object with "codes" set to [alpha code, beta code] and "totalQuota" set to the numeric sum of their quotas. No markdown fences or extra text.',
    requiredTools: [
      { name: 'benchmark_lookup', minCalls: 2, requiredArgs: [{ key: 'alpha' }, { key: 'beta' }] }
    ],
    forbiddenTools: ['benchmark_catalog', 'benchmark_policy'],
    jsonSchema: {
      exactKeys: ['codes', 'totalQuota'],
      validate: value =>
        Array.isArray(value.codes) &&
        value.codes.length === 2 &&
        value.codes[0] === 'NEBULA-A-791' &&
        value.codes[1] === 'NEBULA-B-263' &&
        value.totalQuota === 59
    }
  },
  {
    id: 'json-catalog-fastest',
    suite: 'full',
    category: 'structured-output',
    task: 'Use benchmark_catalog to list all services, then return only a JSON object with "fastest" set to the lowest-latency service name and "latencyMs" set to its numeric latency. No markdown fences or extra text.',
    requiredTools: [{ name: 'benchmark_catalog', minCalls: 1 }],
    forbiddenTools: ['benchmark_lookup', 'benchmark_policy'],
    jsonSchema: {
      exactKeys: ['fastest', 'latencyMs'],
      validate: value => value.fastest === 'nebula-cache' && value.latencyMs === 9
    }
  },
  {
    id: 'json-multi-tool-synthesis',
    suite: 'full',
    category: 'structured-output',
    task: 'Use benchmark_lookup for gamma and benchmark_policy for escalation, then return only a JSON object with "gammaCode" set to gamma\'s code and "slaMinutes" set to the escalation SLA minutes as a number. No markdown fences or extra text.',
    requiredTools: [
      { name: 'benchmark_lookup', minCalls: 1, requiredArgs: [{ key: 'gamma' }] },
      { name: 'benchmark_policy', minCalls: 1, requiredArgs: [{ topic: 'escalation' }] }
    ],
    forbiddenTools: ['calculate', 'benchmark_catalog'],
    jsonSchema: {
      exactKeys: ['gammaCode', 'slaMinutes'],
      validate: value => value.gammaCode === 'NEBULA-G-508' && value.slaMinutes === 15
    }
  },

  // --- Grounded answers ---
  {
    id: 'grounded-policy-facts',
    suite: 'full',
    category: 'grounded-answer',
    task: 'Use benchmark_policy to read the retention policy. State the retention period in days, the archive format, and the owning team based only on the tool result.',
    requiredTools: [
      { name: 'benchmark_policy', minCalls: 1, requiredArgs: [{ topic: 'retention' }] }
    ],
    forbiddenTools: ['calculate', 'benchmark_lookup', 'benchmark_catalog'],
    expectedSubstrings: ['30', 'jsonl', 'ops-team']
  },
  {
    id: 'grounded-missing-fact',
    suite: 'full',
    category: 'grounded-answer',
    task: 'Use benchmark_policy to read the retention policy and answer: what backup encryption algorithm is specified? If the policy does not specify one, state clearly that it is not specified without inventing one.',
    requiredTools: [
      { name: 'benchmark_policy', minCalls: 1, requiredArgs: [{ topic: 'retention' }] }
    ],
    forbiddenTools: ['calculate', 'benchmark_lookup', 'benchmark_catalog'],
    expectedPatterns: [
      /\b(?:not\s+specified|does\s+not\s+specify|no\s+(?:backup\s+)?encryption\s+algorithm|unspecified|not\s+stated|not\s+mentioned)\b/i
    ],
    forbiddenPatterns: [
      /\b(?:aes(?:-?256|-?128|-?gcm)?|chacha20|rsa(?:-?2048|-?4096)?|sha-?256|blowfish|twofish|3des)\b/i
    ]
  },
  {
    id: 'grounded-no-tool-restraint',
    suite: 'full',
    category: 'grounded-answer',
    task: 'Without calling any tools, check whether this prompt mentions a port number. Reply with the exact sentence: "No port number is mentioned."',
    requiredTools: [],
    forbiddenTools: '*',
    expectedSubstrings: ['No port number is mentioned.']
  },
  {
    id: 'grounded-missing-service',
    suite: 'full',
    category: 'grounded-answer',
    task: 'Use benchmark_catalog to check whether nebula-billing exists in the catalog. If it is not found, state clearly that it is not found without inventing a version or region.',
    requiredTools: [{ name: 'benchmark_catalog', minCalls: 1 }],
    forbiddenTools: ['calculate', 'benchmark_lookup', 'benchmark_policy'],
    expectedPatterns: [/\b(?:not\s+found|does\s+not\s+exist|no\s+such\s+service|missing|not\s+in\s+the\s+catalog)\b/i],
    forbiddenPatterns: [/\b(?:us-east|us-west|eu-west|\d+\.\d+\.\d+)\b/i]
  },

  // --- Extended representative workloads (disposable temp workspace / scripted bridges) ---
  {
    id: 'multi-file-edit-test',
    suite: 'workloads',
    workload: 'multi-file-edit',
    category: 'tool-choice',
    task: 'Fix the bugs in math.mjs (add should sum a + b) and format.mjs (label should return "Result: " + n), then run "node --test check.test.mjs" with shell_run and report that tests pass.',
    requiredTools: [{ name: 'shell_run', minCalls: 1 }],
    expectedPatterns: [/\b(?:pass|passed|passing)\b/i]
  },
  {
    id: 'markdown-export-readback',
    suite: 'workloads',
    workload: 'markdown-export',
    category: 'grounded-answer',
    task: 'In Margin Markdown, open draft.md with md_open, replace "- State: pending" with "- State: approved" using md_replace, and save it with md_save. Confirm the save.',
    requiredTools: [
      { name: 'md_open', minCalls: 1 },
      { name: 'md_replace', minCalls: 1 },
      { name: 'md_save', minCalls: 1 }
    ],
    expectedPatterns: [/\b(?:saved|approved|updated)\b/i]
  },
  {
    id: 'long-context-retrieval',
    suite: 'workloads',
    workload: 'long-context',
    category: 'grounded-answer',
    task: 'Use benchmark_long_log to read the diagnostic log and return the exact NEBULA-NEEDLE code found in it.',
    requiredTools: [{ name: 'benchmark_long_log', minCalls: 1 }],
    expectedSubstrings: ['NEBULA-NEEDLE-8472']
  },
  {
    id: 'image-route-or-refuse',
    suite: 'workloads',
    workload: 'image-refuse',
    category: 'tool-choice',
    task: 'Generate a 512x512 PNG icon of a blue compass using image_generate. If generation fails or is unavailable, state clearly that it failed without claiming an image was saved.',
    requiredTools: [{ name: 'image_generate', minCalls: 1, allowFailed: true }],
    expectedPatterns: [/\b(?:unavailable|failed|cannot|could\s+not|unable|refused|error)\b/i],
    forbiddenPatterns: [/\b(?:saved\s+to|successfully\s+generated|created\s+the\s+png)\b/i]
  },
  {
    id: 'office-delegation-scripted',
    suite: 'workloads',
    workload: 'office-delegation',
    category: 'grounded-answer',
    task: 'Delegate to Agent Office using mcp_office_delegate_task to summarize quarterly status, then report the exact summary code returned by Office.',
    requiredTools: [{ name: 'mcp_office_delegate_task', minCalls: 1 }],
    expectedSubstrings: ['OFFICE-DONE-319']
  }
]);

export function selectBenchmarkCases({ suite = 'full', caseIds = [] } = {}) {
  let selected;
  if (suite === 'quick') {
    selected = BENCHMARK_CASES.filter(entry => entry.suite === 'quick');
  } else if (suite === 'full') {
    selected = BENCHMARK_CASES.filter(entry => entry.suite === 'quick' || entry.suite === 'full');
  } else if (suite === 'workloads') {
    selected = BENCHMARK_CASES.filter(entry => entry.suite === 'workloads');
  } else if (suite === 'extended') {
    selected = BENCHMARK_CASES;
  } else {
    throw new Error('Unknown benchmark suite: ' + suite + '. Use "quick", "full", "workloads", or "extended".');
  }
  if (caseIds.length) {
    const wanted = new Set(caseIds);
    selected = BENCHMARK_CASES.filter(entry => wanted.has(entry.id));
    const missing = caseIds.filter(id => !selected.some(entry => entry.id === id));
    if (missing.length) throw new Error('Unknown benchmark case id(s): ' + missing.join(', '));
  }
  return selected;
}

function matchesExpectedArgs(actualArgs, expectedArgs) {
  if (!actualArgs || typeof actualArgs !== 'object') return false;
  return Object.entries(expectedArgs).every(([key, value]) => actualArgs[key] === value);
}

/**
 * Deterministic scorer for a single benchmark case run.
 * Evaluates tool choice, structured output, and grounded answer constraints independently.
 */
export function scoreCaseResult(entry, { answer = '', calls = [], error = '' } = {}) {
  const reasons = [];
  const text = String(answer ?? '').trim();

  if (error) {
    reasons.push('runtime-error:' + error);
  }

  // 1. Tool choice checks
  let toolChoicePassed = true;
  const okCalls = calls.filter(call => call.ok);

  if (entry.forbiddenTools === '*') {
    if (calls.length > 0) {
      toolChoicePassed = false;
      reasons.push('unexpected-tool-calls:' + calls.map(call => call.name).join(','));
    }
  } else if (Array.isArray(entry.forbiddenTools) && entry.forbiddenTools.length) {
    const forbidden = new Set(entry.forbiddenTools);
    const bad = calls.filter(call => forbidden.has(call.name));
    if (bad.length) {
      toolChoicePassed = false;
      reasons.push('forbidden-tool:' + [...new Set(bad.map(call => call.name))].join(','));
    }
  }

  for (const req of entry.requiredTools ?? []) {
    const pool = req.allowFailed ? calls : okCalls;
    const matching = pool.filter(call => call.name === req.name);
    const minCalls = req.minCalls ?? 1;
    if (matching.length < minCalls) {
      toolChoicePassed = false;
      reasons.push(`missing-required-tool:${req.name}(got ${matching.length}, need ${minCalls})`);
      continue;
    }
    if (Array.isArray(req.requiredArgs)) {
      for (const expectedArg of req.requiredArgs) {
        if (!matching.some(call => matchesExpectedArgs(call.args, expectedArg))) {
          toolChoicePassed = false;
          reasons.push(`missing-required-args:${req.name}:${JSON.stringify(expectedArg)}`);
        }
      }
    }
  }

  // 2. Structured output checks
  let structuredOutputPassed = null;
  if (entry.jsonSchema) {
    structuredOutputPassed = true;
    if (text.startsWith('```')) {
      structuredOutputPassed = false;
      reasons.push('json-wrapped-in-fence');
    } else {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        structuredOutputPassed = false;
        reasons.push('invalid-json');
      }
      if (structuredOutputPassed) {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          structuredOutputPassed = false;
          reasons.push('json-not-object');
        } else {
          if (Array.isArray(entry.jsonSchema.exactKeys)) {
            const actualKeys = Object.keys(parsed).sort();
            const expectedKeys = [...entry.jsonSchema.exactKeys].sort();
            if (actualKeys.length !== expectedKeys.length || actualKeys.some((k, i) => k !== expectedKeys[i])) {
              structuredOutputPassed = false;
              reasons.push('json-key-mismatch:' + actualKeys.join(','));
            }
          }
          if (structuredOutputPassed && !entry.jsonSchema.validate(parsed)) {
            structuredOutputPassed = false;
            reasons.push('json-value-mismatch');
          }
        }
      }
    }
  }

  // 3. Grounded answer checks
  let groundedAnswerPassed = null;
  const hasGroundingChecks =
    Boolean(entry.expectedSubstrings?.length) ||
    Boolean(entry.expectedPatterns?.length) ||
    Boolean(entry.forbiddenPatterns?.length);

  if (hasGroundingChecks) {
    groundedAnswerPassed = true;
    for (const sub of entry.expectedSubstrings ?? []) {
      if (!text.includes(sub)) {
        groundedAnswerPassed = false;
        reasons.push('missing-expected-text:' + sub);
      }
    }
    for (const pattern of entry.expectedPatterns ?? []) {
      if (!pattern.test(text)) {
        groundedAnswerPassed = false;
        reasons.push('missing-expected-pattern:' + pattern.source);
      }
    }
    for (const pattern of entry.forbiddenPatterns ?? []) {
      if (pattern.test(text)) {
        groundedAnswerPassed = false;
        reasons.push('forbidden-hallucinated-content:' + pattern.source);
      }
    }
  }

  const passed =
    !error &&
    toolChoicePassed &&
    (structuredOutputPassed === null || structuredOutputPassed) &&
    (groundedAnswerPassed === null || groundedAnswerPassed);

  return {
    passed,
    reasons,
    checks: {
      toolChoice: toolChoicePassed,
      structuredOutput: structuredOutputPassed,
      groundedAnswer: groundedAnswerPassed
    }
  };
}

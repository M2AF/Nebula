// Checked workflows: a skill can split a job into short steps, each followed by a check that accepts the result or
// sends it back with what to fix (at most a few attempts). Small local models do much better on narrow steps with a
// strict gate than on one long instruction. Modelled on ADK's LoopAgent + checker pattern, run on the app's own loop.
//
// A skill declares its workflow in SKILL.md as a fenced block:
//   ```workflow
//   { "steps": [ { "id": "outline", "prompt": "Outline {{request}}", "output": "outline",
//                  "check": { "require": ["^# ", { "pattern": "^## Conclusion", "message": "a Conclusion section" }],
//                             "prompt": "Check {{outline}}. Reply ok, or retry and list what is missing.", "attempts": 3 } } ],
//     "result": "outline" }
//   ```
// Prompts can use {{request}}, {{context}} and the output of any earlier step.

const block = /```workflow[^\S\r\n]*\r?\n([\s\S]*?)\r?\n```/;
const placeholder = /\{\{\s*([A-Za-z_]\w*)\s*\}\}/g;
const name = /^[A-Za-z_]\w{0,40}$/;

/** Validate a workflow definition; returns it normalized or throws with a precise reason. */
export function validateWorkflow(workflow) {
  if (!workflow || typeof workflow !== 'object' || !Array.isArray(workflow.steps) || !workflow.steps.length) throw new Error('A workflow needs a non-empty "steps" list.');
  if (workflow.steps.length > 8) throw new Error('A workflow can have at most 8 steps.');
  const known = new Set(['request', 'context']);
  const steps = workflow.steps.map((step, index) => {
    const label = 'Step ' + (index + 1);
    if (!step || typeof step.prompt !== 'string' || !step.prompt.trim()) throw new Error(label + ' needs a "prompt".');
    const output = step.output ?? step.id;
    if (typeof output !== 'string' || !name.test(output)) throw new Error(label + ' needs an "output" name (letters, digits, underscore).');
    if (known.has(output)) throw new Error(label + ' reuses the name "' + output + '".');
    const uses = text => {
      for (const [, key] of String(text).matchAll(placeholder)) if (!known.has(key)) throw new Error(label + ' uses {{' + key + '}} before any step produces it.');
    };
    uses(step.prompt);
    let check;
    if (step.check) {
      const require = (step.check.require ?? []).map(rule => {
        const entry = typeof rule === 'string' ? { pattern: rule } : rule;
        // An empty pattern matches everything, which would let any output through.
        if (typeof entry?.pattern !== 'string' || !entry.pattern.trim()) throw new Error(label + ' has a require rule without a pattern.');
        try { new RegExp(entry.pattern, 'im'); } catch (error) { throw new Error(label + ' has an invalid require pattern: ' + error.message); }
        return { pattern: entry.pattern, message: entry.message || 'text matching ' + entry.pattern };
      });
      if (step.check.prompt !== undefined) {
        if (typeof step.check.prompt !== 'string' || !step.check.prompt.trim()) throw new Error(label + ' has a check "prompt" that is empty or not text.');
        known.add(output);
        uses(step.check.prompt);
        known.delete(output);
      }
      const attempts = Math.min(Math.max(Number.parseInt(step.check.attempts ?? 3, 10) || 3, 1), 5);
      if (!require.length && !step.check.prompt) throw new Error(label + ' has a check with neither "require" nor "prompt".');
      check = { require, prompt: step.check.prompt, attempts };
    }
    known.add(output);
    return { id: String(step.id ?? output), prompt: step.prompt, output, check };
  });
  const result = workflow.result ?? steps.at(-1).output;
  if (!known.has(result) || result === 'request' || result === 'context') throw new Error('"result" must name a step output.');
  return { steps, result };
}

/** Split a skill body into its workflow (if any) and the remaining instructions. */
export function parseWorkflow(body) {
  const match = block.exec(String(body ?? ''));
  if (!match) return { workflow: null, body: String(body ?? ''), error: null };
  const rest = (String(body).slice(0, match.index) + String(body).slice(match.index + match[0].length)).trim();
  try {
    return { workflow: validateWorkflow(JSON.parse(match[1])), body: rest, error: null };
  } catch (error) {
    return { workflow: null, body: rest, error: 'Workflow block ignored: ' + error.message };
  }
}

function fill(template, state) {
  return template.replace(placeholder, (all, key) => state[key] ?? '');
}

/** Strip the chatter small models wrap around a deliverable ("Here is the outline:" and a whole-reply code fence). */
export function cleanOutput(text) {
  let output = String(text ?? '').trim();
  output = output.replace(/^(?:sure[,!.]?\s*)?(?:here(?:'s| is) (?:the|your|a)[^\n:]{0,60}:)\s*\n+/i, '');
  const fenced = /^```[\w-]*\r?\n([\s\S]*?)\r?\n```$/.exec(output);
  return (fenced ? fenced[1] : output).trim();
}

/**
 * Read a checker reply: an "ok" with no sign of a problem passes; anything else is the list of fixes.
 * A reply that opens with "ok" or "pass" but also says retry, but, missing, fail or not ("Pass, but the intro is
 * missing", "OK, retry: …", "Pass/Fail: Fail") is a rejection.
 */
export function verdict(reply) {
  const text = String(reply ?? '').trim();
  if (/^\W*(?:ok|okay|pass(?:ed)?)\b/i.test(text) && !/\b(?:retry|but|however|missing|fail(?:s|ed|ure)?|not)\b/i.test(text)) return { ok: true };
  return { ok: false, feedback: text.replace(/^\W*retry\b[ \t]*[:\-–—]?\s*/i, '').trim() || 'The checker rejected this without saying why. Follow the step instructions exactly.' };
}

const stepSystem = 'You are one step of a checked workflow. Do only this step and output only what it asks for: ' +
  'no preamble, no closing remarks, no code fence around the whole answer.';
const checkSystem = 'You check one step of a workflow. Reply with exactly "ok" if the text meets every requirement. ' +
  'Otherwise reply "retry" followed by a short list of the specific problems to fix. Judge only against the requirements given.';

/**
 * Run a workflow. infer(messages, tools, { silent }) -> { content } (the agent's inference function).
 * onStep({ id, index, total, attempt, attempts, stage: 'writing'|'checking'|'retry'|'done', passed, feedback }).
 * Returns { result, state, steps: [{ id, attempts, passed, feedback }] }.
 */
export async function runWorkflow({ workflow, request, context = '', infer, signal, onStep }) {
  const { steps, result } = validateWorkflow(workflow);
  const state = { request: String(request ?? ''), context: String(context ?? '') };
  const report = [];
  for (const [index, step] of steps.entries()) {
    const attempts = step.check?.attempts ?? 1;
    let output = '';
    let feedback = '';
    let passed = !step.check;
    let attempt = 0;
    while (attempt < attempts) {
      attempt++;
      if (signal?.aborted) throw new Error('Workflow cancelled.');
      onStep?.({ id: step.id, index, total: steps.length, attempt, attempts, stage: attempt > 1 ? 'retry' : 'writing', feedback });
      const ask = fill(step.prompt, state) + (feedback
        ? '\n\nYour previous attempt was rejected. Fix these problems and output the full corrected result:\n' + feedback + '\n\nPrevious attempt:\n' + output
        : '');
      output = cleanOutput((await infer([{ role: 'system', content: stepSystem }, { role: 'user', content: ask }], [], { silent: true })).content);
      if (!step.check) break;
      const missing = !output ? ['The step produced no output.'] :
        step.check.require.filter(rule => !new RegExp(rule.pattern, 'im').test(output)).map(rule => 'Missing ' + rule.message + '.');
      if (missing.length) { feedback = missing.join('\n'); continue; }
      if (!step.check.prompt) { passed = true; feedback = ''; break; }
      if (signal?.aborted) throw new Error('Workflow cancelled.');
      onStep?.({ id: step.id, index, total: steps.length, attempt, attempts, stage: 'checking' });
      const checked = verdict((await infer([{ role: 'system', content: checkSystem }, { role: 'user', content: fill(step.check.prompt, { ...state, [step.output]: output }) }], [], { silent: true })).content);
      if (checked.ok) { passed = true; feedback = ''; break; }
      feedback = checked.feedback;
    }
    state[step.output] = output;
    report.push({ id: step.id, attempts: attempt, passed, ...(passed ? {} : { feedback }) });
    onStep?.({ id: step.id, index, total: steps.length, attempt, attempts, stage: 'done', passed, feedback: passed ? '' : feedback });
  }
  return { result: state[result], state, steps: report };
}

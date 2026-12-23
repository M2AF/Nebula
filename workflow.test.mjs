// Unit tests for checked workflows (ADK-style step + checker loops).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cleanOutput, parseWorkflow, runWorkflow, validateWorkflow, verdict } from './workflow.mjs';
import { SkillLibrary } from './skills.mjs';

/** Fake inference: answers step prompts and checker prompts from queues, recording every prompt. */
function scripted({ steps = [], checks = [] }) {
  const calls = [];
  const infer = async messages => {
    const checker = /You check one step/.test(messages[0].content);
    calls.push({ checker, prompt: messages[1].content });
    const next = (checker ? checks : steps).shift();
    if (next === undefined) throw new Error('unexpected ' + (checker ? 'check' : 'step') + ' call');
    return { content: next };
  };
  return { infer, calls };
}

const outlineFlow = {
  steps: [
    { id: 'outline', prompt: 'Outline: {{request}}', output: 'outline',
      check: { require: [{ pattern: '^## Conclusion', message: 'a Conclusion section' }], prompt: 'Check {{outline}} for {{request}}', attempts: 3 } },
    { id: 'post', prompt: 'Write from {{outline}}', output: 'post' }
  ]
};

test('validation explains broken workflows', () => {
  assert.throws(() => validateWorkflow({ steps: [] }), /non-empty "steps"/);
  assert.throws(() => validateWorkflow({ steps: [{ prompt: 'x {{later}}', output: 'a' }, { prompt: 'y', output: 'later' }] }), /uses \{\{later\}\} before/);
  assert.throws(() => validateWorkflow({ steps: [{ prompt: 'x', output: 'request' }] }), /reuses the name "request"/);
  assert.throws(() => validateWorkflow({ steps: [{ prompt: 'x', output: 'a', check: {} }] }), /neither "require" nor "prompt"/);
  assert.throws(() => validateWorkflow({ steps: [{ prompt: 'x', output: 'a', check: { require: ['('] } }] }), /invalid require pattern/);
  assert.throws(() => validateWorkflow({ steps: [{ prompt: 'x', output: 'a', check: { require: [{ message: 'a Conclusion' }] } }] }), /without a pattern/);
  assert.throws(() => validateWorkflow({ steps: [{ prompt: 'x', output: 'a', check: { require: [''] } }] }), /without a pattern/);
  assert.throws(() => validateWorkflow({ steps: [{ prompt: 'x', output: 'a', check: { prompt: '   ' } }] }), /empty or not text/);
  assert.throws(() => validateWorkflow({ steps: [{ prompt: 'x', output: 'a', check: { prompt: true } }] }), /empty or not text/);
  assert.throws(() => validateWorkflow({ steps: [{ prompt: 'x', output: 'a' }], result: 'nope' }), /"result" must name/);
  const ok = validateWorkflow(outlineFlow);
  assert.equal(ok.result, 'post');
  assert.equal(ok.steps[0].check.attempts, 3);
});

test('a step that passes its rules and checker runs once, and outputs flow into later steps', async () => {
  const { infer, calls } = scripted({ steps: ['# T\n## Conclusion\n- end', 'The post'], checks: ['ok'] });
  const events = [];
  const out = await runWorkflow({ workflow: outlineFlow, request: 'cats', infer, onStep: info => events.push(info.id + ':' + info.stage) });
  assert.equal(out.result, 'The post');
  assert.deepEqual(out.steps, [{ id: 'outline', attempts: 1, passed: true }, { id: 'post', attempts: 1, passed: true }]);
  assert.equal(calls[0].prompt, 'Outline: cats');
  assert.equal(calls[1].prompt, 'Check # T\n## Conclusion\n- end for cats');
  assert.equal(calls[2].prompt, 'Write from # T\n## Conclusion\n- end');
  assert.deepEqual(events, ['outline:writing', 'outline:checking', 'outline:done', 'post:writing', 'post:done']);
});

test('a failed rule retries without spending a checker call, and the feedback reaches the next attempt', async () => {
  const { infer, calls } = scripted({ steps: ['# T\n- no ending', '# T\n## Conclusion\n- end', 'Post'], checks: ['OK.'] });
  const out = await runWorkflow({ workflow: outlineFlow, request: 'cats', infer });
  assert.equal(out.steps[0].attempts, 2);
  assert.equal(calls.filter(call => call.checker).length, 1, 'rules are checked before the model checker');
  assert.match(calls[1].prompt, /rejected[\s\S]*Missing a Conclusion section\.[\s\S]*Previous attempt:\n# T\n- no ending/);
});

test('checker feedback drives retries, and a step still failing after every attempt is reported, not fatal', async () => {
  const { infer, calls } = scripted({
    steps: ['# A\n## Conclusion', '# B\n## Conclusion', '# C\n## Conclusion', 'Post'],
    checks: ['retry: sections repeat each other', 'Retry - still repetitive', 'retry\n- intro missing']
  });
  const out = await runWorkflow({ workflow: outlineFlow, request: 'cats', infer });
  assert.deepEqual(out.steps[0], { id: 'outline', attempts: 3, passed: false, feedback: '- intro missing' });
  assert.equal(out.state.outline, '# C\n## Conclusion', 'the last attempt is kept');
  assert.match(calls[2].prompt, /sections repeat each other/);
  assert.equal(out.result, 'Post');
});

test('checker verdicts and output cleanup tolerate small-model chatter', () => {
  assert.deepEqual(verdict('ok'), { ok: true });
  assert.deepEqual(verdict('**OK** - looks good'), { ok: true });
  assert.equal(verdict('Okay, but the intro is missing').ok, false);
  assert.equal(verdict('retry: add a conclusion').feedback, 'add a conclusion');
  // Found by Gemini Neon's review: replies that open with ok/pass but still reject.
  for (const reply of ['Pass, but missing the conclusion', 'OK, retry: missing conclusion', 'Passed 2 of 4 requirements. Retry: add sections', 'Pass/Fail: Fail', 'OK however the intro is weak']) {
    assert.equal(verdict(reply).ok, false, reply);
  }
  assert.equal(verdict('OK, no issues found.').ok, true);
  assert.equal(verdict('Passed.').ok, true);
  assert.equal(verdict('The outline lacks sections').feedback, 'The outline lacks sections');
  assert.equal(cleanOutput('Here is the outline:\n\n# Title'), '# Title');
  assert.equal(cleanOutput('```markdown\n# Title\n```'), '# Title');
  assert.equal(cleanOutput('# Title\n```js\nx\n```'), '# Title\n```js\nx\n```', 'inner code fences stay');
});

test('a skill with a workflow block gets workflow_run, and Gemma sees an instruction instead of the JSON', async () => {
  const content = '---\nname: demo\ndescription: Demo\n---\n# Demo\nUse it.\n\n```workflow\n' + JSON.stringify(outlineFlow) + '\n```\n';
  const library = new SkillLibrary();
  library.set({ demo: { content }, plain: { content: '---\nname: plain\ndescription: Plain\n---\nNo workflow.' } });
  const demo = library.get('demo');
  assert.ok(demo.workflow);
  assert.doesNotMatch(demo.body, /```workflow/);
  assert.match(demo.body, /Call workflow_run with name "demo"/);
  assert.deepEqual(library.agentTools().map(tool => tool.definition.function.name), ['skill_load', 'skill_read_file'], 'no workflow tool without inference');
  const { infer } = scripted({ steps: ['# T\n## Conclusion', 'Final post'], checks: ['ok'] });
  const steps = [];
  const [run] = library.agentTools({ infer, onWorkflowStep: (name, info) => steps.push(name + ':' + info.stage) });
  assert.equal(run.definition.function.name, 'workflow_run');
  const result = await run.run({ name: 'demo', request: 'cats' });
  assert.equal(result.data.result, 'Final post');
  assert.match(result.data.note, /Every step passed/);
  assert.ok(steps.includes('demo:done'));
  await assert.rejects(run.run({ name: 'plain', request: 'x' }), /has no workflow/);
  const broken = new SkillLibrary();
  broken.set({ bad: { content: '---\nname: bad\n---\n```workflow\n{"steps": []}\n```' } });
  assert.match(broken.get('bad').workflowError, /Workflow block ignored/);
});

test('the bundled blog-post workflow is valid and its rules match a well-formed outline', async () => {
  const { workflow, error } = parseWorkflow(await readFile(new URL('./skills/blog-post/SKILL.md', import.meta.url), 'utf8'));
  assert.equal(error, null);
  const rules = workflow.steps[0].check.require.map(rule => new RegExp(rule.pattern, 'im'));
  const good = '# Title\n## Introduction\n- a\n## One\n- b\n## Two\n- c\n## Three\n- d\n## Four\n- e\n## Conclusion\n- f';
  assert.ok(rules.every(rule => rule.test(good)));
  const short = good.replace('## Four\n- e\n', '');
  assert.equal(rules.filter(rule => !rule.test(short)).length, 1, 'three main sections fail only the section-count rule');
  // The post may open with plain introduction paragraphs (how Gemma naturally writes) or an Introduction heading.
  const postRules = workflow.steps[1].check.require.map(rule => new RegExp(rule.pattern, 'im'));
  const body = ' word'.repeat(420);
  const natural = '# Rest Your Meat\n\nYou pulled the steak off the heat.' + body + '\n\n## Why It Works\nText.\n\n## Conclusion\nRest it.';
  const headed = natural.replace('\n\nYou pulled', '\n\n## Introduction\n\nYou pulled');
  assert.ok(postRules.every(rule => rule.test(natural)), 'intro paragraphs without a heading pass');
  assert.ok(postRules.every(rule => rule.test(headed)), 'an Introduction heading also passes');
  assert.ok(!postRules[1].test('# Title\n\n## First Section\nText'), 'a post that jumps straight to a section fails the intro rule');
});

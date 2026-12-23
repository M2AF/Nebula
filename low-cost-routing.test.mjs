// Auto routing sends clearly cheap tasks away from the GPU: arithmetic to the calculator (no model at all) and simple
// chats to the configured CPU helper while another workload holds the GPU. Manual choices are never rerouted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { availableProfile, chooseProfile, cpuHelperConfigured, deterministicInfer, prepareAdaptiveRoute } from './agent-routing.mjs';
import { runAgent } from './agent.mjs';
import { isLightweightChat, standaloneMath } from './chat-context.mjs';

const settings = { model: 'gemma4:12b', fastModel: 'gemma4:e4b', cpuModel: 'qwen4:4b', cpuAdvisor: true, inferenceBackend: 'ollama', numPredict: 4096 };
const auto = task => ({ adaptive: true, simple: isLightweightChat(task) });

test('a message that is only arithmetic is answered by the calculator, without a model', async () => {
  for (const [task, expression, result] of [['Calculate 17 * 23 + 19.', '17 * 23 + 19', '410'], ['What is 0.1 + 0.2?', '0.1 + 0.2', '0.3'], ['2^10', '2^10', '1024']]) {
    const route = chooseProfile(settings, task, auto(task));
    assert.deepEqual(route.deterministic, { tool: 'calculate', expression, result }, task);
    assert.deepEqual(await availableProfile(settings, task, auto(task), async () => { throw new Error('the catalogue is not consulted'); }), route);
  }
  // Not arithmetic alone, or not computable: the normal route.
  for (const task of ['Calculate 17*23+19 and ask Qwen to check it', 'Edit app.py to calculate 17*23+19', '2026-12-05', '1/0'])
    assert.equal(chooseProfile(settings, task, auto(task)).deterministic, undefined, task);
  assert.equal(standaloneMath('What did I calculate earlier?'), null);
});

test('the calculator route runs through the agent loop: one receipt, no approval, the tool\'s own answer', async () => {
  const route = chooseProfile(settings, 'Calculate 17 × 23 + 19.', auto('Calculate 17 × 23 + 19.')).deterministic;
  const events = [];
  let approvals = 0;
  const answer = await runAgent({ task: 'Calculate 17 × 23 + 19.', settings, infer: deterministicInfer(route),
    record: async event => events.push(event), approve: async () => { approvals++; return false; } });
  assert.equal(answer, '17 × 23 + 19 = 410');
  assert.deepEqual(events.map(event => [event.name, event.result.ok, event.result.data?.result ?? event.result.result]), [['calculate', true, '410']]);
  assert.equal(approvals, 0);
});

test('manual and explicit model choices are never rerouted', () => {
  const task = 'Calculate 17 * 23 + 19';
  for (const [options, chosen] of [
    [{ adaptive: false, simple: true, gpuReserved: true }, settings],
    [{ ...auto(task), forced: true }, settings],
    [{ ...auto(task), peer: true }, settings],
    [{ ...auto(task), attached: true }, settings],
    [auto(task), { ...settings, useFast: true }],
    [auto(task), { ...settings, useCpuModel: true }]
  ]) assert.equal(chooseProfile(chosen, task, options), chosen);
  assert.equal(chooseProfile(settings, 'hello', { adaptive: false, simple: true, gpuReserved: true }), settings);
});

test('a simple chat goes to the CPU helper only while the GPU is reserved and the helper is configured', async () => {
  const reserved = { adaptive: true, simple: true, gpuReserved: true };
  const helper = chooseProfile(settings, 'hello', reserved);
  assert.deepEqual([helper.useCpuModel, helper.useFast, helper.cpuHelperRoute], [true, false, true]);
  assert.equal(chooseProfile(settings, 'hello', { adaptive: true, simple: true }).useFast, true, 'GPU free: the Fast model as before');
  assert.equal(chooseProfile(settings, 'Refactor the parser', { ...reserved, simple: isLightweightChat('Refactor the parser') }).cpuHelperRoute, undefined, 'only simple chats');
  for (const unconfigured of [{ ...settings, cpuAdvisor: false }, { ...settings, cpuModel: '' }, { ...settings, qualityMode: true }, { ...settings, inferenceBackend: 'unsloth' }]) {
    assert.equal(cpuHelperConfigured(unconfigured), false);
    assert.equal(chooseProfile(unconfigured, 'hello', reserved).cpuHelperRoute, undefined);
  }
  // Fallback when the helper is unavailable: an uninstalled CPU model, or an unreachable catalogue, keeps the saved choice.
  assert.equal((await availableProfile(settings, 'hello', reserved, async () => new Set(['qwen4:4b']))).cpuHelperRoute, true);
  assert.equal(await availableProfile(settings, 'hello', reserved, async () => new Set(['gemma4:12b'])), settings);
  assert.equal(await availableProfile(settings, 'hello', reserved, async () => { throw new Error('Ollama offline'); }), settings);
});

test('a CPU helper that cannot start does not fall back onto the reserved GPU', async () => {
  const prepared = [];
  const helper = chooseProfile(settings, 'hello', { adaptive: true, simple: true, gpuReserved: true });
  // desktop passes no fallback for a CPU-helper route
  await assert.rejects(prepareAdaptiveRoute(helper, null, {
    prepare: async candidate => { prepared.push(candidate.cpuHelperRoute ? 'helper' : 'smart'); throw new Error('CPU Ollama is offline'); },
    probe: async () => {}, onFallback: () => prepared.push('fallback') }), /CPU Ollama is offline/);
  assert.deepEqual(prepared, ['helper']);
  // With the GPU free, an auto route that fails still continues on Smart (existing behaviour).
  const fast = chooseProfile(settings, 'hello', { adaptive: true, simple: true });
  const used = await prepareAdaptiveRoute(fast, settings, { prepare: async candidate => { if (candidate.useFast) throw new Error('fast missing'); },
    probe: async () => {}, onFallback: () => {} });
  assert.equal(used, settings);
});

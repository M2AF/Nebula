// Unit tests for the chat status strip's state tracking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStatus } from './runtime-status.mjs';

function tracker({ loaded = [], up = false, estimates } = {}) {
  let clock = 1_000_000;
  const emitted = [];
  const status = new RuntimeStatus({
    emit: state => emitted.push(state), loaded: async () => loaded.map(name => ({ name })), comfyUp: async () => up,
    estimates, now: () => clock
  });
  return { status, emitted, advance: seconds => { clock += seconds * 1000; }, setLoaded: names => { loaded = names; }, setUp: value => { up = value; } };
}

test('reports whether the chat model is loaded and learns how long loads take', async () => {
  const { status, advance, setLoaded } = tracker();
  await status.setModel('gemma4:12b');
  assert.equal(status.state.model.state, 'idle');
  assert.equal(status.state.model.estimate, 45);
  status.modelLoading('gemma4:12b');
  advance(30);
  await status.refresh();
  assert.equal(status.state.model.state, 'loading', 'polling never cancels a load in progress');
  status.modelReady('gemma4:12b');
  assert.equal(status.state.model.state, 'ready');
  assert.equal(status.estimates['model:gemma4:12b'], 30);
  status.modelLoading('gemma4:12b');
  assert.equal(status.state.model.estimate, 30, 'the next load uses the learned time');
  advance(50);
  status.modelReady('gemma4:12b');
  assert.equal(status.estimates['model:gemma4:12b'], 40, 'estimates are smoothed');
  setLoaded([]);
  await status.refresh();
  assert.equal(status.state.model.state, 'idle', 'an unload outside the app shows up');
});

test('tracks the GPU handoff around an image', () => {
  const { status } = tracker();
  status.modelReady('gemma4:12b');
  status.gpuHandoff();
  assert.equal(status.state.model.state, 'unloaded');
  assert.equal(status.state.gpu.state, 'unloaded');
  status.modelLoading('gemma4:12b');
  assert.equal(status.state.gpu.state, 'reloading');
  status.modelReady('gemma4:12b');
  assert.equal(status.state.gpu.state, 'idle');
});

test('tracks ComfyUI from off through starting, rendering and idle', async () => {
  const { status, advance, setUp } = tracker({ estimates: { comfy: 50 } });
  await status.refresh();
  assert.equal(status.state.comfy.state, 'off');
  status.comfyStarting();
  assert.equal(status.state.comfy.estimate, 50);
  advance(40);
  await status.refresh();
  assert.equal(status.state.comfy.state, 'starting');
  status.comfyStarted();
  assert.equal(status.estimates.comfy, 45);
  status.comfyProgress({ stage: 'queued' });
  assert.equal(status.state.comfy.state, 'rendering');
  status.comfyProgress({ stage: 'sampling', value: 3, max: 8 });
  assert.deepEqual([status.state.comfy.step, status.state.comfy.steps], [3, 8]);
  status.comfyIdle({ background: true, stopAt: 123 });
  assert.equal(status.state.comfy.state, 'ready');
  assert.equal(status.state.comfy.stopAt, 123);
  setUp(false);
  await status.refresh();
  assert.equal(status.state.comfy.state, 'off', 'a ComfyUI closed outside the app shows as off');
  assert.equal(status.state.comfy.background, false);
});

test('emits snapshots that the renderer cannot mutate', () => {
  const { status, emitted } = tracker();
  status.modelLoading('gemma4:e4b-it-q4_K_M');
  emitted.at(-1).model.state = 'tampered';
  assert.equal(status.state.model.state, 'loading');
});

test('polling republishes settled status for a renderer that missed the first transition', async () => {
  const { status, emitted } = tracker();
  await status.setModel('gemma4:12b');
  emitted.length = 0;
  await status.refresh();
  assert.equal(emitted.at(-1).model.state, 'idle');
  assert.equal(emitted.at(-1).comfy.state, 'off');
});

test('a rejected load clears the emitted loading timer even when polling finds no model', async () => {
  const { status, emitted, advance } = tracker();
  await status.setModel('qwen4:35b-a3b-q4_K_M');
  status.modelLoading();
  advance(1200);
  status.modelLoadFailed();
  await status.refresh();
  assert.equal(emitted.at(-1).model.state, 'idle');
  assert.equal(emitted.at(-1).model.since, 0);
  assert.equal(status.estimates['model:qwen4:35b-a3b-q4_K_M'], undefined, 'failed load does not train estimates');
  status.modelLoading();
  assert.equal(emitted.at(-1).model.state, 'loading', 'a later retry can load normally');
  status.modelReady();
  status.modelLoadFailed();
  assert.equal(status.state.model.state, 'ready', 'an error after successful inference does not unload a ready model');
});

test('failed reload clears GPU reload status without replacing a newer model selection', () => {
  const { status, emitted } = tracker();
  status.modelReady('gemma4:12b'); status.gpuHandoff(); status.modelLoading();
  status.modelLoadFailed('old-model');
  assert.equal(status.state.model.state, 'loading');
  status.modelLoadFailed();
  assert.equal(emitted.at(-1).gpu.state, 'idle');
  assert.equal(emitted.at(-1).model.state, 'idle');
});

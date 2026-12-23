import test from 'node:test';
import assert from 'node:assert/strict';
import { REPRESENTATIVE_TASKS } from './evals/representative-suite.mjs';
import { HELDOUT2_FAMILIES, HELDOUT2_TASKS, heldOut2Digest, prepareHeldOut2Env } from './evals/representative-heldout2.mjs';

const FROZEN_HELDOUT2_SHA256 = '3b1eab89e236b31adf791b21dbad80fd55dcb39ac160de270c18cf2a558513b3';

test('held-out v2 has 24 unique tasks across 7 families, disjoint from representative-suite, and matches frozen SHA-256', () => {
  assert.equal(HELDOUT2_TASKS.length, 24);
  const ids = new Set(HELDOUT2_TASKS.map(t => t.id));
  assert.equal(ids.size, 24);
  const prompts = new Set(HELDOUT2_TASKS.map(t => t.prompt.toLowerCase()));
  assert.equal(prompts.size, 24);

  const oldIds = new Set(REPRESENTATIVE_TASKS.map(t => t.id));
  const oldPrompts = new Set(REPRESENTATIVE_TASKS.map(t => t.prompt.toLowerCase()));
  for (const t of HELDOUT2_TASKS) {
    assert.equal(t.split, 'heldOut2');
    assert.ok(HELDOUT2_FAMILIES.includes(t.family), 'known family: ' + t.family);
    assert.equal(oldIds.has(t.id), false, 'disjoint id: ' + t.id);
    assert.equal(oldPrompts.has(t.prompt.toLowerCase()), false, 'disjoint prompt: ' + t.id);
  }
  for (const fam of HELDOUT2_FAMILIES) {
    assert.ok(HELDOUT2_TASKS.filter(t => t.family === fam).length >= 3, 'family has >= 3 tasks: ' + fam);
  }
  assert.equal(heldOut2Digest(), FROZEN_HELDOUT2_SHA256, 'held-out v2 must remain frozen');
});

test('all 24 held-out v2 environments prepare, fail ground truth when empty, and clean up', async () => {
  for (const task of HELDOUT2_TASKS) {
    const env = await prepareHeldOut2Env(task);
    try {
      const gt = await env.verifyGroundTruth({ answer: '' });
      assert.equal(gt.ok, false, task.id + ' must fail ground truth when untouched');
    } finally {
      await env.cleanup();
    }
  }
});

test('synthetic positive tool execution passes ground truth on Word formatting, Videoshoot, Photoshoot, and two-app tasks', async () => {
  const byId = id => HELDOUT2_TASKS.find(t => t.id === id);
  const toolMap = env => Object.fromEntries(env.extraTools.map(t => [t.definition.function.name, t]));

  // Word Heading 1 DOCX
  {
    const env = await prepareHeldOut2Env(byId('ho2-word-heading1-docx'));
    try {
      const tm = toolMap(env);
      await tm.word_command.run({ command: 'text.insert', params: { text: 'Annual Overview' } });
      await tm.word_save.run({ format: 'docx', name: 'overview' });
      // Missing Heading 1 must still fail!
      assert.equal((await env.verifyGroundTruth({ answer: 'Done' })).ok, false);
      await tm.word_command.run({ command: 'style.heading1', params: {} });
      await tm.word_save.run({ format: 'docx', name: 'overview' });
      assert.equal((await env.verifyGroundTruth({ answer: 'Done' })).ok, true);
    } finally { await env.cleanup(); }
  }

  // Videoshoot open + razor + save
  {
    const env = await prepareHeldOut2Env(byId('ho2-video-open-razor-save'));
    try {
      const tm = toolMap(env);
      await tm.video_open.run({ path: 'rough.fcproj' });
      await tm.video_command.run({ command: 'timeline.razor', params: {} });
      await tm.video_save.run({});
      assert.equal((await env.verifyGroundTruth({ answer: 'Done' })).ok, true);
    } finally { await env.cleanup(); }
  }

  // Photoshoot resize + bg + export
  {
    const env = await prepareHeldOut2Env(byId('ho2-photo-resize-bg-export'));
    try {
      const tm = toolMap(env);
      await tm.photo_new.run({ width: 800, height: 600, name: 'card' });
      await tm.photo_canvas.run({ action: 'resize', width: 1200, height: 630 });
      await tm.photo_canvas.run({ action: 'background', background: '#1e293b' });
      await tm.photo_export.run({ format: 'png' });
      assert.equal((await env.verifyGroundTruth({ answer: 'Done' })).ok, true);
    } finally { await env.cleanup(); }
  }

  // Two-app Office -> Markdown
  {
    const env = await prepareHeldOut2Env(byId('ho2-twoapp-office-to-md'));
    try {
      const tm = toolMap(env);
      await tm.mcp_office_read_task.run({ id: 'task-sync' });
      await tm.md_open.run({ path: 'status.md' });
      await tm.md_replace.run({ find: 'PENDING', replace: 'SYNC-OK-99' });
      await tm.md_save.run({});
      assert.equal((await env.verifyGroundTruth({ answer: 'Done' })).ok, true);
    } finally { await env.cleanup(); }
  }
});

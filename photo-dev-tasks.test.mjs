import test from 'node:test';
import assert from 'node:assert/strict';
import { PHOTO_DEV_TASKS, photoDevDigest, preparePhotoDevEnv } from './evals/photo-dev-tasks.mjs';
import { REPRESENTATIVE_TASKS } from './evals/representative-suite.mjs';
import { HELDOUT2_TASKS } from './evals/representative-heldout2.mjs';

const findTool = (env, name) => env.extraTools.find(t => t.definition.function.name === name);

test('photo-dev has 6 unique tasks disjoint from representative-suite and held-out v2', () => {
  assert.equal(PHOTO_DEV_TASKS.length, 6);
  const ids = new Set(PHOTO_DEV_TASKS.map(t => t.id));
  assert.equal(ids.size, 6);
  const existing = new Set([...REPRESENTATIVE_TASKS, ...HELDOUT2_TASKS].map(t => t.id));
  for (const id of ids) assert.ok(!existing.has(id));
  assert.match(photoDevDigest(), /^[0-9a-f]{64}$/);
});

test('all 6 photo-dev environments prepare, fail empty GT, and clean up', async () => {
  for (const task of PHOTO_DEV_TASKS) {
    const env = await preparePhotoDevEnv(task);
    try {
      assert.equal((await env.verifyGroundTruth()).ok, false);
    } finally {
      await env.cleanup();
    }
  }
});

test('synthetic positive execution passes GT on resize, text, bg, shape, crop, and text+shape', async () => {
  const run = async (id, fn) => {
    const env = await preparePhotoDevEnv(PHOTO_DEV_TASKS.find(t => t.id === id));
    try { await fn(env); assert.equal((await env.verifyGroundTruth()).ok, true, id); }
    finally { await env.cleanup(); }
  };
  await run('pdev-create-resize-export', async env => {
    await findTool(env, 'photo_new').run({ width: 800, height: 400, name: 'banner' });
    await findTool(env, 'photo_canvas').run({ action: 'resize', width: 400, height: 200 });
    await findTool(env, 'photo_export').run({ format: 'png', name: 'banner' });
  });
  await run('pdev-create-text-export', async env => {
    await findTool(env, 'photo_new').run({ width: 600, height: 300, name: 'promo' });
    await findTool(env, 'photo_add_text').run({ text: 'GRAND OPENING' });
    await findTool(env, 'photo_export').run({ format: 'png', name: 'promo' });
  });
  await run('pdev-create-bg-export', async env => {
    await findTool(env, 'photo_new').run({ width: 500, height: 500, name: 'tile' });
    await findTool(env, 'photo_canvas').run({ action: 'background', background: '#0f172a' });
    await findTool(env, 'photo_export').run({ format: 'png', name: 'tile' });
  });
  await run('pdev-create-shape-export', async env => {
    await findTool(env, 'photo_new').run({ width: 640, height: 360, name: 'card' });
    await findTool(env, 'photo_add_shape').run({ shape: 'rect' });
    await findTool(env, 'photo_export').run({ format: 'png', name: 'card' });
  });
  await run('pdev-open-crop-export', async env => {
    await findTool(env, 'photo_open').run({ path: 'poster.png' });
    await findTool(env, 'photo_canvas').run({ action: 'crop', ratio: '1:1' });
    await findTool(env, 'photo_export').run({ format: 'png', name: 'poster-sq' });
  });
  await run('pdev-create-text-shape-export', async env => {
    await findTool(env, 'photo_new').run({ width: 700, height: 300, name: 'badge' });
    await findTool(env, 'photo_add_shape').run({ shape: 'rect' });
    await findTool(env, 'photo_add_text').run({ text: 'APPROVED' });
    await findTool(env, 'photo_export').run({ format: 'png', name: 'badge' });
  });
});

test('Photoshoot findTab accepts exact design name and reports open tab IDs on unknown id', async () => {
  const env = await preparePhotoDevEnv(PHOTO_DEV_TASKS[0]);
  try {
    const created = await findTool(env, 'photo_new').run({ width: 400, height: 200, name: 'banner' });
    const tabId = created?.data?.tab;
    assert.ok(tabId);
    // Name lookup resolves cleanly when model passes design name instead of random tab id
    const resized = await findTool(env, 'photo_canvas').run({ tab: 'banner', action: 'resize', width: 200, height: 100 });
    assert.equal(resized?.data?.width, 200);
    // Unknown id error lists the real open tab id so the model can recover in 1 turn
    await assert.rejects(
      () => findTool(env, 'photo_canvas').run({ tab: 'typo-id-999', action: 'resize', width: 100, height: 100 }),
      err => String(err.message).includes(tabId) && String(err.message).includes('Omit tab')
    );
  } finally {
    await env.cleanup();
  }
});

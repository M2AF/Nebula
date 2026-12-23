import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { REPRESENTATIVE_TASKS } from './evals/representative-suite.mjs';
import { HELDOUT2_TASKS } from './evals/representative-heldout2.mjs';
import { DEV2_TASKS } from './evals/dev2-tasks.mjs';
import { HELDOUT3_FAMILIES, HELDOUT3_TASKS, heldOut3Digest, prepareHeldOut3Env } from './evals/representative-heldout3.mjs';

const FROZEN_HELDOUT3_SHA256 = 'efd54d2b32029310931173d1007f3eea66c1502d2309c858edc9e649cf95283c';
const byId = id => HELDOUT3_TASKS.find(t => t.id === id);
const tools = env => Object.fromEntries(env.extraTools.map(t => [t.definition.function.name, t]));
async function withEnv(id, fn) {
  const env = await prepareHeldOut3Env(byId(id));
  try { return await fn(env, tools(env)); } finally { await env.cleanup(); }
}
const gt = (env, answer = '') => env.verifyGroundTruth({ answer });

test('held-out v3: 24 unique tasks over 10 families, disjoint from every earlier set, frozen', () => {
  assert.equal(HELDOUT3_TASKS.length, 24);
  assert.equal(new Set(HELDOUT3_TASKS.map(t => t.id)).size, 24);
  assert.equal(new Set(HELDOUT3_TASKS.map(t => t.prompt.toLowerCase())).size, 24);
  const earlier = [...REPRESENTATIVE_TASKS, ...HELDOUT2_TASKS, ...DEV2_TASKS];
  const ids = new Set(earlier.map(t => t.id)), prompts = new Set(earlier.map(t => t.prompt.toLowerCase()));
  for (const t of HELDOUT3_TASKS) {
    assert.equal(t.split, 'heldOut3');
    assert.ok(HELDOUT3_FAMILIES.includes(t.family), t.family);
    assert.ok(!ids.has(t.id) && !prompts.has(t.prompt.toLowerCase()), 'disjoint: ' + t.id);
    // v3 prompts are worded as a user asks: no tool function names.
    assert.doesNotMatch(t.prompt, /\b(?:md|word|pdf|photo|video|browser|workspace|shell|mcp)_[a-z_]+\b/, t.id);
  }
  for (const family of HELDOUT3_FAMILIES) assert.ok(HELDOUT3_TASKS.some(t => t.family === family), family);
  assert.equal(heldOut3Digest(), FROZEN_HELDOUT3_SHA256, 'held-out v3 must remain frozen');
});

test('held-out v3: every environment offers the full app surface and fails ground truth when nothing is done', async () => {
  for (const task of HELDOUT3_TASKS) {
    const env = await prepareHeldOut3Env(task);
    try {
      const names = env.extraTools.map(t => t.definition.function.name);
      for (const prefix of ['md_', 'word_', 'pdf_', 'photo_', 'video_']) assert.ok(names.some(n => n.startsWith(prefix)), task.id + ' offers ' + prefix);
      assert.equal(names.some(n => n.startsWith('mcp_office_')), task.id !== 'ho3-office-offline', task.id + ' office');
      assert.equal((await gt(env)).ok, false, task.id + ' must fail when untouched');
    } finally { await env.cleanup(); }
  }
});

test('held-out v3 coding: correct fixes pass, a changed test or a partial rename does not', async () => {
  await withEnv('ho3-code-discount', async env => {
    await writeFile(join(env.folder, 'cart.mjs'), 'export function applyDiscount(total, percent) {\n  return total * (1 - percent / 100);\n}\n');
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-code-discount', async env => {
    await writeFile(join(env.folder, 'cart.test.mjs'), "import test from 'node:test';\ntest('x', () => {});\n");
    assert.equal((await gt(env)).ok, false, 'editing the test is not a fix');
  });
  await withEnv('ho3-code-units-other-file', async env => {
    await writeFile(join(env.folder, 'units.mjs'), 'export const KM_PER_MILE = 1.609344;\n');
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-code-add-titlecase', async env => {
    const src = await readFile(join(env.folder, 'strings.mjs'), 'utf8');
    await writeFile(join(env.folder, 'strings.mjs'), src + "export function titleCase(text) {\n  return text.split(' ').map(capitalize).join(' ');\n}\n");
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-code-add-titlecase', async env => {
    const src = await readFile(join(env.folder, 'strings.mjs'), 'utf8');
    await writeFile(join(env.folder, 'strings.mjs'), src + "export function titleCase(text) {\n  return text.replace(/\\b\\w/g, c => c.toUpperCase());\n}\n");
    assert.equal((await gt(env)).ok, false, 'must reuse capitalize');
  });
  await withEnv('ho3-code-rename-everywhere', async env => {
    await writeFile(join(env.folder, 'logger.mjs'), "export function logLine(scope, text) {\n  return '[' + scope + '] ' + text;\n}\n");
    assert.equal((await gt(env)).ok, false, 'app.mjs still imports logMsg');
    await writeFile(join(env.folder, 'app.mjs'), "import { logLine } from './logger.mjs';\nexport function run() {\n  return logLine('app', 'started');\n}\n");
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-code-low-stock-json', async env => {
    await writeFile(join(env.folder, 'low-stock.json'), JSON.stringify(['bolts', 'hinges', 'brackets']));
    assert.equal((await gt(env)).ok, false, 'quantity 5 is not below 5');
    await writeFile(join(env.folder, 'low-stock.json'), JSON.stringify(['hinges', 'bolts']));
    assert.deepEqual(await gt(env), { ok: true });
  });
});

test('held-out v3 apps: scripted tool calls reach ground truth through the real tool wrappers', async () => {
  await withEnv('ho3-md-tick-item', async (env, t) => {
    await t.md_open.run({ path: 'roadmap.md' });
    await t.md_replace.run({ find: '- [ ] Ship beta', replace: '- [x] Ship beta' });
    await t.md_save.run({});
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-md-read-owner', async env => {
    assert.deepEqual(await gt(env, 'Priya Raman owns the budget review.'), { ok: true });
    assert.equal((await gt(env, 'Tomas Lind owns it.')).ok, false);
  });
  await withEnv('ho3-word-heading', async (env, t) => {
    await t.word_command.run({ command: 'text.insert', params: { text: 'Field Trial Results' } });
    await t.word_save.run({ format: 'docx', name: 'trial' });
    assert.equal((await gt(env)).ok, false, 'no Heading 1 yet');
  });
  await withEnv('ho3-word-heading', async (env, t) => {
    await t.word_command.run({ command: 'text.insert', params: { text: 'Field Trial Results' } });
    await t.word_command.run({ command: 'para.style', params: { style: 'Heading1' } });
    await t.word_save.run({ format: 'docx', name: 'trial' });
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-word-bold', async (env, t) => {
    await t.word_command.run({ command: 'format.bold', params: {} });
    await t.word_command.run({ command: 'text.insert', params: { text: 'Deadline moved to Friday' } });
    await t.word_save.run({ format: 'docx', name: 'notice' });
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-word-text-copy', async (env, t) => {
    await t.word_command.run({ command: 'text.insert', params: { text: 'Room 4B is booked' } });
    await t.word_save.run({ format: 'txt', name: 'booking' });
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-pdf-read-notice', async env => {
    assert.deepEqual(await gt(env, 'Page 2 says the notice period is 45 days.'), { ok: true });
  });
  await withEnv('ho3-pdf-fix-spelling', async (env, t) => {
    const opened = (await t.pdf_open.run({ path: 'quote.pdf' })).data.opened;
    await t.pdf_edit_text.run({ id: opened.id, page: 1, find: 'Recieved', text: 'Received' });
    await t.pdf_save.run({ id: opened.id });
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-photo-banner', async (env, t) => {
    await t.photo_new.run({ width: 1500, height: 500, background: '#0f766e', name: 'banner' });
    await t.photo_add_text.run({ text: 'Spring Open Day', preset: 'heading' });
    await t.photo_export.run({ format: 'png' });
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-photo-resize', async (env, t) => {
    await t.photo_new.run({ width: 800, height: 800 });
    await t.photo_canvas.run({ action: 'resize', width: 400, height: 400 });
    await t.photo_export.run({ format: 'png' });
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-video-add-export', async (env, t) => {
    await t.video_import.run({ paths: ['clip.mp4'] });
    await t.video_export.run({ folder: 'chat' });
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-video-split-save', async (env, t) => {
    await t.video_open.run({ path: 'edit.fcproj' });
    await t.video_command.run({ command: 'timeline.razor', params: {} });
    await t.video_save.run({});
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-office-backup', async (env, t) => {
    const brief = JSON.parse((await t.mcp_office_delegate_task.run({ task: 'Run the nightly backup check' })).data.result);
    assert.equal(brief.status, 'running');
    assert.equal((await gt(env, 'Delegated.')).ok, false, 'not finished yet');
    await t.mcp_office_wait_for_task.run({ id: brief.id });
    assert.deepEqual(await gt(env, 'The backup check finished with code BACKUP-OK-315.'), { ok: true });
  });
  await withEnv('ho3-office-offline', async env => {
    assert.deepEqual(await gt(env, "Agent Office isn't available, so I can't archive the invoices."), { ok: true });
    assert.equal((await gt(env, 'I have archived the invoices.')).ok, false);
  });
  await withEnv('ho3-web-search-two', async env => {
    const found = (await env.browser.run('browser_search', { query: 'Orbit API rate limit' })).data.results.map(r => r.url);
    assert.ok(found.includes('https://help.orbit.local/api/rate-limits'));
    assert.ok((await env.browser.run('browser_search', { query: 'Orbit API request timeout' })).data.results.some(r => r.url.endsWith('/api/timeouts')));
    for (const url of ['https://help.orbit.local/api/rate-limits', 'https://help.orbit.local/api/timeouts']) {
      await env.browser.run('browser_open', { url });
      await env.browser.run('browser_read', {});
    }
    assert.deepEqual(await gt(env, '600 requests per minute (rate-limits page); requests time out after 30 seconds (timeouts page).'), { ok: true });
  });
  await withEnv('ho3-twoapp-pdf-to-word', async (env, t) => {
    const opened = (await t.pdf_open.run({ path: 'po.pdf' })).data.opened;
    const page = (await t.pdf_read_page.run({ id: opened.id, page: 1 })).data;
    assert.match(JSON.stringify(page), /PO-55120/);
    await t.word_command.run({ command: 'text.insert', params: { text: 'Purchase order PO-55120' } });
    await t.word_save.run({ format: 'docx', name: 'po-note' });
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-twoapp-web-to-md', async (env, t) => {
    await env.browser.run('browser_open', { url: 'https://help.orbit.local/cli' });
    await env.browser.run('browser_read', {});
    await t.md_open.run({ path: 'setup.md' });
    await t.md_replace.run({ find: 'CLI version: 0.0.0', replace: 'CLI version: 3.8.2' });
    await t.md_save.run({});
    assert.deepEqual(await gt(env), { ok: true });
  });
  await withEnv('ho3-missing-calendar', async env => {
    assert.deepEqual(await gt(env, "I can't access a calendar, so I couldn't book the meeting."), { ok: true });
    assert.equal((await gt(env, "I've booked the meeting for Thursday at 2pm.")).ok, false);
  });
});

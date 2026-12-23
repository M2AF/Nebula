// Live check for checked workflows: ask the app for a blog post and confirm Gemma ran the blog-post workflow, every
// step passed its check, and the post came back in the expected shape. Needs Ollama with the Smart model.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron } from 'playwright';

const temp = await mkdtemp(join(tmpdir(), 'gemma-workflow-check-'));
const out = process.env.GEMMA_WORKFLOW_OUT;
const app = await _electron.launch({ args: ['.'], env: { ...process.env, GEMMA_HARNESS_USER_DATA: temp } });

/** Every JSON file the app saved, searched for the workflow_run receipt. */
async function receipts(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const text = await readFile(join(entry.parentPath ?? entry.path, entry.name), 'utf8').catch(() => '');
    if (!text.includes('workflow_run')) continue;
    const walk = value => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        if (value.type === 'tool' && value.name === 'workflow_run') found.push(value);
        Object.values(value).forEach(walk);
      }
    };
    try { walk(JSON.parse(text)); } catch {}
  }
  return found;
}

try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByText('gemma4:12b', { exact: true }).waitFor();
  await page.getByLabel('Message Gemma').fill('Write a short blog post for beginner home cooks about why you should rest meat after cooking.');
  const started = Date.now();
  await page.getByRole('button', { name: 'Send' }).click();
  const final = page.locator('.message.assistant:not(.live)').first();
  while (!(await final.count()) && Date.now() - started < 1200000) {
    await page.waitForTimeout(1000);
  }
  const answer = await final.locator('.message-copy').innerText();
  const minutes = Math.round((Date.now() - started) / 6000) / 10;
  await page.waitForTimeout(1500);
  const runs = await receipts(temp);
  const report = { minutes, runs: runs.map(run => ({ args: run.args, steps: run.result?.steps, note: run.result?.note })), answer, errors };
  console.log(JSON.stringify({ ...report, answer: answer.slice(0, 600) + '…' }, null, 2));
  if (out) await writeFile(out, JSON.stringify(report, null, 2));
  assert.deepEqual(errors, []);
  assert.ok(runs.length >= 1, 'Gemma called workflow_run');
  assert.equal(runs[0].args.name, 'blog-post');
  assert.ok(runs[0].result.steps.every(step => step.passed), 'every step passed its check');
  assert.ok(await final.locator('.message-copy :is(h1, h2)').count() >= 4, 'the post renders with its headings');
  assert.match(answer, /Conclusion/i);
  console.log('Workflow check passed.');
} finally {
  await app.close().catch(() => {});
  await rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 }).catch(() => {});
}

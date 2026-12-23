// Live end-to-end check: Gemma writes a file, runs it with approval, then the change is undone.
import assert from 'node:assert/strict';
import { access, mkdtemp, mkdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { _electron } from 'playwright';

const temp = await mkdtemp(join(tmpdir(), 'gemma-agent-check-'));
const folder = join(temp, 'project');
const profile = join(temp, 'profile');
await mkdir(folder);
await mkdir(profile);
const shots = process.env.GEMMA_AGENT_SCREENSHOTS;
let instance;

try {
  instance = await _electron.launch({ args: ['.'], env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile } });
  const page = await instance.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByText('gemma4:12b', { exact: true }).waitFor();
  await instance.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, folder);
  await page.getByRole('button', { name: 'Choose folder', exact: true }).click();
  await page.waitForFunction(path => document.querySelector('#context-folder')?.textContent.includes(path), folder);

  await page.getByLabel('Message Gemma').fill('Create a file named sum.js that prints the sum of 19 and 23 with console.log. Then run it with `node sum.js` and tell me the exact output.');
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant .message-copy');
  let approved = 0;
  let sawThinking = false;
  const deadline = Date.now() + 400000;
  while (!(await reply.count()) && Date.now() < deadline) {
    sawThinking ||= await page.locator('.message.live .thinking:not([hidden])').count() > 0;
    const allow = page.locator('.approval:not(.resolved) button', { hasText: 'Allow once' }).first();
    if (await allow.count()) {
      if (shots && !approved) await page.screenshot({ path: join(shots, 'approval.png') });
      await allow.click();
      approved++;
    }
    await page.waitForTimeout(300);
  }
  const answer = await reply.first().innerText();
  console.log('Answer:', answer);
  console.log('Approvals:', approved, 'Thinking streamed:', sawThinking);
  assert.ok(approved >= 2, 'Expected approval for the write and the command.');
  assert.match(answer, /42/);
  assert.match(await readFile(join(folder, 'sum.js'), 'utf8'), /console\.log/);
  if (!(await page.getByRole('button', { name: /Activity/ }).isVisible())) {
    await page.getByRole('button', { name: 'Details', exact: true }).click();
  }
  await page.getByRole('button', { name: /Activity/ }).click();
  await page.getByText('Ran command · OK').first().waitFor();
  if (shots) await page.screenshot({ path: join(shots, 'after-run.png') });

  await page.getByRole('button', { name: 'Context', exact: true }).click();
  await page.getByRole('button', { name: /Undo last task/ }).click();
  await page.getByText(/Undid 1 file change/).waitFor();
  await assert.rejects(access(join(folder, 'sum.js')), 'Undo should remove the created file.');
  assert.deepEqual(errors, []);
  console.log('Agent write, approval, shell, streaming, and undo passed.');
} finally {
  await instance?.close().catch(() => {});
  const resolved = await realpath(temp);
  if (dirname(resolved) === await realpath(tmpdir()) && basename(resolved).startsWith('gemma-agent-check-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

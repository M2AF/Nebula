// Live end-to-end check for Phase 4 in the desktop app: rating, Save as skill, learned guidance, and training export.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { _electron } from 'playwright';

const temp = await mkdtemp(join(tmpdir(), 'gemma-learning-check-'));
const folder = join(temp, 'project');
const profile = join(temp, 'profile');
const exportFile = join(temp, 'training.jsonl');
await mkdir(join(folder, 'data'), { recursive: true });
await mkdir(profile);
await writeFile(join(folder, 'data', 'people.csv'), 'name,age\nAda,36\nGrace,85\nAlan,41\n');
const shots = process.env.GEMMA_LEARNING_SCREENSHOTS;
let instance;

try {
  instance = await _electron.launch({ args: ['.'], env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile } });
  const page = await instance.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByText('gemma4:12b', { exact: true }).waitFor();

  // Guidance edited in the app is applied to the next task.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await page.getByLabel('Learned guidance').fill('- End every final answer with the exact line: Verified by Gemma.');
  await page.getByRole('button', { name: 'Save guidance' }).click();
  await page.getByText('Edited by you').waitFor();
  await page.getByRole('button', { name: 'Close settings' }).click();

  await instance.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.folder] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.exportFile });
  }, { folder, exportFile });
  await page.getByRole('button', { name: 'Choose folder', exact: true }).click();
  await page.getByLabel('Message Gemma').fill('Read data/people.csv and tell me the name of the oldest person.');
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant .message-copy').first();
  await reply.waitFor({ timeout: 240000 });
  const answer = await reply.innerText();
  console.log('Answer:', answer);
  assert.match(answer, /Grace/);
  assert.match(answer, /Verified by Gemma/, 'Learned guidance should shape the answer.');

  await page.getByRole('button', { name: 'Good answer: keep for training' }).click();
  await page.locator('[aria-label="Good answer: keep for training"][aria-pressed="true"]').waitFor();

  await page.getByRole('button', { name: 'Save as skill' }).click();
  await page.getByText('Draft written by Gemma from this run.', { exact: false }).waitFor({ timeout: 240000 });
  const draft = await page.getByLabel('Instructions').inputValue();
  const name = await page.getByLabel('Skill name').inputValue();
  console.log('Skill draft name:', name, '\n' + draft.slice(0, 500));
  assert.match(draft, /^---\nname:/);
  assert.match(draft, /description:/);
  assert.match(name, /^[a-z][a-z0-9-]{1,39}$/);
  if (shots) await page.screenshot({ path: join(shots, 'phase4-skill-draft.png') });
  await page.getByRole('button', { name: 'Save skill' }).click();
  await page.getByText('Saved. Select it in chat to use it.').waitFor();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await page.getByRole('button', { name: 'Export training data' }).click();
  await page.getByText(/Exported 1 runs \(1 rated/).waitFor();
  const lines = (await readFile(exportFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].messages.some(message => message.tool_calls?.length), 'Export keeps tool calls.');
  assert.match(lines[0].messages.at(-1).content, /Grace/);
  if (shots) await page.screenshot({ path: join(shots, 'phase4-context.png') });
  assert.deepEqual(errors, []);
  console.log('Guidance, rating, Save as skill, and training export passed.');
} finally {
  await instance?.close().catch(() => {});
  const resolved = await realpath(temp);
  if (dirname(resolved) === await realpath(tmpdir()) && basename(resolved).startsWith('gemma-learning-check-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

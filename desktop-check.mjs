import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { startFixture } from './fixture.mjs';

const profile = await mkdtemp(join(tmpdir(), 'gemma-desktop-'));
const fixture = await startFixture({ x: 320, y: 255 });
let instance;

async function start() {
  instance = await electron.launch({
    args: [fileURLToPath(new URL('./desktop.mjs', import.meta.url))],
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile }
  });
  const shell = await instance.firstWindow();
  await shell.getByText('gemma4:12b', { exact: true }).waitFor();
  return shell;
}

try {
  const shell = await start();
  const errors = [];
  shell.on('pageerror', error => errors.push(error.message));
  if (!(await shell.getByRole('button', { name: 'Skills', exact: true }).isVisible())) {
    await shell.getByRole('button', { name: 'Details', exact: true }).click();
  }
  await shell.getByRole('button', { name: 'Skills', exact: true }).click();
  await shell.getByLabel('Skill name').fill('test-skill');
  await shell.getByLabel('Instructions').fill('Complete the requested task. Verify outcomes using the browser.');
  await shell.getByRole('button', { name: 'Save skill' }).click();
  await shell.getByText('Saved. Select it in chat to use it.').waitFor();
  // "/" lists skills; Enter completes the highlighted one. Unknown skills are refused before sending.
  await shell.getByLabel('Message Gemma').fill('/no-such-skill hello');
  await shell.getByRole('button', { name: 'Send' }).click();
  await shell.locator('#chat-state', { hasText: 'Unknown skill /no-such-skill' }).waitFor();
  await shell.getByLabel('Message Gemma').fill('');
  await shell.getByLabel('Message Gemma').pressSequentially('/browser-l');
  await shell.locator('#slash-menu .slash-name', { hasText: '/browser-lab' }).waitFor();
  await shell.getByLabel('Message Gemma').press('Enter');
  assert.equal(await shell.getByLabel('Message Gemma').inputValue(), '/browser-lab ');
  await shell.getByRole('button', { name: 'Browser', exact: true }).click();
  await shell.getByLabel('Browser URL').fill(fixture.target);
  await shell.getByRole('button', { name: 'Open', exact: true }).click();
  await shell.getByText('Page ready', { exact: true }).waitFor();
  await shell.getByLabel('Message Gemma').fill('/browser-lab Click the blue square, verify the code, then give me the exact code and URL.');
  await shell.getByRole('button', { name: 'Send' }).click();
  const response = shell.locator('.message.assistant .message-copy');
  await response.waitFor({ timeout: 160000 });
  const answer = await response.textContent();
  console.log(answer);
  assert.ok(answer.includes(fixture.token), 'The assistant must report the code revealed by the canvas.');
  assert.ok(answer.includes(fixture.target));
  if (!(await shell.getByRole('button', { name: /Activity/ }).isVisible())) {
    await shell.getByRole('button', { name: 'Details', exact: true }).click();
  }
  await shell.getByRole('button', { name: /Activity/ }).click();
  await shell.getByText('Clicked screenshot coordinates · OK', { exact: true }).first().waitFor();
  await shell.getByRole('button', { name: 'Settings', exact: true }).click();
  await shell.getByRole('button', { name: 'Built-in tools', exact: true }).click();
  await shell.getByText('browser_observe', { exact: true }).waitFor();
  await shell.getByRole('button', { name: 'Close settings' }).click();
  assert.deepEqual(errors, []);
  await shell.getByRole('button', { name: 'Browser', exact: true }).click();
  if (process.env.GEMMA_DESKTOP_SCREENSHOT) {
    const screenshot = process.env.GEMMA_DESKTOP_SCREENSHOT;
    await shell.screenshot({ path: screenshot });
    const encoded = await instance.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const browser = window.contentView.children.find(view => view.webContents?.getURL().startsWith('http://127.0.0.1'));
      if (!browser) throw new Error('Embedded browser is missing.');
      if (browser.getBounds().width < 300) throw new Error('Embedded browser bounds are invalid.');
      return (await browser.webContents.capturePage()).toPNG().toString('base64');
    });
    await writeFile(screenshot.replace(/\.png$/i, '-page.png'), Buffer.from(encoded, 'base64'));
  }
  await shell.getByRole('button', { name: 'Settings', exact: true }).click();
  await shell.getByRole('button', { name: 'Built-in tools', exact: true }).click();
  await shell.getByLabel('Enable public GitHub repository lookup for this session').check();
  await shell.getByRole('button', { name: 'Close settings' }).click();
  await shell.getByLabel('Message Gemma').fill('Use the GitHub repository lookup to find microsoft/playwright and give me its default branch. Cite the repository URL.');
  await shell.getByRole('button', { name: 'Send' }).click();
  await response.nth(1).waitFor({ timeout: 160000 });
  assert.match(await response.nth(1).textContent(), /https:\/\/github\.com\/microsoft\/playwright/);
  if (!(await shell.getByRole('button', { name: /Activity/ }).isVisible())) {
    await shell.getByRole('button', { name: 'Details', exact: true }).click();
  }
  await shell.getByRole('button', { name: /Activity/ }).click();
  await shell.getByText('Read GitHub repository · OK', { exact: true }).first().waitFor();
  await shell.getByLabel('Message Gemma').fill('/browser-lab Draft a two-line reusable skill about registry lookup. Put the instructions in one fenced Markdown code block.');
  await shell.getByRole('button', { name: 'Send' }).click();
  await response.nth(2).waitFor({ timeout: 160000 });
  await shell.getByRole('button', { name: 'Output', exact: true }).click();
  await shell.getByRole('button', { name: 'Edit as skill draft' }).first().click();
  assert.match(await shell.getByLabel('Instructions').inputValue(), /registry/i);
  await instance.close();

  const reopened = await start();
  assert.match(await reopened.locator('.message.assistant .message-copy').first().textContent(), new RegExp(fixture.token));
  assert.equal(await reopened.locator('.message.user .skill-note').first().innerText(), '/browser-lab');
  assert.match(await reopened.locator('.message.user .message-copy').first().innerText(), /^Click the blue square/);
  if (!(await reopened.getByRole('button', { name: 'Skills', exact: true }).isVisible())) {
    await reopened.getByRole('button', { name: 'Details', exact: true }).click();
  }
  await reopened.getByRole('button', { name: 'Skills', exact: true }).click();
  await reopened.getByLabel('Choose a skill').selectOption('test-skill');
  assert.match(await reopened.getByLabel('Instructions').inputValue(), /Verify outcomes/);
  console.log('Desktop browser, live Ollama, activity, tools, and persistence passed.');
} catch (error) {
  const snapshot = await readFile(join(profile, 'workspace-v2.json'), 'utf8').catch(() => '{}');
  console.error(JSON.parse(snapshot).events?.map(({ name, args, result }) => ({
    name, args, error: result.error, x: result.x, y: result.y
  })));
  throw error;
} finally {
  await instance?.close().catch(() => {});
  await fixture.close();
  const resolved = await realpath(profile);
  if (dirname(resolved) === await realpath(tmpdir()) && basename(resolved).startsWith('gemma-desktop-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}


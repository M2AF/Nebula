// Live end-to-end check for Phase 2: memory recall, skill routing, memory_save, and semantic search.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { _electron } from 'playwright';

const temp = await mkdtemp(join(tmpdir(), 'gemma-knowledge-check-'));
const folder = join(temp, 'shop');
const profile = join(temp, 'profile');
await mkdir(join(folder, 'src', 'server'), { recursive: true });
await mkdir(profile);
await writeFile(join(folder, 'src', 'server', 'storage.js'), 'import pg from "pg";\n// Opens the shared Postgres pool used by every request handler.\nexport const pool = new pg.Pool({ connectionString: process.env.SHOP_DB_URL, max: 12 });\n');
await writeFile(join(folder, 'src', 'theme.css'), ':root { --brand: #ff6600; }\nbody { font-family: Inter, sans-serif; }\n');
await writeFile(join(folder, 'README.md'), '# Shop\nA tiny storefront.\n');
const shots = process.env.GEMMA_KNOWLEDGE_SCREENSHOTS;
let instance;
const results = {};

async function ask(page, text) {
  const before = await page.locator('.message.assistant .message-copy').count();
  await page.getByLabel('Message Gemma').fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
  const deadline = Date.now() + 300000;
  while (await page.locator('.message.assistant .message-copy').count() <= before) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for: ' + text);
    const allow = page.locator('.approval:not(.resolved) button', { hasText: 'Allow once' }).first();
    if (await allow.count()) await allow.click();
    await page.waitForTimeout(300);
  }
  return page.locator('.message.assistant .message-copy').nth(before).innerText();
}
const events = page => page.evaluate(async () => (await window.workspace.load()).events);

try {
  instance = await _electron.launch({ args: ['.'], env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile } });
  const page = await instance.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByText('gemma4:12b', { exact: true }).waitFor();

  // 1. A fact added in the Memory panel is recalled in a later chat without being asked to search.
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await page.getByLabel('Add a fact').fill('The user\'s favorite test color is ultramarine-7731.');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.locator('#learned-list').getByText(/ultramarine-7731/).waitFor();
  const recall = await ask(page, 'What is my favorite test color? Answer in one short sentence.');
  console.log('1 recall:', recall);
  assert.match(recall, /ultramarine-7731/i);
  results.recall = 'pass';

  // 2. Skill routing auto-loads a clearly matching skill.
  await page.getByRole('button', { name: /New chat/ }).click();
  const outline = await ask(page, 'Write Playwright tests for a login page. Just list three test case names, nothing else.');
  const routing = (await events(page)).find(event => event.name === 'context_routing');
  console.log('2 routing:', JSON.stringify(routing.result.autoSkills), '| answer:', outline.slice(0, 160));
  assert.ok(routing.result.autoSkills.some(name => name.startsWith('playwright')), 'Expected a playwright skill to load automatically.');
  results.skillRouting = 'pass';

  // 3. Gemma decides to save a durable fact with memory_save.
  await page.getByRole('button', { name: /New chat/ }).click();
  const remember = await ask(page, 'Please remember for future chats: my staging server is staging.shop.test and deploys need the VPN.');
  const saved = (await events(page)).filter(event => event.name === 'memory_save');
  console.log('3 memory_save calls:', saved.length, '| answer:', remember.slice(0, 160));
  assert.ok(saved.some(event => event.result.ok), 'Expected Gemma to call memory_save.');
  results.memorySave = 'pass';

  // 4. Semantic search over a workspace folder finds code by meaning.
  await page.getByRole('button', { name: /New chat/ }).click();
  await instance.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, folder);
  await page.getByRole('button', { name: 'Choose folder', exact: true }).click();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await page.locator('#context-folder').getByText(folder).waitFor();
  const where = await ask(page, 'Where does this project configure its database connection? Give the file path.');
  const used = (await events(page)).map(event => event.name);
  console.log('4 tools:', used.join(', '), '| answer:', where.slice(0, 200));
  assert.match(where, /storage\.js/);
  results.semantic = used.includes('workspace_semantic_search') ? 'pass (semantic search)' : 'pass (other tools: ' + used.join(', ') + ')';

  if (shots) {
    await page.getByRole('button', { name: /Activity/ }).click();
    await page.screenshot({ path: join(shots, 'phase2-activity.png') });
    await page.getByRole('button', { name: 'Memory', exact: true }).click();
    await page.locator('#learned-list .learned-row').first().waitFor();
    await page.screenshot({ path: join(shots, 'phase2-memory.png') });
  }
  assert.deepEqual(errors, []);
  console.log('Results:', JSON.stringify(results));
  console.log('Memory recall, skill routing, memory_save, and workspace search passed.');
} finally {
  await instance?.close().catch(() => {});
  const resolved = await realpath(temp);
  if (dirname(resolved) === await realpath(tmpdir()) && basename(resolved).startsWith('gemma-knowledge-check-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

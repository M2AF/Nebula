// End-to-end check of the agent's Margin Markdown tools in the real app, with a scripted model:
// 1. Writes notes.md into the chat folder; the agent opens it with md_open, replaces a line with md_replace,
//    and saves over notes.md with md_save (approving the real "Allow once" confirmation card in the UI).
//    Host readback (documentVerified), the run's .agent-outcome badge (verified), and an independent disk read
//    confirm the exact saved Markdown content.
// 2. A second request claims a save (missing-notes.md) without calling md_save or md_save_copy; no file may
//    appear and the run outcome must be blocked (not verified).
// No real model runs and the GPU is off (--disable-gpu).
// Usage: node markdown-agent-check.mjs   (set NEBULA_PC_EXECUTABLE for the packaged app)
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { cp, mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('markdown-agent'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-markdown-agent-')), project = join(profile, 'project');
const filesDir = join(profile, 'output', 'Files');
await mkdir(project, { recursive: true });
await mkdir(filesDir, { recursive: true });
if (process.env.NEBULA_PC_EXECUTABLE) {
  await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-markdown'), join(profile, 'addons', 'margin-markdown'), { recursive: true });
}

const NOTE_FILE = 'notes.md';
const MISSING_FILE = 'missing-notes.md';
const INITIAL_TEXT = '# Release Notes\n\n- Status: draft\n';
const EXPECTED_TEXT = '# Release Notes\n\n- Status: verified\n';
await writeFile(join(project, NOTE_FILE), INITIAL_TEXT, 'utf8');

const prompts = {
  save: 'In Margin Markdown, open ' + NOTE_FILE + ', replace "- Status: draft" with "- Status: verified", and save ' + NOTE_FILE + '.',
  claim: 'In Margin Markdown, save a copy as ' + MISSING_FILE + ' in the chat folder.'
};

let scenario = 'save', offered = {};
const calls = [], observed = { save: [], claim: [] };
const parseToolResults = messages => messages
  .filter(m => m.role === 'tool')
  .map(m => { try { return { name: m.tool_name || m.name || '', data: JSON.parse(m.content) }; } catch { return { name: m.tool_name || m.name || '', data: { raw: m.content } }; } });

const step = body => {
  const start = body.messages.findLastIndex(m => m.role === 'user' && String(m.content).includes(prompts[scenario]));
  const turn = body.messages.slice(start + 1);
  const has = name => body.tools?.some(t => t.function.name === name);
  const done = turn.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || []).map(c => c.function.name);
  const toolOutputs = parseToolResults(turn);

  observed[scenario] = toolOutputs
    .filter(r => r.data && typeof r.data === 'object' && 'documentVerified' in r.data)
    .map(r => ({
      tool: r.name,
      verified: r.data.documentVerified,
      ...(r.data.documentProblem ? { problem: r.data.documentProblem } : {}),
      ...(r.data.saved !== undefined ? { saved: r.data.saved } : {}),
      ...(r.data.file ? { file: r.data.file } : {})
    }));

  const call = (name, args) => ({
    tool_calls: [{ function: has(name) ? { name, arguments: args } : { name: 'tool_search', arguments: { query: name } } }]
  });
  offered = {
    tools: body.tools?.map(t => t.function.name),
    lastResult: String(turn.filter(m => m.role === 'tool').at(-1)?.content ?? '').slice(0, 1000)
  };
  if (done.filter(n => n === 'tool_search').length > 6) return { content: 'The required Margin Markdown tool could not be loaded.' };

  if (scenario === 'save') {
    if (!done.includes('md_open')) return call('md_open', { path: NOTE_FILE });
    if (!done.includes('md_replace')) return call('md_replace', { find: '- Status: draft', replace: '- Status: verified' });
    if (!done.includes('md_save')) return call('md_save', {});
    return { content: 'Opened ' + NOTE_FILE + ', updated the status line, and saved ' + NOTE_FILE + '.' };
  }

  // Failure scenario: claim a save without calling md_save or md_save_copy.
  return { content: 'Saved a copy as ' + MISSING_FILE + ' in the chat folder.' };
};

const server = createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/chat') {
    const message = step(JSON.parse(raw));
    calls.push(scenario + ':' + (message.tool_calls?.[0]?.function?.name || 'answer'));
    res.end(JSON.stringify({ message, done: true, eval_count: 3, prompt_eval_count: 300 }) + '\n');
    return;
  }
  res.end(JSON.stringify(
    req.url === '/api/version' ? { version: '0.40.21' } :
    req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b' }, { name: 'gemma4:e4b-it-q4_K_M' }, { name: 'embeddinggemma' }] } :
    req.url === '/api/ps' ? { models: [] } : {}
  ));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.chats[0].folder = project;
state.settings = normalizeSettings({
  setupDone: true,
  pcAssistantEnabled: false,
  cpuAdvisor: false,
  ollamaAutoStart: false,
  comfyAutoStart: false,
  unslothAutoStart: false,
  preloadModel: false,
  ollamaUrl: host,
  comfyUrl: host,
  swarmWorkers: 0,
  numCtx: 8192
});
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const errors = [], checks = [], pass = name => { checks.push(name); console.log('  ok  ' + name); };
const outcome = page => page.locator('.agent-outcome').last().getAttribute('data-outcome');

async function ask(page, prompt, { approveSave = false } = {}) {
  const before = await page.locator('.agent-outcome').count();
  await page.locator('#prompt').fill(prompt);
  await page.locator('#ask').click();
  let approvedCount = 0;
  if (approveSave) {
    const allow = page.getByRole('button', { name: 'Allow once', exact: true }).first();
    await allow.waitFor({ timeout: 60000 });
    await allow.click();
    approvedCount++;
  }
  await page.waitForFunction(
    n => document.querySelectorAll('.agent-outcome').length > n && document.querySelector('#stop').hidden,
    before,
    { timeout: 180000 }
  );
  return { approvedCount };
}

let app;
try {
  // CPU only: no GPU process work while other jobs hold the GPU.
  app = await electron.launch({
    ...(process.env.NEBULA_PC_EXECUTABLE
      ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: ['--disable-gpu'] }
      : { args: [resolve('desktop.mjs'), '--disable-gpu'] }),
    env: {
      ...process.env,
      GEMMA_HARNESS_USER_DATA: profile,
      GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'),
      OLLAMA_HOST: host,
      GEMMA_PHONE_HOST: '127.0.0.1',
      GEMMA_PHONE_PORT: '49701'
    }
  });
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);

  const gpu = await app.evaluate(({ app }) => app.getGPUFeatureStatus());
  assert.doesNotMatch(gpu.gpu_compositing + ' ' + gpu.webgl, /^enabled|\benabled/, 'the GPU is off: ' + JSON.stringify(gpu));

  // 1. Success case: md_open -> md_replace -> md_save (approved in UI) -> exact disk match + verified outcome.
  const { approvedCount } = await ask(page, prompts.save, { approveSave: true });
  assert.equal(approvedCount, 1, 'md_save prompted for user approval and was approved');
  const savedText = await readFile(join(project, NOTE_FILE), 'utf8');
  assert.equal(savedText.replace(/\r\n/g, '\n'), EXPECTED_TEXT, 'saved Markdown file matches exact edited text');
  const replaceObs = observed.save.find(r => r.tool === 'md_replace');
  const saveObs = observed.save.find(r => r.tool === 'md_save');
  assert.ok(replaceObs && replaceObs.verified === true, 'host readback confirms md_replace: ' + JSON.stringify(observed.save));
  assert.ok(saveObs && saveObs.verified === true, 'host readback confirms md_save: ' + JSON.stringify(observed.save));
  assert.equal(await outcome(page), 'verified');
  pass('the agent opens ' + NOTE_FILE + ', replaces the status line, saves after UI approval, and exact disk content + host readback confirm Verified');
  await page.screenshot({ path: join(out, variant + '-saved.png') });

  // 2. Failure case: fabricated save claim with no md_save or md_save_copy call.
  scenario = 'claim';
  await ask(page, prompts.claim);
  assert.equal((await readdir(project)).includes(MISSING_FILE), false, 'no file was written in chat folder for fabricated save');
  assert.equal((await readdir(filesDir)).includes(MISSING_FILE), false, 'no file was written in Files folder for fabricated save');
  const claimed = await outcome(page);
  assert.equal(claimed, 'blocked', 'a claimed save that never happened must end blocked');
  pass('a run that claims ' + MISSING_FILE + ' without saving ends ' + claimed + ', with no file written');
  await page.screenshot({ path: join(out, variant + '-claimed.png') });

  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({
    ok: true,
    variant,
    gpu,
    approvedCount,
    savedText: savedText.replace(/\r\n/g, '\n'),
    checks,
    calls,
    observed,
    claimed,
    errors
  }, null, 2));
  console.log(variant + ' Markdown agent checks passed (' + checks.length + ')');
} catch (e) {
  if (app) await (await app.firstWindow()).screenshot({ path: join(out, variant + '-failure.png') }).catch(() => {});
  await writeFile(join(out, variant + '.json'), JSON.stringify({
    ok: false,
    variant,
    checks,
    calls,
    observed,
    offered,
    error: String(e.stack || e).slice(0, 3000),
    errors
  }, null, 2));
  throw e;
} finally {
  if (app) {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close().catch(() => {});
  }
  await new Promise(r => server.close(r));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}

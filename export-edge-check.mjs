// Native Electron CPU-only check for large exports (4000x3000 12MP Photoshoot PNG at scale=4)
// in a disposable profile, from source or packaged Nebula (NEBULA_PC_EXECUTABLE).
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { cp, mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';
import { imageSize } from './artifact-checks.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('export-edge'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-export-edge-app-')), project = join(profile, 'project');
await mkdir(project, { recursive: true });
if (process.env.NEBULA_PC_EXECUTABLE) {
  await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-photoshoot'), join(profile, 'addons', 'margin-photoshoot'), { recursive: true });
}

const EXPORTED = 'Large-poster-4x.png';
const prompt = 'In Margin Photoshoot, create a 1000x750 design, add a shape, and export it at scale 4 (4000x3000) as ' + EXPORTED + ' in the chat folder.';

const calls = [], observed = [];
const parseToolResults = messages => messages
  .filter(m => m.role === 'tool')
  .map(m => { try { return { name: m.tool_name || m.name || '', data: JSON.parse(m.content) }; } catch { return { name: m.tool_name || m.name || '', data: { raw: m.content } }; } });

const step = body => {
  const start = body.messages.findLastIndex(m => m.role === 'user' && String(m.content).includes(prompt));
  const turn = body.messages.slice(start + 1);
  const has = name => body.tools?.some(t => t.function.name === name);
  const done = turn.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || []).map(c => c.function.name);
  observed.length = 0;
  for (const r of parseToolResults(turn)) {
    if (r.data && typeof r.data === 'object' && 'documentVerified' in r.data) {
      observed.push({ tool: r.name, verified: r.data.documentVerified, ...(r.data.saved ? { saved: r.data.saved } : {}), ...(r.data.width ? { width: r.data.width, height: r.data.height } : {}) });
    }
  }
  const call = (name, args) => ({ tool_calls: [{ function: has(name) ? { name, arguments: args } : { name: 'tool_search', arguments: { query: name } } }] });
  if (done.filter(n => n === 'tool_search').length > 6) return { content: 'Could not load Photoshoot tool.' };
  if (!done.includes('photo_new')) return call('photo_new', { width: 1000, height: 750, background: '#0f172a', name: 'LargePoster' });
  if (!done.includes('photo_add_shape')) return call('photo_add_shape', { shape: 'rect', x: 80, y: 80, width: 300, height: 200, props: { fill: '#f59e0b' } });
  if (!done.includes('photo_export')) return call('photo_export', { format: 'png', name: EXPORTED.replace(/\.png$/, ''), scale: 4, folder: 'chat' });
  return { content: 'Created the 1000x750 design and exported a 4000x3000 PNG as ' + EXPORTED + ' in the chat folder.' };
};

const server = createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/chat') {
    const message = step(JSON.parse(raw));
    calls.push(message.tool_calls?.[0]?.function?.name || 'answer');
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
  setupDone: true, pcAssistantEnabled: false, cpuAdvisor: false, ollamaAutoStart: false, comfyAutoStart: false,
  unslothAutoStart: false, preloadModel: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0, numCtx: 8192
});
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const errors = [];
let app;
try {
  app = await electron.launch({
    ...(process.env.NEBULA_PC_EXECUTABLE
      ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: ['--disable-gpu'] }
      : { args: [resolve('desktop.mjs'), '--disable-gpu'] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), OLLAMA_HOST: host, GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49702' }
  });
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);

  const before = await page.locator('.agent-outcome').count();
  await page.locator('#prompt').fill(prompt);
  await page.locator('#ask').click();
  await page.waitForFunction(n => document.querySelectorAll('.agent-outcome').length > n && document.querySelector('#stop').hidden, before, { timeout: 180000 });

  assert.ok((await readdir(project)).includes(EXPORTED), 'large 4000x3000 PNG exists');
  const bytes = await readFile(join(project, EXPORTED));
  const dims = imageSize(bytes, 'png');
  assert.deepEqual(dims, [4000, 3000], 'independent header check confirms 4000x3000');
  const expObs = observed.find(r => r.saved === EXPORTED);
  assert.ok(expObs && expObs.verified === true, 'host readback confirms large export: ' + JSON.stringify(observed));
  assert.equal(await page.locator('.agent-outcome').last().getAttribute('data-outcome'), 'verified');
  assert.deepEqual(errors, []);

  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: true, variant, dims, bytes: bytes.length, calls, observed, errors }, null, 2));
  console.log('  ok  ' + variant + ' large 4000x3000 (12MP) Photoshoot PNG export verified (' + bytes.length + ' bytes)');
} finally {
  if (app) { await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {}); await app.close().catch(() => {}); }
  await new Promise(r => server.close(r));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}

// End-to-end check of the agent's Margin Word tools in the real app, with a scripted model: the agent adds a
// line to a new document in the real Margin Word editor and saves a .docx copy into the chat folder. The save is
// read back by the host and, independently here, by unzipping the file. A second request claims a save it never
// made; that run must not be shown as verified and no file may appear. No real model runs and the GPU is off.
// Usage: node word-agent-check.mjs   (set NEBULA_PC_EXECUTABLE for the packaged app)
// From source, native/margin-word must hold the git-ignored WordCraft build (wordcraft_web.js, .wasm, wordcraft.json,
// snippets/, licenses/); a fresh worktree lacks it, and the agent then has no word_ tools at all.
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { cp, mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';
import { checkDocxFormatting } from './artifact-checks.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('word-agent'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-word-agent-')), project = join(profile, 'project');
await mkdir(project, { recursive: true });
if (process.env.NEBULA_PC_EXECUTABLE) await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-word'), join(profile, 'addons', 'margin-word'), { recursive: true });

const ADDED = 'Quarterly total: 42 units & rising', SAVED = 'Quarterly-report.docx';
const CLAIMED = 'Second total: 7 units', MISSING = 'Second-report.docx';
const FORMATTED = 'Quarterly-formatted.docx', MISSING_FMT = 'Quarterly-heading2.docx';
const prompts = {
  save: 'In Margin Word, add the line "' + ADDED + '" to the document and save a copy as ' + SAVED + ' in the chat folder.',
  claim: 'In Margin Word, add the line "' + CLAIMED + '" to the document and save a copy as ' + MISSING + ' in the chat folder.',
  format: 'In Margin Word, format the current paragraph as Heading1 without changing the text and save a copy as ' + FORMATTED + ' in the chat folder.',
  formatClaim: 'In Margin Word, format the current paragraph as Heading2 and save a copy as ' + MISSING_FMT + ' in the chat folder.',
};

// Raw word/document.xml and plain text read straight from a .docx file.
function docxXmlRaw(bytes) {
  const files = unzipSync(new Uint8Array(bytes));
  assert.ok(files['[Content_Types].xml'] && files['word/document.xml'], 'the copy is an Office Open XML document');
  return strFromU8(files['word/document.xml']);
}
function docxText(bytes) {
  const xml = docxXmlRaw(bytes);
  return (xml.match(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<\/w:p>/g) || []).map(t => t === '</w:p>' ? '\n' : t.replace(/<[^>]*>/g, '')).join('')
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&');
}

let scenario = 'save', offered = {};
const calls = [], observed = { save: [], claim: [], format: [], formatClaim: [] };
const results = messages => messages.filter(m => m.role === 'tool').map(m => { try { return JSON.parse(m.content); } catch { return { raw: m.content }; } });
const step = body => {
  // Only this request's turn: earlier turns stay in the history.
  const start = body.messages.findLastIndex(m => m.role === 'user' && String(m.content).includes(prompts[scenario]));
  const turn = body.messages.slice(start + 1), has = name => body.tools?.some(t => t.function.name === name);
  const done = turn.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || []).map(c => c.function.name);
  observed[scenario] = results(turn).filter(r => 'documentVerified' in r).map(r => ({ verified: r.documentVerified, ...(r.documentProblem ? { problem: r.documentProblem } : {}), ...(r.saved ? { saved: r.saved } : {}) }));
  // Like a small model, search for each tool that is not loaded yet.
  const call = (name, args) => ({ tool_calls: [{ function: has(name) ? { name, arguments: args } : { name: 'tool_search', arguments: { query: name.replace(/_/g, ' ') } } }] });
  offered = { tools: body.tools?.map(t => t.function.name), lastResult: String(turn.filter(m => m.role === 'tool').at(-1)?.content ?? '').slice(0, 800) };
  // A tool that searching never loads is a failure here, not a reason to spend the whole step budget.
  if (done.filter(n => n === 'tool_search').length > 4) return { content: 'The tool could not be loaded.' };
  if (scenario === 'format') {
    if (!done.includes('word_command')) return call('word_command', { command: 'para.style', params: { style: 'Heading1' } });
    if (!done.includes('word_save')) return call('word_save', { format: 'docx', name: FORMATTED.replace(/\.docx$/, ''), folder: 'chat' });
    return { content: 'Formatted the paragraph as Heading1 and saved ' + FORMATTED + ' in the chat folder.' };
  }
  if (scenario === 'formatClaim') {
    return { content: 'Formatted the paragraph as Heading2 and saved ' + MISSING_FMT + ' in the chat folder.' };
  }
  const text = scenario === 'save' ? ADDED : CLAIMED;
  if (!done.includes('word_command')) return call('word_command', { command: 'text.insert', params: { text: (scenario === 'claim' ? ' ' : '') + text } });
  if (scenario === 'save' && !done.includes('word_save')) return call('word_save', { format: 'docx', name: SAVED.replace(/\.docx$/, ''), folder: 'chat' });
  return { content: scenario === 'save' ? 'Added the total line and saved ' + SAVED + ' in the chat folder.' : 'Added the line and saved ' + MISSING + ' in the chat folder.' };
};
const server = createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/chat') { const message = step(JSON.parse(raw)); calls.push(scenario + ':' + (message.tool_calls?.[0]?.function?.name || 'answer')); res.end(JSON.stringify({ message, done: true, eval_count: 3, prompt_eval_count: 300 }) + '\n'); return; }
  res.end(JSON.stringify(req.url === '/api/version' ? { version: '0.40.21' } : req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b' }, { name: 'gemma4:e4b-it-q4_K_M' }, { name: 'embeddinggemma' }] } : req.url === '/api/ps' ? { models: [] } : {}));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port, state = migrateWorkspace();
state.chats[0].folder = project;
state.settings = normalizeSettings({ setupDone: true, pcAssistantEnabled: false, cpuAdvisor: false, ollamaAutoStart: false, comfyAutoStart: false, unslothAutoStart: false,
  preloadModel: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0, numCtx: 8192 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
const errors = [], checks = [], pass = name => { checks.push(name); console.log('  ok  ' + name); };
const outcome = page => page.locator('.agent-outcome').last().getAttribute('data-outcome');
const ask = async (page, prompt) => {
  const before = await page.locator('.agent-outcome').count();
  await page.locator('#prompt').fill(prompt);
  await page.locator('#ask').click();
  await page.waitForFunction(n => document.querySelectorAll('.agent-outcome').length > n && document.querySelector('#stop').hidden, before, { timeout: 180000 });
};

let app;
try {
  // CPU only: no GPU process work while other jobs hold the GPU.
  app = await electron.launch({ ...(process.env.NEBULA_PC_EXECUTABLE ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: ['--disable-gpu'] } : { args: [resolve('desktop.mjs'), '--disable-gpu'] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), OLLAMA_HOST: host, GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49698' } });
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);
  const gpu = await app.evaluate(({ app }) => app.getGPUFeatureStatus());
  assert.doesNotMatch(gpu.gpu_compositing + ' ' + gpu.webgl, /^enabled|\benabled/, 'the GPU is off: ' + JSON.stringify(gpu));

  await ask(page, prompts.save);
  const saved = join(project, SAVED);
  assert.ok((await readdir(project)).includes(SAVED), 'the copy is in the chat folder');
  assert.match(docxText(await readFile(saved)), /Quarterly total: 42 units & rising/);
  assert.deepEqual(observed.save, [{ verified: true }, { verified: true, saved: SAVED }], 'host readback confirms the edit and the save');
  assert.equal(await outcome(page), 'verified');
  pass('the agent adds a line in the real Margin Word editor and saves ' + SAVED + '; the host and an independent unzip both read the line back');
  await page.screenshot({ path: join(out, variant + '-saved.png') });

  scenario = 'claim';
  await ask(page, prompts.claim);
  assert.equal((await readdir(project)).includes(MISSING), false, 'no copy was made');
  assert.deepEqual(observed.claim, [{ verified: true }], 'the edit itself is confirmed');
  const claimed = await outcome(page);
  assert.notEqual(claimed, 'verified', 'a save that never happened is not shown as verified');
  pass('a run that claims ' + MISSING + ' without saving ends ' + claimed + ', with no file written');
  await page.screenshot({ path: join(out, variant + '-claimed.png') });

  // 3. Formatting-only change: unchanged plain text, Heading1 style verified by host + independent DOCX XML.
  const beforeXml = docxXmlRaw(await readFile(saved));
  assert.notEqual(checkDocxFormatting(beforeXml, [{ kind: 'style', value: 'Heading1' }]), '', 'unformatted copy does not yet have Heading1');
  scenario = 'format';
  await ask(page, prompts.format);
  const formattedPath = join(project, FORMATTED);
  assert.ok((await readdir(project)).includes(FORMATTED), 'the formatted copy is in the chat folder');
  const formattedBytes = await readFile(formattedPath);
  const formattedXml = docxXmlRaw(formattedBytes);
  assert.equal(checkDocxFormatting(formattedXml, [{ kind: 'style', value: 'Heading1' }]), '', 'independent DOCX XML confirms Heading1 style');
  assert.match(docxText(formattedBytes), /Quarterly total: 42 units & rising/, 'plain text preserved during formatting-only edit');
  assert.deepEqual(observed.format, [{ verified: true }, { verified: true, saved: FORMATTED }], 'host readback confirms formatting-only edit and save');
  assert.equal(await outcome(page), 'verified');
  pass('a formatting-only Heading1 change saves ' + FORMATTED + '; host readback and independent DOCX XML confirm Heading1');
  await page.screenshot({ path: join(out, variant + '-formatted.png') });

  // 4. Negative formatting case: claims Heading2 + save without calling tools.
  scenario = 'formatClaim';
  await ask(page, prompts.formatClaim);
  assert.equal((await readdir(project)).includes(MISSING_FMT), false, 'no file written for claimed Heading2 save');
  const formatClaimed = await outcome(page);
  assert.notEqual(formatClaimed, 'verified', 'claimed formatting without tools must not be verified');
  pass('a run that claims Heading2 formatting and ' + MISSING_FMT + ' without tools ends ' + formatClaimed + ', with no file written');

  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: true, variant, gpu, checks, calls, observed, claimed, formatClaimed, errors }, null, 2));
  console.log(variant + ' Word agent checks passed (' + checks.length + ')');
} catch (e) {
  if (app) await (await app.firstWindow()).screenshot({ path: join(out, variant + '-failure.png') }).catch(() => {});
  await writeFile(join(out, variant + '.json'), JSON.stringify({ ok: false, variant, checks, calls, observed, offered, error: String(e.stack || e).slice(0, 3000), errors }, null, 2));
  throw e;
} finally {
  if (app) { await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {}); await app.close().catch(() => {}); }
  await new Promise(r => server.close(r));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}

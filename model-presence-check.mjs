// Isolated Electron checks: all model traffic goes to owned fixtures, never real models or user data.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';
const profile = await mkdtemp(join(tmpdir(), 'nebula-presence-'));
const evidence = checkDir('model-presence');
await mkdir(evidence, { recursive: true });
let releaseCpu = () => {}, cpuCalls = 0, gpuCalls = 0, cpuModelBytes = 64e9;
let reverse = false, releaseGpuPeer = () => {}, gpuPeerWire;
const requests = [];
function server(cpu) {
  return createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push({ cpu, path: req.url, body });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/version') return res.end('{"version":"0.40.21"}');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: ['gemma4:12b', 'gemma4:e4b-it-q4_K_M', 'embeddinggemma', 'qwen4:35b-a3b-q4_K_M'].map(name => ({ name, size: name.startsWith('qwen') ? cpuModelBytes : 1e9 })) }));
    if (req.url === '/api/ps') return res.end('{"models":[]}');
    if (req.url === '/api/embed') return res.end('{"embeddings":[[1,0,0]]}');
    if (req.url !== '/api/chat') return res.end('{"done":true}');
    const done = message => res.end(JSON.stringify({ message, done: true, done_reason: 'stop', prompt_eval_count: 100, eval_count: 10 }) + '\n');
    if (!cpu) {
      if (reverse && !body.tools?.length) {
        gpuPeerWire = body;
        res.write(JSON.stringify({ message: { thinking: 'Reviewing independently on Smart.' }, done: false }) + '\n');
        await new Promise(resolve => { releaseGpuPeer = resolve; res.once('close', resolve); });
        if (!res.destroyed) done({ content: 'GPU peer answer: 5.' });
        return;
      }
      if (gpuCalls++ === 0) return done({ content: 'I cannot find a tool named cpu_second_opinion.' });
      if (body.messages.some(message => message.role === 'tool' && ['cpu_second_opinion', 'second_opinion'].includes(message.tool_name))) return done({ content: 'Reviewed with Qwen.' });
      return done({ tool_calls: [{ function: { name: 'cpu_second_opinion', arguments: { question: 'Check this addition.', context: '2 plus 3.' } } }] });
    }
    cpuCalls++;
    if (reverse) {
      if (body.messages.some(message => message.role === 'tool' && message.tool_name === 'second_opinion')) return done({ content: 'Compared with Gemma.' });
      return done({ tool_calls: [{ function: { name: 'second_opinion', arguments: { question: 'Compute 2 plus 3 independently.' } } }] });
    }
    res.write(JSON.stringify({ message: { thinking: 'Checking the request.' }, done: false }) + '\n');
    await new Promise(resolve => { releaseCpu = resolve; res.once('close', resolve); });
    if (!res.destroyed) done({ content: 'CPU answer.' });
  });
}
const gpu = server(false), cpu = server(true);
const listen = (server, port) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
await listen(gpu, 0);
try { await listen(cpu, 11436); } catch (error) { gpu.close(); throw new Error('CPU fixture port is occupied; no real service was touched: ' + error.message); }
const host = 'http://127.0.0.1:' + gpu.address().port;
const initial = migrateWorkspace();
initial.settings = normalizeSettings({ ollamaUrl: host, setupDone: true, ollamaAutoStart: false, cpuAdvisor: true, cpuAllowPaging: false, swarmWorkers: 0 });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(initial));
let instance;
const errors = [];
async function open() {
  instance = await electron.launch({ ...(process.env.NEBULA_PRESENCE_EXECUTABLE
    ? { executablePath: process.env.NEBULA_PRESENCE_EXECUTABLE, args: [] }
    : { args: [fileURLToPath(new URL('./desktop.mjs', import.meta.url))] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'outputs'), OLLAMA_HOST: host } });
  const page = await instance.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.locator('#use-smart').waitFor();
  return page;
}
const avatar = (page, family) => page.locator('#model-presence [data-family="' + family + '"]');
try {
  let page = await open();
  await avatar(page, 'gemma').waitFor({ state: 'visible' });
  assert.equal(await avatar(page, 'qwen').isVisible(), false);
  assert.ok(await avatar(page, 'gemma').locator('img').evaluate(img => img.complete && img.naturalWidth > 0));
  await page.locator('#use-qwen').click();
  await page.waitForFunction(() => document.querySelector('#use-qwen').getAttribute('aria-pressed') === 'true' && !document.querySelector('#use-qwen').disabled);
  await page.waitForFunction(() => document.querySelector('#chat-state').textContent.includes('safe RAM budget'));
  await page.waitForFunction(() => document.querySelector('#rt-model').dataset.state === 'idle', { timeout: 3000 });
  assert.equal(await page.locator('#rt-model .rt-bar').isVisible(), false);
  await page.locator('#prompt').fill('Say hello.'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText(/Task failed\. CPU model is/).waitFor();
  await page.waitForFunction(() => !document.querySelector('#use-smart').disabled);
  assert.equal(await page.locator('#rt-model').getAttribute('data-state'), 'idle');
  assert.equal(cpuCalls, 0, 'RAM rejection must not start inference');
  await page.screenshot({ path: join(evidence, 'preload-rejected.png') });
  cpuModelBytes = 1e9;
  // The admission rejection above is intentional. Subsequent transport tests must not depend on
  // free system RAM while another authorized model import/build is running.
  await page.evaluate(() => window.workspace.saveSettings({ cpuAllowPaging: true }));
  await page.locator('#use-smart').click();
  await page.waitForFunction(() => !document.querySelector('#use-smart').disabled && document.querySelector('#use-smart').getAttribute('aria-pressed') === 'true');
  await page.locator('#use-qwen').click();
  await page.waitForFunction(() => !document.querySelector('#use-qwen').disabled && document.querySelector('#use-qwen').getAttribute('aria-pressed') === 'true');
  reverse = true;
  await page.locator('#prompt').fill('Ask Gemma for a second opinion on 2 plus 3.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#model-presence').dataset.dual === 'true' && document.querySelector('[data-family=gemma]').dataset.state === 'thinking');
  assert.equal(gpuPeerWire.model, 'gemma4:12b');
  assert.equal(gpuPeerWire.tools, undefined, 'peer has no tools in the reverse direction either');
  assert.notEqual(gpuPeerWire.options.num_gpu, 0, 'reverse peer uses Smart placement');
  const mainCpuWire = requests.findLast(r => r.cpu && r.path === '/api/chat' && r.body.tools?.some(t => t.function.name === 'second_opinion'));
  assert.ok(mainCpuWire);
  assert.equal(mainCpuWire.body.tools.filter(t => /second_opinion/.test(t.function.name)).length, 1);
  await page.screenshot({ path: join(evidence, 'qwen-consults-smart.png') });
  releaseGpuPeer();
  await page.getByText('Compared with Gemma.', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('#use-qwen').disabled);
  assert.equal(await avatar(page, 'gemma').isVisible(), false);
  await page.locator('#prompt').fill('Ask Gemma for a second opinion again.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-family=gemma]').dataset.state === 'thinking');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#use-qwen').disabled && document.querySelector('[data-family=gemma]').hidden);
  releaseGpuPeer();
  reverse = false;
  await avatar(page, 'qwen').waitFor({ state: 'visible' });
  assert.equal(await avatar(page, 'gemma').isVisible(), false);
  await page.locator('#prompt').fill('Hi what are you good at?'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-family=qwen]').dataset.state === 'thinking');
  assert.equal(await avatar(page, 'qwen').locator('img').evaluate(img => getComputedStyle(img).animationName), 'model-think');
  await page.screenshot({ path: join(evidence, 'qwen-thinking.png') });
  releaseCpu();
  await page.getByText('CPU answer.', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('#use-smart').disabled);
  assert.equal(await page.locator('.message.assistant .message-role').last().textContent(), 'Qwen');
  const wire = requests.find(r => r.cpu && r.path === '/api/chat' && !r.body.tools?.length);
  assert.equal(wire.body.options.num_gpu, 0); assert.equal(wire.body.options.num_ctx, 8192);
  assert.equal(wire.body.tools, undefined, 'a basic greeting must not carry tool schemas');
  assert.ok(JSON.stringify(wire.body.messages).length < 8000, 'greeting must leave context for the answer');
  await writeFile(join(evidence, 'greeting-request.json'), JSON.stringify(wire.body, null, 2));
  await page.locator('#use-smart').click();
  await page.waitForFunction(() => !document.querySelector('#use-smart').disabled && document.querySelector('#use-smart').getAttribute('aria-pressed') === 'true');
  await page.locator('#prompt').fill('Consult Qwen on this calculation.'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#model-presence').dataset.dual === 'true' && document.querySelector('[data-family=qwen]').dataset.state === 'thinking');
  assert.equal(await avatar(page, 'gemma').isVisible(), true); assert.equal(await avatar(page, 'qwen').isVisible(), true);
  assert.ok(gpuCalls >= 2, 'explicit consultation must retry a model refusal and reach the actual advisor');
  await page.screenshot({ path: join(evidence, 'both-working.png') });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await avatar(page, 'qwen').locator('img').evaluate(img => getComputedStyle(img).animationName), 'none');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#use-smart').disabled && document.querySelector('[data-family=qwen]').hidden);
  assert.equal(await page.locator('[data-state=thinking]').count(), 0);
  releaseCpu();
  await page.locator('#use-qwen').click();
  await page.waitForFunction(() => !document.querySelector('#use-qwen').disabled && document.querySelector('#use-qwen').getAttribute('aria-pressed') === 'true');
  await instance.close(); instance = null;
  page = await open(); await avatar(page, 'qwen').waitFor({ state: 'visible' });
  assert.equal(await avatar(page, 'gemma').isVisible(), false);
  assert.deepEqual(errors, []);
  await writeFile(join(evidence, process.env.NEBULA_PRESENCE_EXECUTABLE ? 'packaged-ui.json' : 'source-ui.json'), JSON.stringify({ ok: true, profile, cpuCalls, errors, cpuWire: wire.body.options }, null, 2));
  console.log('Direct Qwen, one shared second-opinion tool in both directions, legacy alias, dual logos, cancellation both ways, reduced motion and persistence passed.');
} finally {
  releaseCpu(); releaseGpuPeer(); await instance?.close(); gpu.closeAllConnections(); cpu.closeAllConnections(); gpu.close(); cpu.close();
}

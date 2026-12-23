// Desktop check for saved-image evidence. Use --live-comfy for one real render on a private ComfyUI process.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { PNG } from 'pngjs';
import { normalizeSettings } from './ollama.mjs';
import { migrateWorkspace } from './workspace-state.mjs';
import { checkDir } from './check-output.mjs';
import { ComfyClient } from './comfy.mjs';
import { ComfyServer, findComfy } from './comfy-launcher.mjs';

function png(size, visible = true) {
  const image = new PNG({ width: size, height: size });
  image.data.fill(visible ? 255 : 0);
  return PNG.sync.write(image);
}

const profile = await mkdtemp(join(checkDir('generated-image'), 'profile-'));
const outputRoot = join(profile, 'generated');
const folder = join(profile, 'workspace');
const jobs = new Map();
const serverMutations = [];
const pageErrors = [];
const imagePrompt = 'Generate a cactus image in a clay pot, exactly 1024x1024.';
const live = process.argv.includes('--live-comfy');
let mode, app, liveServer, chatCalls = 0;

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw || '{}');
  const json = value => response.end(JSON.stringify(value) + '\n');
  switch (url.pathname) {
    case '/api/tags': return json({ models: ['gemma4:12b', 'gemma4:e4b-it-q4_K_M', 'embeddinggemma'].map(name => ({ name })) });
    case '/api/ps': return json({ models: [] });
    case '/api/version': return json({ version: '0.40.21' });
    case '/api/generate': return json({ done: true });
    case '/api/embed': return json({ embeddings: [body.input].flat().map(() => [1, 0, 0]) });
    case '/api/chat': {
      chatCalls++;
      const message = { role: 'assistant', content: 'I generated the requested cactus image.' };
      if (mode === 'guided' && !jobs.has(mode)) {
        const available = body.tools?.some(tool => tool.function.name === 'image_generate');
        message.content = '';
        message.tool_calls = [{ function: available
          ? { name: 'image_generate', arguments: { prompt: 'A cactus in a terracotta pot under soft light', aspect: 'square', seed: 42 } }
          : { name: 'tool_search', arguments: { query: 'image_generate' } } }];
      }
      return json({ done: true, message, prompt_eval_count: 210, eval_count: 11 });
    }
    case '/system_stats': return json({ system: { comfyui_version: '0.45.6' }, devices: [] });
    case '/models/diffusion_models': return json(['z_image_turbo_bf16.safetensors']);
    case '/queue': return json({ queue_running: [], queue_pending: [] });
    case '/free':
    case '/interrupt':
      serverMutations.push(url.pathname);
      return json({});
    case '/prompt':
      jobs.set(mode, (jobs.get(mode) ?? 0) + 1);
      return json({ prompt_id: mode });
    case '/view': {
      const name = url.searchParams.get('filename');
      response.setHeader('content-type', 'image/png');
      return response.end(name === 'invalid.png' ? Buffer.from('invalid image')
        : png(name === 'wrong-size.png' ? 768 : 1024, name !== 'invisible.png'));
    }
  }
  if (url.pathname.startsWith('/history/')) {
    const id = url.pathname.slice('/history/'.length);
    return json({ [id]: { status: { status_str: 'success', completed: true },
      outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } });
  }
  response.writeHead(404).end();
});

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = 'http://127.0.0.1:' + server.address().port;
  let comfyUrl = host;
  if (live) {
    const install = await findComfy();
    assert.ok(install, 'ComfyUI must be installed for a real render');
    const portProbe = createServer();
    await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
    const { port } = portProbe.address();
    await new Promise(resolve => portProbe.close(resolve));
    comfyUrl = 'http://127.0.0.1:' + port;
    const output = join(profile, 'comfy-output');
    await mkdir(output);
    liveServer = new ComfyServer({ logDir: profile,
      find: async () => ({ ...install, extraArgs: [...(install.extraArgs ?? []), '--output-directory', output] }) });
    const status = await liveServer.ensure(new ComfyClient(comfyUrl));
    assert.ok(status.ok && status.started, status.error || 'the private ComfyUI must be started by this check');
  }
  const initial = migrateWorkspace();
  initial.chats[0].folder = folder;
  initial.settings = normalizeSettings({ backend: 'ollama', ollamaUrl: host, comfyUrl, ollamaAutoStart: false,
    comfyAutoStart: false, freeGpuForImages: true, setupDone: true, pcAssistantEnabled: false,
    cpuAdvisor: false, artifactsFolder: folder, numCtx: 8192 });
  await mkdir(folder);
  await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(initial));
  const executablePath = process.env.NEBULA_PC_EXECUTABLE;
  const entry = fileURLToPath(new URL('./desktop.mjs', import.meta.url));
  app = await electron.launch({
    ...(executablePath ? { executablePath, args: ['--disable-gpu'] } : { args: [entry, '--disable-gpu'] }),
    timeout: 40000,
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: outputRoot,
      OLLAMA_HOST: host, NEBULA_APPS_ONLY: '1', GEMMA_PHONE_PORT: '49717' }
  });
  const page = await app.firstWindow();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.waitForFunction(() => window.workspace && document.querySelector('#toggle-dock'));
  const imageDir = join(outputRoot, 'Images', initial.activeId);

  async function ask(nextMode, direct) {
    mode = nextMode;
    return page.evaluate(({ prompt, direct }) => window.workspace.ask(prompt, false, false, [], { image: true, direct }),
      { prompt: imagePrompt, direct });
  }

  for (const path of live ? ['direct'] : ['direct', 'guided']) {
    const run = await ask(path, path === 'direct');
    assert.equal(run.telemetry.outcome, 'verified', run.answer);
    if (!live) assert.equal(jobs.get(path), 1);
    assert.equal(run.generated.length, 1);
    const [{ name, width, height }] = run.generated;
    const decoded = PNG.sync.read(await readFile(join(imageDir, name)));
    assert.deepEqual([width, height, decoded.width, decoded.height], [1024, 1024, 1024, 1024]);
    assert.ok(decoded.data.some((byte, offset) => offset % 4 === 3 && byte >= 32), 'saved pixels are visible');
    if (path === 'direct') assert.equal(chatCalls, 0, 'direct mode must bypass the chat model');
    console.log('PASS ' + (live ? 'real ComfyUI ' : '') + path + ' generation verifies the independently decoded saved PNG');
  }

  if (!live) {
    const previousFiles = await readdir(imageDir);
    const claimed = await ask('claim', false);
    assert.equal(claimed.telemetry.outcome, 'blocked', claimed.answer);
    assert.match(claimed.answer, /no PNG was produced/i);
    assert.equal(jobs.has('claim'), false);
    assert.deepEqual(await readdir(imageDir), previousFiles);
    console.log('PASS earlier images cannot verify a fabricated claim in the same chat');

    for (const [path, problem] of [['wrong-size', /requested 1024×1024, got 768×768/],
      ['invisible', /no visible pixels/], ['invalid', /without a PNG header/]]) {
      const before = await readdir(imageDir);
      const run = await ask(path, true);
      assert.equal(run.telemetry.status, 'failed', run.answer);
      assert.match(run.answer, problem);
      assert.equal(jobs.get(path), 1);
      if (path === 'invalid') assert.deepEqual(await readdir(imageDir), before);
      else assert.equal(run.telemetry.reason, 'missing-image');
      console.log('PASS direct generation fails verification (' + path + ')');
    }
    assert.deepEqual(serverMutations, [], 'the external image server keeps its models loaded');
  }
  assert.deepEqual(pageErrors, []);
} finally {
  try { await app?.close(); }
  finally {
    await liveServer?.stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

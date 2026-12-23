// End-to-end check of the agent's Margin Photoshoot tools in the real app, with a scripted model:
// 1. Writes a 400x300 RGBA PNG fixture in the chat folder; the agent opens it with photo_open, resizes the
//    canvas to 640x360 with photo_canvas, adds a shape layer with photo_add_shape, and exports a PNG to the
//    chat folder with photo_export. Host readback (documentVerified), the run's .agent-outcome badge
//    (verified), and an independent PNG chunk + zlib pixel decode confirm exact 640x360 dimensions.
// 2. A second request claims an export (Missing-banner.png) without calling photo_export; no file may appear
//    and the run outcome must be blocked (not verified).
// No real model runs and the GPU is off (--disable-gpu).
// Usage: node photoshoot-agent-check.mjs   (set NEBULA_PC_EXECUTABLE for the packaged app)
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { cp, mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('photoshoot-agent'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-photoshoot-agent-')), project = join(profile, 'project');
await mkdir(project, { recursive: true });
if (process.env.NEBULA_PC_EXECUTABLE) {
  await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-photoshoot'), join(profile, 'addons', 'margin-photoshoot'), { recursive: true });
}

const INPUT_PNG = 'input-banner.png';
const EXPORTED = 'Resized-banner.png';
const MISSING = 'Missing-banner.png';
const TARGET_W = 640;
const TARGET_H = 360;

function makePng(width, height, pixel) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      raw.set(pixel(x, y), y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// Independent PNG parser + zlib pixel decoder (verifies signature, CRCs, IHDR, IDAT inflate, IEND).
function decodePng(bytes) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(bytes.length > 33 && bytes.subarray(0, 8).equals(sig), 'valid PNG signature');
  let offset = 8, width = 0, height = 0, bitDepth = 0, colorType = -1, sawIend = false;
  const idatParts = [];
  while (offset + 12 <= bytes.length) {
    const len = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii');
    const data = bytes.subarray(offset + 8, offset + 8 + len);
    const expectedCrc = bytes.readUInt32BE(offset + 8 + len);
    const actualCrc = crc32(bytes.subarray(offset + 4, offset + 8 + len));
    assert.equal(actualCrc, expectedCrc, 'valid CRC32 for PNG chunk ' + type);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
    offset += 12 + len;
  }
  assert.ok(width > 0 && height > 0, 'IHDR dimensions present');
  assert.ok(idatParts.length > 0 && sawIend, 'IDAT and IEND chunks present');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  assert.ok(channels, 'supported PNG colorType: ' + colorType);
  const inflated = inflateSync(Buffer.concat(idatParts));
  const expectedBytes = height * (1 + Math.ceil((width * channels * bitDepth) / 8));
  assert.equal(inflated.length, expectedBytes, 'decoded pixel buffer matches IHDR dimensions');
  let nonZeroBytes = 0;
  for (let i = 0; i < inflated.length; i++) if (inflated[i] !== 0) nonZeroBytes++;
  return { width, height, bitDepth, colorType, channels, fileBytes: bytes.length, decodedBytes: inflated.length, nonZeroBytes };
}

await writeFile(
  join(project, INPUT_PNG),
  makePng(400, 300, (x, y) => {
    const d = Math.hypot(x - 200, y - 150);
    return d < 65 ? [255, 200, 50, 255] : [Math.round(30 + x / 3), Math.round(45 + y / 3), 150, 255];
  })
);

const prompts = {
  export: 'In Margin Photoshoot, open ' + INPUT_PNG + ', resize the canvas to ' + TARGET_W + 'x' + TARGET_H + ', add a rectangle shape, and export the result as ' + EXPORTED + ' in the chat folder.',
  claim: 'In Margin Photoshoot, export the current design as ' + MISSING + ' in the chat folder.'
};

let scenario = 'export', offered = {};
const calls = [], observed = { export: [], claim: [] };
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
      ...(r.data.saved ? { saved: r.data.saved } : {}),
      ...(r.data.width ? { width: r.data.width, height: r.data.height } : {})
    }));

  const call = (name, args) => ({
    tool_calls: [{ function: has(name) ? { name, arguments: args } : { name: 'tool_search', arguments: { query: name.replace(/_/g, ' ') } } }]
  });
  offered = {
    tools: body.tools?.map(t => t.function.name),
    lastResult: String(turn.filter(m => m.role === 'tool').at(-1)?.content ?? '').slice(0, 1000)
  };
  if (done.filter(n => n === 'tool_search').length > 6) return { content: 'The required Photoshoot tool could not be loaded.' };

  if (scenario === 'export') {
    if (!done.includes('photo_open')) return call('photo_open', { path: INPUT_PNG });
    if (!done.includes('photo_canvas')) return call('photo_canvas', { action: 'resize', width: TARGET_W, height: TARGET_H, mode: 'scale' });
    if (!done.includes('photo_add_shape')) return call('photo_add_shape', { shape: 'rect', x: 40, y: 40, width: 120, height: 80, props: { fill: '#38bdf8' } });
    if (!done.includes('photo_export')) return call('photo_export', { format: 'png', name: EXPORTED.replace(/\.png$/, ''), folder: 'chat' });
    return { content: 'Opened ' + INPUT_PNG + ', resized the canvas to ' + TARGET_W + 'x' + TARGET_H + ', added a rectangle shape, and exported ' + EXPORTED + ' in the chat folder.' };
  }

  // Failure scenario: claim export without calling photo_export.
  return { content: 'Exported the current design as ' + MISSING + ' in the chat folder.' };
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
const ask = async (page, prompt) => {
  const before = await page.locator('.agent-outcome').count();
  await page.locator('#prompt').fill(prompt);
  await page.locator('#ask').click();
  await page.waitForFunction(
    n => document.querySelectorAll('.agent-outcome').length > n && document.querySelector('#stop').hidden,
    before,
    { timeout: 180000 }
  );
};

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
      GEMMA_PHONE_PORT: '49700'
    }
  });
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);

  const gpu = await app.evaluate(({ app }) => app.getGPUFeatureStatus());
  assert.doesNotMatch(gpu.gpu_compositing + ' ' + gpu.webgl, /^enabled|\benabled/, 'the GPU is off: ' + JSON.stringify(gpu));

  // 1. Success case: open -> resize to 640x360 -> add shape -> export PNG -> verify host + independent decode.
  await ask(page, prompts.export);
  const exportedPath = join(project, EXPORTED);
  assert.ok((await readdir(project)).includes(EXPORTED), 'the exported PNG is in the chat folder');
  const exportObservation = observed.export.find(r => r.saved === EXPORTED);
  assert.ok(exportObservation && exportObservation.verified === true, 'host readback confirms photo_export: ' + JSON.stringify(observed.export));
  assert.equal(await outcome(page), 'verified');

  const decoded = decodePng(await readFile(exportedPath));
  assert.equal(decoded.width, TARGET_W, 'decoded PNG width matches resized canvas');
  assert.equal(decoded.height, TARGET_H, 'decoded PNG height matches resized canvas');
  assert.ok(decoded.nonZeroBytes > 0, 'decoded PNG contains non-zero pixel data');
  pass('the agent opens ' + INPUT_PNG + ', resizes to ' + TARGET_W + 'x' + TARGET_H + ', adds a rect, and exports ' + EXPORTED + '; host readback and independent PNG decode (' + decoded.width + 'x' + decoded.height + ', ' + decoded.fileBytes + ' bytes) confirm it');
  await page.screenshot({ path: join(out, variant + '-exported.png') });

  // 2. Failure case: fabricated export claim with no photo_export call.
  scenario = 'claim';
  await ask(page, prompts.claim);
  assert.equal((await readdir(project)).includes(MISSING), false, 'no file was written for fabricated export');
  const claimed = await outcome(page);
  assert.equal(claimed, 'blocked', 'a claimed export that never happened must be blocked');
  pass('a run that claims ' + MISSING + ' without calling photo_export ends ' + claimed + ', with no file written');
  await page.screenshot({ path: join(out, variant + '-claimed.png') });

  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({
    ok: true,
    variant,
    gpu,
    decoded,
    checks,
    calls,
    observed,
    claimed,
    errors
  }, null, 2));
  console.log(variant + ' Photoshoot agent checks passed (' + checks.length + ')');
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

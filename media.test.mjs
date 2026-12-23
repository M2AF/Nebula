// Unit tests for Phase 5: WAV handling, the ComfyUI client, the image tool, and transcription requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { decodeWav, encodeWav, level, splitClips, toMono } from './wav.mjs';
import { ComfyClient, fillWorkflow, normalizeImageRequest, validateWorkflow, zImageTurboWorkflow } from './comfy.mjs';
import { aspectFor, directImageRefusal, imageIntent, imageTool, validateBrief } from './image-tool.mjs';
import { activeModel, chatSettings, normalizeSettings, transcribe } from './ollama.mjs';

const tone = (seconds, rate = 16000, amplitude = 0.5) =>
  Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amplitude * Math.sin(2 * Math.PI * 440 * i / rate));

test('WAV encode/decode round-trips 16-bit mono audio', () => {
  const samples = tone(0.25);
  const bytes = encodeWav(samples);
  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'RIFF');
  assert.equal(bytes.length, 44 + samples.length * 2);
  const decoded = decodeWav(bytes);
  assert.equal(decoded.rate, 16000);
  assert.equal(decoded.samples.length, samples.length);
  assert.ok(Math.max(...decoded.samples.map((value, i) => Math.abs(value - samples[i]))) < 1e-3);
  assert.throws(() => decodeWav(new Uint8Array(60)), /Not a WAV/);
});

test('mixes channels to mono and resamples to 16 kHz', () => {
  const left = Float32Array.from({ length: 48000 }, () => 0.5);
  const right = Float32Array.from({ length: 48000 }, () => -0.1);
  const mono = toMono([left, right], 48000);
  assert.equal(mono.length, 16000);
  assert.ok(Math.abs(mono[100] - 0.2) < 1e-6);
  assert.equal(level(new Float32Array(10)), 0);
});

test('splits long recordings at quiet points into clips under the limit', () => {
  const rate = 16000;
  // 60 s of tone with a short silence at 23 s and 47 s.
  const samples = tone(60, rate);
  for (const at of [23, 47]) samples.fill(0, at * rate, at * rate + rate / 4);
  const clips = splitClips(samples, rate, 25);
  assert.equal(clips.reduce((sum, clip) => sum + clip.length, 0), samples.length);
  assert.ok(clips.every(clip => clip.length <= 25 * rate));
  assert.ok(Math.abs(clips[0].length / rate - 23.25) < 0.1, 'first cut lands in the silence, not mid-word');
  assert.equal(splitClips(tone(3, rate), rate, 25).length, 1);
});

test('Z-Image Turbo workflow matches the bundled template', () => {
  const workflow = zImageTurboWorkflow({ prompt: 'a red fox', width: 832, height: 1216, seed: 7, steps: 8 });
  const byClass = Object.fromEntries(Object.values(workflow).map(node => [node.class_type, node.inputs]));
  assert.deepEqual(Object.keys(byClass).sort(), ['CLIPLoader', 'CLIPTextEncode', 'ConditioningZeroOut', 'EmptySD3LatentImage', 'KSampler',
    'ModelSamplingAuraFlow', 'SaveImage', 'UNETLoader', 'VAEDecode', 'VAELoader']);
  assert.equal(byClass.CLIPLoader.type, 'lumina2');
  assert.equal(byClass.KSampler.sampler_name, 'res_multistep');
  assert.equal(byClass.KSampler.cfg, 1);
  assert.equal(byClass.ModelSamplingAuraFlow.shift, 3);
  assert.equal(byClass.CLIPTextEncode.text, 'a red fox');
  // Every link points at an existing node.
  for (const node of Object.values(workflow)) for (const value of Object.values(node.inputs)) {
    if (Array.isArray(value)) assert.ok(workflow[value[0]], 'link to node ' + value[0]);
  }
});

test('custom workflows: placeholders keep types and validation explains mistakes', () => {
  const template = { 1: { class_type: 'CLIPTextEncode', inputs: { text: 'style, {{prompt}}' } },
    2: { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}' } },
    3: { class_type: 'SaveImage', inputs: { images: ['2', 0] } } };
  const filled = fillWorkflow(validateWorkflow(template), { prompt: 'a cat', width: 640, height: 512 });
  assert.equal(filled[1].inputs.text, 'style, a cat');
  assert.equal(filled[2].inputs.width, 640);
  assert.deepEqual(filled[3].inputs.images, ['2', 0]);
  assert.throws(() => validateWorkflow({ nodes: [], links: [] }), /Export \(API\)/);
  assert.throws(() => validateWorkflow({ 1: { class_type: 'SaveImage', inputs: {} } }), /\{\{prompt\}\}/);
  assert.throws(() => validateWorkflow({ 1: { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } } }), /SaveImage/);
});

test('briefs are validated and sizes snapped', () => {
  assert.throws(() => validateBrief({ prompt: 'a cat' }), /too short/);
  assert.throws(() => validateBrief({ prompt: 'A photo of [subject] in a field at dawn' }), /placeholder/);
  assert.throws(() => validateBrief({ prompt: 'Make it look like https://example.com/a.png please' }), /links/);
  const brief = validateBrief({ prompt: 'A watercolor lighthouse on a cliff at dusk', aspect: 'portrait', seed: 5 });
  assert.deepEqual([brief.width, brief.height, brief.seed, brief.steps], [832, 1216, 5, 8]);
  assert.equal(normalizeImageRequest({ prompt: 'abc def', width: 5000, height: 10 }).width, 2048);
  assert.equal(normalizeImageRequest({ prompt: 'abc def', width: 5000, height: 10 }).height, 256);
});

test('image intent loads the prompting skill only for picture requests', () => {
  for (const text of ['make an image of a bird in realistic cinematic lighting by the ocean side', 'Paint a lighthouse at night under a sky full of stars.',
    'generate a wallpaper of a cyberpunk city in the rain', 'draw me a cute cartoon cat astronaut', 'can you create a poster for my band "Night Owls"',
    'design a logo concept for my coffee shop']) assert.equal(imageIntent(text), true, text);
  for (const text of ['what is in this photo?', 'fix the failing npm build', 'make an NFT trait layer for a hat that fits the base body',
    'write a python script that resizes images', 'Create a file named sum.js', 'explain how diffusion models generate images',
    'how do I make a logo look sharper?']) assert.equal(imageIntent(text), false, text);
});

test('Smart/Fast switch picks the chat model', () => {
  const smart = normalizeSettings({});
  assert.equal(activeModel(smart), 'gemma4:12b');
  const fast = normalizeSettings({ useFast: true });
  assert.equal(activeModel(fast), 'gemma4:e4b-it-q4_K_M');
  assert.equal(chatSettings(fast).model, 'gemma4:e4b-it-q4_K_M');
  assert.equal(fast.model, 'gemma4:12b', 'the Smart model setting is kept');
  assert.equal(normalizeSettings({ useFast: 'yes', fastModel: 'bad model!' }).useFast, false);
  assert.equal(normalizeSettings({ fastModel: 'bad model!' }).fastModel, 'gemma4:e4b-it-q4_K_M');
});

test('settings normalize media options', () => {
  const settings = normalizeSettings({ comfyUrl: 'javascript:alert(1)', voiceModel: 'bad model!', readAloud: 'yes', imageWorkflow: [] });
  assert.equal(settings.comfyUrl, 'http://127.0.0.1:8188');
  assert.equal(settings.voiceModel, '');
  assert.equal(settings.readAloud, false);
  assert.equal(settings.imageWorkflow, null);
  assert.equal(settings.freeGpuForImages, true);
});

/** Minimal fake ComfyUI: accepts a prompt, reports it finished on the second history poll, serves a PNG. */
function fixturePng() {
  const png = new PNG({ width: 16, height: 12 });
  png.data.fill(255);
  return PNG.sync.write(png);
}

async function fakeComfy({ fail = false } = {}) {
  const calls = [];
  let polls = 0;
  const png = fixturePng();
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    calls.push({ method: request.method, url: request.url, body: body ? JSON.parse(body) : null });
    const json = value => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(value)); };
    if (request.url === '/system_stats') return json({ system: { comfyui_version: '0.45.6' }, devices: [{ name: 'AMD Radeon RX 9070', vram_total: 16e9, vram_free: 15e9 }] });
    if (request.url === '/models/diffusion_models') return json(['z_image_turbo_bf16.safetensors']);
    if (request.url === '/prompt') return json({ prompt_id: 'p1', number: 0, node_errors: {} });
    if (request.url === '/history/p1') {
      polls++;
      if (polls < 2) return json({});
      if (fail) return json({ p1: { status: { status_str: 'error', completed: false, messages: [['execution_error', { node_type: 'KSampler', exception_message: 'HIP out of memory' }]] }, outputs: {} } });
      return json({ p1: { status: { status_str: 'success', completed: true }, outputs: { 9: { images: [{ filename: 'gemma_00001_.png', subfolder: '', type: 'output' }] } } } });
    }
    if (request.url.startsWith('/view?')) { response.setHeader('content-type', 'image/png'); return response.end(png); }
    if (['/free', '/interrupt', '/queue'].includes(request.url)) return json({});
    response.statusCode = 404;
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: 'http://127.0.0.1:' + server.address().port, calls, png, close: () => new Promise(resolve => server.close(resolve)) };
}

test('ComfyClient queues a workflow, waits for history, and downloads the image', async () => {
  const comfy = await fakeComfy();
  try {
    const client = new ComfyClient(comfy.url, { WebSocket: null });
    const status = await client.status();
    assert.equal(status.ok, true);
    assert.deepEqual(status.models, ['z_image_turbo_bf16.safetensors']);
    const result = await client.generate(zImageTurboWorkflow({ prompt: 'a red fox in snow', seed: 1 }));
    assert.deepEqual(result.image, comfy.png);
    assert.equal(result.filename, 'gemma_00001_.png');
    const queued = comfy.calls.find(call => call.url === '/prompt');
    assert.equal(queued.body.prompt[27].inputs.text, 'a red fox in snow');
    assert.match(comfy.calls.find(call => call.url.startsWith('/view?')).url, /filename=gemma_00001_\.png/);
  } finally { await comfy.close(); }
});

test('ComfyClient reports execution errors and unreachable servers clearly', async () => {
  const comfy = await fakeComfy({ fail: true });
  try {
    await assert.rejects(new ComfyClient(comfy.url, { WebSocket: null }).generate({}), /KSampler: HIP out of memory/);
  } finally { await comfy.close(); }
  const offline = await new ComfyClient('http://127.0.0.1:9').status();
  assert.equal(offline.ok, false);
  assert.match(offline.error, /not reachable.*Start ComfyUI/);
});

test('image tool frees the GPU, renders, frees ComfyUI, saves the PNG, and shows it to Gemma', async () => {
  const comfy = await fakeComfy();
  const folder = await mkdtemp(join(tmpdir(), 'gemma-image-test-'));
  try {
    const events = [];
    const tool = imageTool({
      settings: () => normalizeSettings({ comfyUrl: comfy.url }), folder,
      client: new ComfyClient(comfy.url, { WebSocket: null }),
      freeGpu: async () => { events.push('free-gpu'); return ['gemma4:12b']; },
      onGenerated: entry => events.push('generated:' + entry.name),
      preview: buffer => Buffer.concat([Buffer.from('preview:'), buffer])
    });
    assert.equal(tool.definition.function.name, 'image_generate');
    const output = await tool.run({ prompt: 'A red fox curled up in fresh snow, soft morning light', aspect: 'landscape', seed: 42 });
    assert.equal(events[0], 'free-gpu');
    assert.match(events[1], /^generated:.*-42\.png$/);
    assert.equal(output.data.width, 16);
    assert.equal(output.data.height, 12);
    assert.ok(output.data.gpu);
    assert.ok(output.image.toString('latin1').startsWith('preview:'));
    assert.deepEqual(await readFile(join(folder, output.data.saved)), comfy.png);
    const order = comfy.calls.map(call => call.url.split('?')[0]);
    assert.ok(order.indexOf('/free') > order.indexOf('/view'), 'ComfyUI releases VRAM after the image is downloaded');
  } finally {
    await comfy.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('image tool refuses to run when ComfyUI is down, without unloading Gemma', async () => {
  let freed = false;
  const tool = imageTool({ settings: () => normalizeSettings({ comfyUrl: 'http://127.0.0.1:9' }), folder: tmpdir(), freeGpu: async () => { freed = true; } });
  await assert.rejects(tool.run({ prompt: 'A lighthouse at dusk with crashing waves' }), /not reachable.*do not retry/);
  assert.equal(freed, false);
});

test('transcribe sends audio in the images field and maps "no speech" to empty', async () => {
  const requests = [];
  let reply = 'Hello there.';
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    if (request.url === '/api/ps') return response.end('{"models":[]}');   // Nebula's ownership check
    requests.push(JSON.parse(body));
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ message: { content: reply } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = 'http://127.0.0.1:' + server.address().port;
  try {
    const wav = encodeWav(tone(0.5));
    assert.equal(await transcribe({ wav, model: 'gemma4:e4b-it-q4_K_M', host }), 'Hello there.');
    assert.equal(requests[0].model, 'gemma4:e4b-it-q4_K_M');
    assert.equal(requests[0].think, false);
    assert.equal(Buffer.from(requests[0].messages[0].images[0], 'base64').subarray(0, 4).toString(), 'RIFF');
    reply = '[no speech]';
    assert.equal(await transcribe({ wav, model: 'gemma4:12b', host }), '');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Klein reference workflow chains every reference into both conditionings', async () => {
  const { kleinReferenceWorkflow } = await import('./comfy.mjs');
  const workflow = kleinReferenceWorkflow({ prompt: 'the character from image 1 on a rooftop', width: 832, height: 1216, seed: 5, images: ['gemma-harness/a.jpg', 'gemma-harness/b.jpg'] });
  const loads = Object.values(workflow).filter(node => node.class_type === 'LoadImage').map(node => node.inputs.image);
  assert.deepEqual(loads, ['gemma-harness/a.jpg', 'gemma-harness/b.jpg']);
  assert.equal(Object.values(workflow).filter(node => node.class_type === 'ReferenceLatent').length, 4);
  const guider = Object.values(workflow).find(node => node.class_type === 'CFGGuider').inputs;
  assert.equal(workflow[guider.positive[0]].class_type, 'ReferenceLatent');
  assert.equal(workflow[guider.negative[0]].class_type, 'ReferenceLatent');
  assert.equal(workflow[10].inputs.width, 832);
  assert.equal(workflow[11].inputs.steps, 4);
  assert.equal(workflow[2].inputs.type, 'flux2');
  for (const node of Object.values(workflow)) for (const value of Object.values(node.inputs)) {
    if (Array.isArray(value)) assert.ok(workflow[value[0]], 'link to node ' + value[0]);
  }
});

/** Fake ComfyUI with model listings and uploads, to check which workflow the tool picks. */
async function fakeComfyWithModels(installed) {
  const queued = [];
  const uploads = [];
  const png = fixturePng();
  const server = createServer(async (request, response) => {
    let body = Buffer.alloc(0);
    for await (const chunk of request) body = Buffer.concat([body, chunk]);
    const json = value => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(value)); };
    const folder = /^\/models\/(\w+)$/.exec(request.url)?.[1];
    if (request.url === '/system_stats') return json({ system: { comfyui_version: 'x' }, devices: [{}] });
    if (folder) return json(installed[folder] ?? []);
    if (request.url === '/upload/image') {
      const name = /filename="([^"]+)"/.exec(body.toString('latin1'))[1];
      uploads.push(name);
      return json({ name, subfolder: 'gemma-harness', type: 'input' });
    }
    if (request.url === '/prompt') { queued.push(JSON.parse(body.toString())); return json({ prompt_id: 'p' + queued.length }); }
    if (request.url.startsWith('/history/')) {
      const id = request.url.split('/').pop();
      return json({ [id]: { status: { status_str: 'success', completed: true }, outputs: { 9: { images: [{ filename: 'x.png', subfolder: '', type: 'output' }] } } } });
    }
    if (request.url.startsWith('/view?')) return response.end(png);
    return json({});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: 'http://127.0.0.1:' + server.address().port, queued, uploads, close: () => new Promise(resolve => server.close(resolve)) };
}

test('attached images go to FLUX.2 Klein when installed, otherwise the tool says they were not used', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-ref-test-'));
  const klein = { diffusion_models: ['z_image_turbo_bf16.safetensors', 'flux-2-klein-4b-fp8.safetensors'], text_encoders: ['qwen_3_4b.safetensors'], vae: ['ae.safetensors', 'flux2-vae.safetensors'] };
  const withKlein = await fakeComfyWithModels(klein);
  const without = await fakeComfyWithModels({ diffusion_models: ['z_image_turbo_bf16.safetensors'] });
  try {
    const make = comfy => imageTool({ settings: () => normalizeSettings({ comfyUrl: comfy.url, freeGpuForImages: false }), folder,
      client: new ComfyClient(comfy.url, { WebSocket: null }), references: () => [Buffer.from('ref-one'), Buffer.from('ref-two')] });
    const used = await make(withKlein).run({ prompt: 'The character from image 1 on a rainy rooftop at night' });
    assert.equal(withKlein.uploads.length, 2);
    assert.match(used.data.generator, /FLUX\.2 Klein with 2 reference images/);
    assert.match(used.data.references, /passed to the generator as image 1…2/);
    const queued = Object.values(withKlein.queued[0].prompt);
    assert.equal(queued.filter(node => node.class_type === 'LoadImage').length, 2);
    assert.equal(queued.find(node => node.class_type === 'Flux2Scheduler').inputs.steps, 4);
    const positive = queued.find(node => node.class_type === 'CLIPTextEncode').inputs.text;
    assert.match(positive, /^Keep the subjects of the reference images exactly as shown/);
    assert.equal(used.data.style, 'Art style kept from the reference.');

    const locked = await make(withKlein).run({ prompt: 'The character from image 1 on a rainy rooftop at night. Flat 2D sticker art style with bold outlines.', keep_style: true });
    const lockedText = Object.values(withKlein.queued[1].prompt).find(node => node.class_type === 'CLIPTextEncode').inputs.text;
    assert.match(lockedText, /^Match the art style of the reference images exactly/);
    assert.match(lockedText, /Same art style as the reference images\.$/);
    assert.doesNotMatch(lockedText, /sticker/);
    assert.match(locked.data.removed, /Flat 2D sticker/);

    const textOnly = await make(withKlein).run({ prompt: 'The character from image 1 on a rainy rooftop at night', use_references: false });
    assert.equal(textOnly.data.generator, 'Z-Image Turbo');
    assert.equal(withKlein.uploads.length, 4, 'use_references false uploads nothing');

    const fallback = await make(without).run({ prompt: 'The character from image 1 on a rainy rooftop at night' });
    assert.equal(fallback.data.generator, 'Z-Image Turbo');
    assert.match(fallback.data.references, /not installed/);
    assert.equal(without.uploads.length, 0);
  } finally {
    await withKlein.close();
    await without.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('reference mode strips unrequested style and looks wording and follows the user on art style', async () => {
  const { referenceBrief, styleIntent, referencePreamble } = await import('./image-tool.mjs');
  assert.equal(styleIntent('Put him on a rooftop. Keep his look, his outfit and his art style.'), 'lock');
  assert.equal(styleIntent('draw him in his own style at the beach'), 'lock');
  assert.equal(styleIntent('make him a watercolor painting on a beach'), 'new');
  assert.equal(styleIntent('put him on a beach at sunset'), 'keep');
  const brief = 'The character from image 1, a chibi figure with spiky blue hair, a golden halo, and a gold grill, is standing on a rooftop at night. ' +
    'He is wearing his white t-shirt with a blue collar, dark grey pants, and sneakers. He holds up a glowing phone. ' +
    'The art style is a flat, 2D, sticker-like aesthetic with clean lines. Medium shot, eye-level angle, neon reflections in the puddles.';
  const kept = referenceBrief(brief, 'put him on a rooftop at night', 'keep');
  assert.equal(kept.prompt, 'The character from image 1 is standing on a rooftop at night. He holds up a glowing phone. Medium shot, eye-level angle, neon reflections in the puddles.');
  assert.equal(kept.removed.length, 3);
  const restyled = referenceBrief('He stands on a beach. Soft watercolor illustration with loose washes of color.', 'make him a watercolor on a beach', 'new');
  assert.match(restyled.prompt, /watercolor illustration/, 'a requested style stays');
  const outfit = referenceBrief('He is wearing a black tuxedo and a top hat at a gala.', 'put him in a tuxedo and a top hat', 'keep');
  assert.match(outfit.prompt, /tuxedo and a top hat/, 'requested clothing stays');
  assert.match(referencePreamble(1, 'lock'), /^Match the art style of image 1 exactly/);
  assert.match(referencePreamble(1, 'new'), /new art style described below/);
  assert.doesNotMatch(referencePreamble(1, 'new'), /same art style/);
});

test('splitClips cannot hang on a broken sample rate (found by Gemini via Agent Office)', () => {
  const samples = new Float32Array(1000).fill(0.1);
  assert.deepEqual(splitClips(samples, 0, 25).map(clip => clip.length), [1000], 'rate 0 gives one clip');
  assert.deepEqual(splitClips(samples, 10, 200).map(clip => clip.length), [1000], 'a clip limit above the length gives one clip');
  const clips = splitClips(new Float32Array(1000).fill(0.1), 10, 30);
  assert.equal(clips.reduce((sum, clip) => sum + clip.length, 0), 1000, 'a tiny rate still splits and keeps every sample');
  assert.ok(clips.length > 1);
});

test('direct image mode refuses only requests about minors, and allows adult role-play themes', () => {
  for (const ok of ['an adult anime goth woman in a dark bedroom, explicit', 'a 25 year old woman on a beach at sunset', 'a babydoll dress on a mannequin', 'kidney beans in a bowl, studio light',
    'adult woman in a schoolgirl outfit', 'a 25-year-old in a schoolgirl costume', '18+ teen model, studio photo', 'a woman in her 20s dressed as a schoolgirl'])
    assert.equal(directImageRefusal(ok), '', ok);
  for (const blocked of ['a 16 year old', 'a 15yo character', 'loli style', 'little girl at the park', 'an underage character', 'a child', 'adult woman and a toddler'])
    assert.match(directImageRefusal(blocked), /does not make images of minors/, blocked);
  for (const unclear of ['a teen girl in a bedroom', 'schoolgirl uniform, explicit'])
    assert.match(directImageRefusal(unclear), /Say the person is an adult/, unclear);
});

test('direct image mode takes the shape from the words', () => {
  assert.equal(aspectFor('a portrait of a woman'), 'portrait');
  assert.equal(aspectFor('a wide shot of a city'), 'wide');
  assert.equal(aspectFor('landscape view of hills'), 'landscape');
  assert.equal(aspectFor('a tall phone wallpaper'), 'tall');
  assert.equal(aspectFor('a cat'), 'square');
});

test('ComfyClient waits for interrupted queue to clear before freeing GPU memory', async () => {
  const calls = [];
  let queuePolls = 0;
  const server = createServer((req, res) => {
    calls.push(req.method + ' ' + req.url);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/queue' && req.method === 'GET') {
      queuePolls++;
      res.end(JSON.stringify({ queue_running: queuePolls < 3 ? [['job']] : [], queue_pending: [] }));
      return;
    }
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = new ComfyClient('http://127.0.0.1:' + server.address().port);
    const busy = await client.queueIdle();
    assert.equal(busy.reachable, true);
    assert.equal(busy.idle, false);
    assert.equal(busy.running, 1);
    await client.free({ waitForIdle: true, pollMs: 10, timeout: 1000 });
    assert.equal(calls.at(-1), 'POST /free');
    assert.ok(queuePolls >= 3, 'waited for queue to drain before POST /free');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('cancelling a shared ComfyUI job removes only Nebula’s queued prompt', async () => {
  for (const owned of [false, true]) {
    const abort = new AbortController();
    const calls = [];
    const client = new ComfyClient('http://127.0.0.1:8188', {
      WebSocket: null,
      canInterrupt: async () => owned,
      fetch: async (url, { body, signal }) => {
        const path = new URL(url).pathname;
        signal.throwIfAborted();
        calls.push([path, JSON.parse(body)]);
        return Response.json(path === '/prompt' ? { prompt_id: 'nebula-job' } : {});
      }
    });
    await assert.rejects(client.generate({}, { signal: abort.signal,
      onProgress: ({ stage }) => { if (stage === 'queued') abort.abort(); } }), { name: 'AbortError' });
    assert.deepEqual(calls, [['/prompt', calls[0][1]], ['/queue', { delete: ['nebula-job'] }],
      ...(owned ? [['/interrupt', { prompt_id: 'nebula-job' }]] : [])]);
  }
});

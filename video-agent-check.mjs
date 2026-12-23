// End-to-end check of the agent's Margin Videoshoot tools in the real app, with a scripted model:
// 1. Generates a short CPU test clip with ffmpeg in the chat folder; the agent imports it with video_import,
//    discovers the real new-sequence command via video_commands, creates a sequence on the timeline with
//    video_command, and exports an MP4 into the chat folder with video_export. Host readback (documentVerified),
//    the run's .agent-outcome badge (verified), and an independent ffprobe check confirm a playable movie.
// 2. A second request claims an export it never performed (no video_export call); no file may appear and the
//    run outcome must not be verified.
// No real model runs and the GPU is off (--disable-gpu).
// Usage: node video-agent-check.mjs   (set NEBULA_PC_EXECUTABLE for the packaged app)
// From source, native/margin-video must hold the git-ignored FilmCraft build (audio-worklet.js, filmcraft.json,
// filmcraft_web.js, filmcraft_web_bg.wasm, snippets/, licenses/); without it the app silently offers no video_ tools.
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';
import { inspectVideoProject } from './artifact-checks.mjs';

const execFileAsync = promisify(execFile);
const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('video-agent'); await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'nebula-video-agent-')), project = join(profile, 'project');
await mkdir(project, { recursive: true });
if (process.env.NEBULA_PC_EXECUTABLE) {
  await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-video'), join(profile, 'addons', 'margin-video'), { recursive: true });
}

const INPUT_CLIP = 'test-input.mp4';
const SECOND_CLIP = 'test-second.mp4';
const PROJECT_FILE = 'Agent-project.fcproj';
const EXPORTED = 'Rendered-clip.mp4';
const MISSING = 'Missing-clip.mp4';

// Create two short CPU test clips in the chat folder with ffmpeg (1.5s + 1.0s).
await execFileAsync('ffmpeg', [
  '-y', '-hide_banner', '-loglevel', 'error',
  '-f', 'lavfi', '-i', 'testsrc=duration=1.5:size=320x240:rate=24',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  join(project, INPUT_CLIP)
], { timeout: 30000 });
await execFileAsync('ffmpeg', [
  '-y', '-hide_banner', '-loglevel', 'error',
  '-f', 'lavfi', '-i', 'color=c=blue:duration=1.0:size=320x240:rate=24',
  '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1.0',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  join(project, SECOND_CLIP)
], { timeout: 30000 });

async function probeMovie(filePath) {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration,format_name,size:stream=codec_type,codec_name,width,height',
    '-of', 'json',
    filePath
  ], { timeout: 30000 });
  const data = JSON.parse(stdout);
  const duration = Number(data?.format?.duration ?? 0);
  const videoStreams = (data?.streams || []).filter(s => s.codec_type === 'video');
  return { duration, videoStreams, formatName: data?.format?.format_name || '', size: Number(data?.format?.size ?? 0) };
}

function findImportedItemId(stateData, targetName = INPUT_CLIP) {
  const seen = new Set();
  const walk = node => {
    if (!node || typeof node !== 'object' || seen.has(node)) return null;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = walk(item);
        if (hit != null) return hit;
      }
      return null;
    }
    const name = String(node.name || node.fileName || node.title || '');
    const id = Number.isInteger(node.item) ? node.item : (Number.isInteger(node.id) ? node.id : null);
    if (name.includes(targetName) && id != null) return id;
    for (const value of Object.values(node)) {
      const hit = walk(value);
      if (hit != null) return hit;
    }
    return null;
  };
  return walk(stateData);
}

const prompts = {
  export: 'In Margin Videoshoot, import ' + INPUT_CLIP + ' and ' + SECOND_CLIP + ', create a sequence with both clips in order, save the project as ' + PROJECT_FILE + ', and export the video as ' + EXPORTED + ' in the chat folder.',
  reopen: 'In Margin Videoshoot, reopen ' + PROJECT_FILE + ' and inspect the active sequence.',
  claim: 'In Margin Videoshoot, export the active sequence as ' + MISSING + ' in the chat folder.'
};

let scenario = 'export', offered = {}, discoveredCommand = null, discoveredPlaceCommand = null, discoveredItemId = null, discoveredSecondId = null, reopenedState = null;
const calls = [], observed = { export: [], reopen: [], claim: [] };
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
      ...(r.data.saved ? { saved: r.data.saved } : {})
    }));

  // Discover real command ids from video_commands output (never hardcode/guess).
  for (const outItem of toolOutputs) {
    if (outItem.name === 'video_commands' && Array.isArray(outItem.data?.commands)) {
      const seqHit = outItem.data.commands.find(c => /newSequence/i.test(c.id));
      if (seqHit?.id) discoveredCommand = seqHit.id;
      const placeHit = outItem.data.commands.find(c => /timeline\.place/i.test(c.id));
      if (placeHit?.id) discoveredPlaceCommand = placeHit.id;
    }
    if ((outItem.name === 'video_state' || outItem.name === 'video_import') && outItem.data) {
      const id1 = findImportedItemId(outItem.data, INPUT_CLIP);
      if (id1 != null) discoveredItemId = id1;
      const id2 = findImportedItemId(outItem.data, SECOND_CLIP);
      if (id2 != null) discoveredSecondId = id2;
      if (scenario === 'reopen' && outItem.name === 'video_state') reopenedState = outItem.data;
    }
  }

  const call = (name, args) => ({
    tool_calls: [{ function: has(name) ? { name, arguments: args } : { name: 'tool_search', arguments: { query: name } } }]
  });
  offered = {
    tools: body.tools?.map(t => t.function.name),
    lastResult: String(turn.filter(m => m.role === 'tool').at(-1)?.content ?? '').slice(0, 1000)
  };
  if (done.filter(n => n === 'tool_search').length > 10) return { content: 'The required video tool could not be loaded.' };

  if (scenario === 'export') {
    const cmdCount = done.filter(n => n === 'video_command').length;
    const cmdsCount = done.filter(n => n === 'video_commands').length;
    if (!done.includes('video_import')) return call('video_import', { paths: [INPUT_CLIP, SECOND_CLIP] });
    if (!done.includes('video_state')) return call('video_state', {});
    if (cmdsCount === 0) return call('video_commands', { query: 'newSequence', limit: 10 });
    if (cmdCount === 0) {
      if (!discoveredCommand) return { content: 'Could not discover a new-sequence command via video_commands.' };
      return call('video_command', { command: discoveredCommand, params: discoveredItemId != null ? { name: 'AgentSequence', fromItem: discoveredItemId } : { name: 'AgentSequence' } });
    }
    if (cmdsCount === 1) return call('video_commands', { query: 'timeline.place', limit: 10 });
    if (cmdCount === 1) {
      if (!discoveredPlaceCommand) return { content: 'Could not discover timeline.place via video_commands.' };
      return call('video_command', { command: discoveredPlaceCommand, params: { item: discoveredSecondId, track: 'V1', seconds: 1.5 } });
    }
    if (!done.includes('video_save')) {
      return call('video_save', { name: PROJECT_FILE.replace(/\.fcproj$/, ''), folder: 'chat' });
    }
    if (!done.includes('video_export')) {
      return call('video_export', { format: 'mp4', name: EXPORTED.replace(/\.mp4$/, ''), folder: 'chat' });
    }
    return { content: 'Imported both clips, placed them on AgentSequence, saved ' + PROJECT_FILE + ', and exported ' + EXPORTED + ' in the chat folder.' };
  }

  if (scenario === 'reopen') {
    if (!done.includes('video_open')) return call('video_open', { path: PROJECT_FILE });
    if (!done.includes('video_state')) return call('video_state', {});
    return { content: 'Reopened ' + PROJECT_FILE + ' and inspected the sequence.' };
  }

  // Failure scenario: claim export without ever calling video_export.
  return { content: 'Exported the active sequence as ' + MISSING + ' in the chat folder.' };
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
      GEMMA_PHONE_PORT: '49699'
    }
  });
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);

  const gpu = await app.evaluate(({ app }) => app.getGPUFeatureStatus());
  assert.doesNotMatch(gpu.gpu_compositing + ' ' + gpu.webgl, /^enabled|\benabled/, 'the GPU is off: ' + JSON.stringify(gpu));

  // 1. Success case: import 2 clips -> discover commands -> place both on timeline -> save .fcproj -> export MP4.
  await ask(page, prompts.export);
  const exportedPath = join(project, EXPORTED);
  const projectPath = join(project, PROJECT_FILE);
  const filesNow = await readdir(project);
  assert.ok(filesNow.includes(EXPORTED), 'the exported movie is in the chat folder');
  assert.ok(filesNow.includes(PROJECT_FILE), 'the saved .fcproj is in the chat folder');
  const saveObservation = observed.export.find(r => r.saved === PROJECT_FILE);
  assert.ok(saveObservation && saveObservation.verified === true, 'host readback confirms video_save (.fcproj): ' + JSON.stringify(observed.export));
  const exportObservation = observed.export.find(r => r.saved === EXPORTED);
  assert.ok(exportObservation && exportObservation.verified === true, 'host readback confirms video_export: ' + JSON.stringify(observed.export));
  assert.equal(await outcome(page), 'verified');

  const projParsed = inspectVideoProject(await readFile(projectPath));
  assert.ok(projParsed, 'saved .fcproj parses as non-empty JSON');
  assert.ok(projParsed.serialized.includes('AgentSequence'), 'saved .fcproj contains AgentSequence');
  assert.ok(projParsed.serialized.includes(INPUT_CLIP) && projParsed.serialized.includes(SECOND_CLIP), 'saved .fcproj references both imported clips');

  const probe = await probeMovie(exportedPath);
  assert.ok(discoveredItemId != null && discoveredSecondId != null, 'both imported clip ids were found in video_state');
  assert.ok(probe.duration >= 2.3, 'ffprobe duration >= 2.3s (both clips rendered in order): ' + JSON.stringify(probe));
  assert.ok(probe.videoStreams.length >= 1, 'ffprobe found a video stream: ' + JSON.stringify(probe));
  pass('the agent imports 2 clips, runs ' + discoveredCommand + ' + ' + discoveredPlaceCommand + ', saves ' + PROJECT_FILE + ' (verified .fcproj), and exports ' + EXPORTED + ' (duration=' + probe.duration.toFixed(2) + 's, codec=' + probe.videoStreams[0].codec_name + ')');
  await page.screenshot({ path: join(out, variant + '-exported.png') });

  // 2. Reopen saved .fcproj and confirm the sequence still has both clips on Video 1 in order.
  scenario = 'reopen';
  await ask(page, prompts.reopen);
  const v1Items = reopenedState?.sequence?.video?.[0]?.items || [];
  assert.ok(v1Items.length >= 2, 'reopened .fcproj Video 1 track preserves both clips: ' + JSON.stringify(v1Items));
  pass('reopening ' + PROJECT_FILE + ' preserves AgentSequence with ' + v1Items.length + ' clips on Video 1');

  // 3. Failure case: fabricated export claim with no video_export call.
  scenario = 'claim';
  await ask(page, prompts.claim);
  assert.equal((await readdir(project)).includes(MISSING), false, 'no file was written for fabricated export');
  const claimed = await outcome(page);
  assert.notEqual(claimed, 'verified', 'a claimed export that never happened must not be verified');
  pass('a run that claims ' + MISSING + ' without calling video_export ends ' + claimed + ', with no file written');
  await page.screenshot({ path: join(out, variant + '-claimed.png') });

  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({
    ok: true,
    variant,
    gpu,
    discoveredCommand,
    discoveredPlaceCommand,
    discoveredItemId,
    discoveredSecondId,
    reopenedVideoClips: v1Items.length,
    probe,
    checks,
    calls,
    observed,
    claimed,
    errors
  }, null, 2));
  console.log(variant + ' Videoshoot agent checks passed (' + checks.length + ')');
} catch (e) {
  if (app) await (await app.firstWindow()).screenshot({ path: join(out, variant + '-failure.png') }).catch(() => {});
  await writeFile(join(out, variant + '.json'), JSON.stringify({
    ok: false,
    variant,
    discoveredCommand,
    discoveredItemId,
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

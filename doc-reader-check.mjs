// End-to-end check of Read Aloud / Story Reader in Margin MD and Margin Word on an isolated profile.
// Source by default; set NEBULA_PC_EXECUTABLE to a packaged Nebula.exe for packaged builds.
// When Kokoro-82M is installed on this PC, its runtime is copied read-only into the isolated profile.
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { cp, mkdtemp, mkdir, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('doc-reader');
await mkdir(out, { recursive: true });

const profile = await mkdtemp(join(tmpdir(), 'nebula-doc-reader-'));
const workspace = join(profile, 'workspace');
await mkdir(workspace, { recursive: true });

const storyText = [
  '# Chapter One',
  '',
  'The silver lantern flickered softly as **Mira** stepped onto the quiet pier.',
  '',
  '"Are you sure the tide is right?" asked [Rowan](https://example.com/rowan) from the shadows.',
  '',
  'The harbor bells echoed across the misty water, counting midnight one slow chime at a time. Every boat rocked gently against its wooden mooring as the moon rose behind the lighthouse.',
  '',
  'Along the stone seawall, salt spray drifted like silver dust across the cobblestones. Mira checked the brass compass tucked inside her coat pocket and listened to the steady rhythm of the waves.',
  '',
  'Far beyond the breakwater, the northern stars reflected off the dark glass of the bay, promising calm winds until dawn.',
  '',
  'By morning, their journey across the northern sea would finally begin.'
].join('\n');
await writeFile(join(workspace, 'story.md'), storyText);

const server = createServer(async (req, res) => {
  for await (const _ of req) {}
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(
    req.url === '/api/version' ? { version: '0.40.21' }
      : req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b' }] }
      : req.url === '/api/ps' ? { models: [] }
      : { done: true }
  ));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;

const userKokoro = join(process.env.APPDATA || '', 'Gemma Harness', 'runtime', 'kokoro-tts');
const hasRealKokoro = Boolean(await stat(join(userKokoro, 'models')).catch(() => null));
if (hasRealKokoro) {
  await cp(userKokoro, join(profile, 'runtime', 'kokoro-tts'), { recursive: true });
}
if (process.env.NEBULA_PC_EXECUTABLE) {
  for (const addon of ['margin-markdown', 'margin-word']) {
    const src = join(process.env.APPDATA || '', 'Gemma Harness', 'addons', addon);
    if (await stat(src).catch(() => null)) {
      await cp(src, join(profile, 'addons', addon), { recursive: true });
    }
  }
}

const state = migrateWorkspace();
state.settings = normalizeSettings({
  pcAssistantEnabled: false,
  setupDone: true,
  ollamaAutoStart: false,
  ollamaUrl: host,
  comfyUrl: host,
  swarmWorkers: 0,
  ttsEngine: hasRealKokoro ? 'kokoro' : 'system',
  ttsVoice: 'af_heart',
  ttsSpeed: 1
});
state.chats[0].folder = workspace;
state.chats[0].messages = [{ role: 'assistant', content: 'Open [story.md](story.md) to read.', at: Date.now() }];
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const launchEnv = {
  ...process.env,
  GEMMA_HARNESS_USER_DATA: profile,
  GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'generated'),
  OLLAMA_HOST: host
};
const launch = () => electron.launch({
  ...(process.env.NEBULA_PC_EXECUTABLE
    ? { executablePath: process.env.NEBULA_PC_EXECUTABLE, args: [] }
    : { args: [resolve('desktop.mjs')] }),
  env: launchEnv
});

const errors = [];
let app;
try {
  app = await launch();
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.workspace && document.getElementById('chat-list')?.children.length > 0, null, { timeout: 30000 });
  await page.setViewportSize({ width: 1440, height: 900 });

  // ── 1. Margin MD Story Reader ──
  await page.locator('#messages').getByRole('link', { name: 'story.md', exact: true }).click();
  const mdFrame = page.frameLocator('#margin-frame');
  await mdFrame.locator('#editor').waitFor({ timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('#margin-status')?.textContent.includes('story.md'), null, { timeout: 10000 });

  const mdBar = page.locator('.doc-reader[data-reader="margin"]');
  await mdBar.waitFor({ state: 'visible' });
  if (hasRealKokoro) {
    assert.equal(await mdBar.locator('.doc-reader-voice option').count(), 28, 'All 28 Kokoro voices listed in Margin MD bar');
    await mdBar.locator('.doc-reader-voice').selectOption('af_nicole');
  }
  await mdBar.locator('.doc-reader-speed').selectOption('1.1');
  await page.waitForTimeout(150);

  // Verify settings synced to Margin Word bar and Settings dialog
  assert.equal(await page.locator('.doc-reader[data-reader="word"] .doc-reader-speed').inputValue(), '1.1', 'Speed synced to Margin Word reader bar');
  if (hasRealKokoro) {
    assert.equal(await page.locator('.doc-reader[data-reader="word"] .doc-reader-voice').inputValue(), 'af_nicole', 'Voice synced to Margin Word reader bar');
  }

  // Start reading full Markdown story
  const waitForPlaying = async readerKind => {
    const result = await page.waitForFunction(kind => {
      const btn = document.querySelector(`.doc-reader[data-reader="${kind}"] .doc-reader-play`);
      const st = document.querySelector(`.doc-reader[data-reader="${kind}"] .doc-reader-status`);
      if (st?.classList.contains('is-error')) return { error: st.textContent };
      if (btn?.classList.contains('is-playing')) return { playing: st?.textContent || '' };
      return null;
    }, readerKind, { timeout: 60000 });
    const val = await result.jsonValue();
    if (val.error) throw new Error(`${readerKind} Read Aloud error: ${val.error}`);
    return val.playing;
  };
  await mdBar.locator('.doc-reader-play').click();
  const mdPlayingText = await waitForPlaying('margin');
  assert.match(mdPlayingText, /\d+\s*\/\s*\d+/, 'Shows chunk progress while playing');
  assert.ok(!mdPlayingText.includes('**') && !mdPlayingText.includes('https://'), 'Markdown syntax cleaned before speaking');
  await page.screenshot({ path: join(out, variant + '-margin-md.png') });

  // Pause & Resume
  await mdBar.locator('.doc-reader-play').click();
  await page.waitForFunction(() => document.querySelector('.doc-reader[data-reader="margin"] .doc-reader-play')?.classList.contains('is-paused'), null, { timeout: 5000 });
  assert.match(await mdBar.locator('.doc-reader-status').textContent(), /^Paused/);
  await mdBar.locator('.doc-reader-play').click();
  await page.waitForFunction(() => document.querySelector('.doc-reader[data-reader="margin"] .doc-reader-play')?.classList.contains('is-playing'), null, { timeout: 5000 });

  // Minimize keeps story playing in the background!
  await mdFrame.locator('#margin-minimize').click();
  await page.locator('.work').waitFor({ state: 'hidden' });
  const stillPlayingMinimized = await page.evaluate(() =>
    document.querySelector('.doc-reader[data-reader="margin"]')?.classList.contains('is-active')
  );
  assert.equal(stillPlayingMinimized, true, 'Minimizing Margin MD keeps story playing in background');

  // Reopen Margin MD and stop
  await page.locator('#toggle-apps').click();
  await page.locator('#toggle-margin').click();
  await mdBar.locator('.doc-reader-stop').click();
  await page.waitForFunction(() => !document.querySelector('.doc-reader[data-reader="margin"]')?.classList.contains('is-active'), null, { timeout: 5000 });

  // Selection-only reading in Margin MD
  await mdFrame.locator('#editor').evaluate(el => {
    const target = 'By morning, their journey across the northern sea would finally begin.';
    const idx = el.value.indexOf(target);
    el.focus();
    el.setSelectionRange(idx, idx + target.length);
  });
  await mdBar.locator('.doc-reader-play').click();
  await page.waitForFunction(
    () => (document.querySelector('.doc-reader[data-reader="margin"] .doc-reader-status')?.textContent || '').includes('Selection'),
    null,
    { timeout: 60000 }
  );
  await mdBar.locator('.doc-reader-stop').click();

  // ── 2. Margin Word Story Reader ──
  await page.locator('#toggle-apps').click();
  await page.locator('#toggle-word').click();
  const wordFrame = page.frameLocator('#word-frame');
  await wordFrame.locator('.mw-header').waitFor({ timeout: 30000 });
  await page.waitForFunction(() => {
    const f = document.getElementById('word-frame');
    return f && f.src.startsWith('nebula-word://');
  }, null, { timeout: 30000 });
  await wordFrame.locator('body').evaluate(() => new Promise((resolve, reject) => {
    const deadline = Date.now() + 90000;
    const poll = () => {
      if (!document.getElementById('save')?.disabled && typeof window.wordcraft === 'object') return resolve();
      if (Date.now() > deadline) return reject(Error('Margin Word timed out'));
      setTimeout(poll, 250);
    };
    poll();
  }));

  // Create a story document inside Margin Word via WordCraft
  await wordFrame.locator('body').evaluate(async () => {
    await wordcraft.execute('file.new', {});
    await wordcraft.execute('ui.backstage', { value: false }).catch(() => {});
    await wordcraft.execute('text.insert', {
      text: 'Once upon a time in the northern mountains, a small clockwork owl learned how to sing. Travelers from every valley climbed the snow-covered trail just to listen.'
    });
  });

  const wordBar = page.locator('.doc-reader[data-reader="word"]');
  await wordBar.waitFor({ state: 'visible' });
  await wordBar.locator('.doc-reader-play').click();
  const wordPlayingText = await waitForPlaying('word');
  assert.match(wordPlayingText, /\d+\s*\/\s*\d+/, 'Shows chunk progress while playing Margin Word');
  await page.screenshot({ path: join(out, variant + '-margin-word.png') });

  // Close Margin Word stops playback cleanly
  await wordFrame.locator('#mw-close').click();
  await page.locator('.work').waitFor({ state: 'hidden' });
  const activeAfterClose = await page.evaluate(() =>
    document.querySelector('.doc-reader[data-reader="word"]')?.classList.contains('is-active')
  );
  assert.equal(activeAfterClose, false, 'Closing Margin Word stops Read Aloud playback');

  assert.deepEqual(errors, [], 'Zero page errors');
  console.log(`${variant} Document Read Aloud check passed (realKokoro=${hasRealKokoro})`);
} finally {
  if (app) {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app.close().catch(() => {});
  }
  await new Promise(r => server.close(r));
}

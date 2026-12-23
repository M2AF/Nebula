// Live end-to-end check for Phase 5: voice input through a fake microphone, read-aloud, a reference
// image attachment, and image generation through the local ComfyUI (which must be running).
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { _electron } from 'playwright';
import { deflateSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';

const temp = await mkdtemp(join(tmpdir(), 'gemma-media-check-'));
const profile = join(temp, 'profile');
const speech = join(temp, 'speech.wav');
const reference = join(temp, 'reference.png');
const shots = process.env.GEMMA_MEDIA_SCREENSHOTS;
const voiceModel = process.env.GEMMA_VOICE_MODEL || 'gemma4:e4b-it-q4_K_M';

// A spoken sentence from the Windows speech synthesizer, padded with silence, as the fake microphone.
const script = [
  'Add-Type -AssemblyName System.Speech',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  "$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)",
  "$s.SetOutputToWaveFile('" + speech.replace(/'/g, "''") + "', $f)",
  "$s.Speak('Paint a lighthouse at night under a sky full of stars.')",
  '$s.Dispose()'
].join('; ');
execFileSync('powershell.exe', ['-NoProfile', '-Command', script]);
// A small reference image: a red disc on a deep blue background.
await writeFile(reference, png(96, 96, (x, y) => Math.hypot(x - 48, y - 40) < 18 ? [220, 30, 30] : [10, 20, 90]));
let instance;

async function launch() {
  instance = await _electron.launch({
    args: ['.', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + speech],
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile }
  });
  const page = await instance.firstWindow();
  await page.getByText('gemma4:12b', { exact: true }).waitFor();
  return page;
}

try {
  let page = await launch();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  // Settings: voice model and ComfyUI status.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Images & voice', exact: true }).click();
  await page.locator('#comfy-status', { hasText: /Connected: ComfyUI|will start in the background/ }).waitFor({ timeout: 15000 });
  console.log('ComfyUI:', await page.locator('#comfy-status').innerText());
  await page.getByLabel('Voice model').fill(voiceModel);
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.locator('#media-status', { hasText: 'Applied' }).waitFor();
  if (shots) await page.screenshot({ path: join(shots, 'phase5-settings.png') });
  await page.getByRole('button', { name: 'Close settings' }).click();

  // Voice: record from the fake microphone, transcribe with Gemma, text lands in the composer.
  await page.getByRole('button', { name: 'Record voice message' }).click();
  await page.locator('#voice[data-state=recording]').waitFor();
  await page.waitForTimeout(4500);
  assert.ok(await page.evaluate(() => Number(getComputedStyle(document.getElementById('voice')).getPropertyValue('--voice-level')) >= 0));
  await page.getByRole('button', { name: 'Stop recording and transcribe' }).click();
  await page.locator('#voice-status', { hasText: /Transcribed/ }).waitFor({ timeout: 240000 });
  const heard = await page.getByLabel('Message Gemma').inputValue();
  console.log('Heard:', heard, '|', await page.locator('#voice-status').innerText());
  assert.match(heard, /lighthouse/i);
  assert.match(heard, /star/i);

  // Reference image + spoken request → Gemma writes a brief → ComfyUI renders → image card.
  await page.locator('#attach-input').setInputFiles(reference);
  await page.locator('.attachment img').waitFor();
  await page.getByLabel('Message Gemma').fill(heard + ' Use the attached image for its colors: a red light and a deep blue sky. Generate one image.');
  if (shots) await page.screenshot({ path: join(shots, 'phase5-composer.png') });
  await page.getByRole('button', { name: 'Send' }).click();
  await page.locator('.attachment-note', { hasText: '1 image attached' }).waitFor();
  const statuses = new Set();
  const finalImage = page.locator('.message.assistant:not(.live) .generated-image img').first();
  const deadline = Date.now() + 900000;
  while (!(await finalImage.count()) && Date.now() < deadline) {
    const status = await page.locator('.message.live .live-status').innerText().catch(() => '');
    if (status) statuses.add(status.replace(/step \d+ of/, 'step N of'));
    await page.waitForTimeout(1000);
  }
  console.log('Statuses seen:', [...statuses].join(' | '));
  await page.waitForFunction(() => {
    const image = document.querySelector('.message.assistant:not(.live) .generated-image img');
    return image?.complete && image.naturalWidth > 0;
  }, null, { timeout: 30000 });
  const answer = await page.locator('.message.assistant:not(.live) .message-copy').last().innerText();
  const prompt = await page.locator('.generated-image .image-prompt').first().textContent();
  console.log('Answer:', answer.slice(0, 400));
  console.log('Brief:', prompt);
  assert.match(prompt, /lighthouse/i);
  assert.ok([...statuses].some(text => /Freeing GPU memory|Generating image/.test(text)), 'Image progress should be shown.');
  if (shots) await page.screenshot({ path: join(shots, 'phase5-image.png') });

  // Read aloud: the button starts speech with a system voice.
  const speak = page.locator('.message.assistant:not(.live) .speak-button').last();
  await speak.click();
  await page.waitForFunction(() => speechSynthesis.speaking || speechSynthesis.pending, null, { timeout: 5000 });
  assert.equal(await speak.getAttribute('aria-pressed'), 'true');
  await speak.click();
  assert.equal(await speak.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(errors, []);

  // Generated images survive a restart.
  await instance.close();
  page = await launch();
  await page.waitForFunction(() => {
    const image = document.querySelector('.message.assistant .generated-image img');
    return image?.complete && image.naturalWidth > 0;
  }, null, { timeout: 30000 });
  await page.locator('.attachment-note', { hasText: '1 image attached' }).waitFor();
  console.log('Voice input, read-aloud, reference attachment, ComfyUI generation, and persistence passed.');
} finally {
  await instance?.close().catch(() => {});
  const resolved = await realpath(temp);
  if (dirname(resolved) === await realpath(tmpdir()) && basename(resolved).startsWith('gemma-media-check-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

/** Encode an RGB image as PNG. */
function png(width, height, pixel) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = bytes => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

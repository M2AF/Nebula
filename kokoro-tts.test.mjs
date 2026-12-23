import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  DEFAULT_KOKORO_VOICE, KOKORO_VOICES, isValidKokoroVoice,
  normalizeKokoroVoice, normalizeTtsEngine, normalizeTtsQuality, normalizeTtsSpeed, splitSpeechChunks
} from './tts-catalog.mjs';
import { KokoroRuntime } from './kokoro-runtime.mjs';
import { normalizeSettings } from './ollama.mjs';

test('tts-catalog exposes 28 Kokoro voices and validates settings', () => {
  assert.equal(KOKORO_VOICES.length, 28);
  assert.equal(isValidKokoroVoice(DEFAULT_KOKORO_VOICE), true);
  assert.equal(isValidKokoroVoice('not_a_voice'), false);
  assert.equal(normalizeKokoroVoice('bf_emma'), 'bf_emma');
  assert.equal(normalizeKokoroVoice('bogus'), DEFAULT_KOKORO_VOICE);
  assert.equal(normalizeTtsEngine('kokoro'), 'kokoro');
  assert.equal(normalizeTtsEngine('other'), 'system');
  assert.equal(normalizeTtsQuality('q8'), 'q8');
  assert.equal(normalizeTtsQuality('fp16'), 'fp32');
  assert.equal(normalizeTtsSpeed(1.25), 1.25);
  assert.equal(normalizeTtsSpeed(5), 1.8);
  assert.equal(normalizeTtsSpeed(0.1), 0.6);
  assert.equal(normalizeTtsSpeed('bad'), 1);

  const settings = normalizeSettings({ ttsEngine: 'kokoro', ttsVoice: 'am_fenrir', ttsSpeed: 1.15, ttsQuality: 'q8', ttsSystemVoice: 'Microsoft Zira' });
  assert.equal(settings.ttsEngine, 'kokoro');
  assert.equal(settings.ttsVoice, 'am_fenrir');
  assert.equal(settings.ttsSpeed, 1.15);
  assert.equal(settings.ttsQuality, 'q8');
  assert.equal(settings.ttsSystemVoice, 'Microsoft Zira');
});

test('splitSpeechChunks keeps decimals intact, shortens first chunk, and splits long sentences cleanly', () => {
  assert.deepEqual(splitSpeechChunks('   '), []);
  const chunks = splitSpeechChunks('Pi is about 3.14 today, which is handy for geometry. Visit https://example.com/docs for details! Here is a third sentence that is long enough to start a second playback chunk cleanly.', { firstMax: 80, max: 200 });
  assert.ok(chunks.length >= 2);
  assert.ok(chunks[0].includes('3.14'));
  assert.ok(!chunks.join(' ').includes('https://example.com'));
  assert.ok(chunks.join(' ').includes('link'));

  const longSentence = Array.from({ length: 40 }, (_, i) => `word${i}`).join(', ') + '.';
  const split = splitSpeechChunks(longSentence, { firstMax: 120, max: 140 });
  assert.ok(split.length >= 3);
  for (const part of split) assert.ok(part.length <= 145, 'Chunk too long: ' + part.length);
});

test('KokoroRuntime reports uninstalled state, runs worker protocol, and cleans up on uninstall', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-tts-test-'));
  const fakeWorker = join(dir, 'fake-worker.mjs');
  await writeFile(fakeWorker, `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  const req = JSON.parse(line);
  if (req.op === 'shutdown') { process.stdout.write(JSON.stringify({ id: req.id, ok: true }) + '\\n'); process.exit(0); }
  if (req.op === 'prepare') {
    process.stdout.write(JSON.stringify({ event: 'progress', status: 'progress', progress: 50, file: 'onnx/model.onnx' }) + '\\n');
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, dtype: req.dtype, voices: ['af_heart'] }) + '\\n');
    return;
  }
  if (req.op === 'synthesize') {
    const wav = Buffer.from('RIFF0000WAVEfmt ', 'ascii').toString('base64');
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, wavBase64: wav, sampleRate: 24000, durationSeconds: 0.5 }) + '\\n');
  }
});
process.stdout.write(JSON.stringify({ event: 'ready' }) + '\\n');
`, 'utf8');

  const runtimeDir = join(dir, 'kokoro-tts');
  const events = [];
  const runtime = new KokoroRuntime({
    folder: runtimeDir,
    nodeExec: process.execPath,
    nodeEnv: {},
    workerSource: fakeWorker,
    onProgress: info => events.push(info),
    run: async () => {
      // Simulate npm install creating kokoro-js entry + model file
      const { mkdir } = await import('node:fs/promises');
      await mkdir(join(runtimeDir, 'node_modules', 'kokoro-js', 'dist'), { recursive: true });
      await writeFile(join(runtimeDir, 'node_modules', 'kokoro-js', 'dist', 'kokoro.js'), 'export {};', 'utf8');
      await mkdir(join(runtimeDir, 'models', 'onnx-community', 'Kokoro-82M-v1.0-ONNX', 'onnx'), { recursive: true });
      await writeFile(join(runtimeDir, 'models', 'onnx-community', 'Kokoro-82M-v1.0-ONNX', 'onnx', 'model.onnx'), 'fake-onnx', 'utf8');
      return 'ok';
    }
  });

  try {
    const before = await runtime.status('fp32');
    assert.equal(before.installed, false);
    await assert.rejects(runtime.synthesize({ text: 'Hello' }), /not installed/i);

    const installed = await runtime.install({ dtype: 'fp32' });
    assert.equal(installed.installed, true);
    assert.equal(installed.modelReady, true);
    assert.ok(events.some(e => e.stage === 'done'));

    const audio = await runtime.synthesize({ text: 'Hello Nebula!', voice: 'af_heart', speed: 1.1, dtype: 'fp32' });
    assert.equal(audio.sampleRate, 24000);
    assert.equal(audio.voice, 'af_heart');
    assert.ok(Buffer.from(audio.wavBase64, 'base64').toString('ascii').startsWith('RIFF'));

    const afterUninstall = await runtime.uninstall();
    assert.equal(afterUninstall.installed, false);
  } finally {
    await runtime.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

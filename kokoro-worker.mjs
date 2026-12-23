// Persistent CPU-only Kokoro-82M neural TTS worker (runs in runtime/kokoro-tts under ELECTRON_RUN_AS_NODE=1).
// Speaks newline-delimited JSON on stdin/stdout so Nebula can stream sentence-by-sentence WAV audio.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const runtimeDir = process.env.NEBULA_TTS_DIR || process.cwd();
const cacheDir = join(runtimeDir, 'models');
const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';

let tts = null;
let loadedDtype = '';
let loading = null;
let transformersEnv = null;
let KokoroTTS = null;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function encodeWav16(samples, sampleRate) {
  const count = samples.length;
  const dataBytes = count * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < count; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}

async function ensureLibs() {
  if (KokoroTTS) return;
  const tfUrl = pathToFileURL(join(runtimeDir, 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs')).href;
  const kokoroUrl = pathToFileURL(join(runtimeDir, 'node_modules', 'kokoro-js', 'dist', 'kokoro.js')).href;
  const tf = await import(tfUrl);
  transformersEnv = tf.env;
  transformersEnv.cacheDir = cacheDir;
  transformersEnv.allowLocalModels = true;
  transformersEnv.allowRemoteModels = true;
  const mod = await import(kokoroUrl);
  KokoroTTS = mod.KokoroTTS;
}

async function ensureLoaded(dtype = 'fp32') {
  const wanted = dtype === 'q8' ? 'q8' : 'fp32';
  if (tts && loadedDtype === wanted) return tts;
  if (loading) return loading;
  loading = (async () => {
    await ensureLibs();
    let lastEmit = 0;
    tts = await KokoroTTS.from_pretrained(MODEL_ID, {
      dtype: wanted,
      device: 'cpu',
      progress_callback: info => {
        if (!info || typeof info !== 'object') return;
        const now = Date.now();
        if (info.status === 'progress' && now - lastEmit < 150) return;
        lastEmit = now;
        send({
          event: 'progress',
          status: info.status || 'progress',
          file: info.file || '',
          loaded: Number(info.loaded) || 0,
          total: Number(info.total) || 0,
          progress: Number.isFinite(info.progress) ? Math.round(info.progress) : null
        });
      }
    });
    loadedDtype = wanted;
    return tts;
  })().finally(() => { loading = null; });
  return loading;
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let chain = Promise.resolve();

rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try { req = JSON.parse(trimmed); } catch { return; }
  const id = req.id;

  if (req.op === 'shutdown') {
    send({ id, ok: true });
    process.exit(0);
  }

  chain = chain.then(async () => {
    try {
      if (req.op === 'ping') {
        send({ id, ok: true, loaded: Boolean(tts), dtype: loadedDtype });
        return;
      }
      if (req.op === 'prepare') {
        const engine = await ensureLoaded(req.dtype);
        send({ id, ok: true, dtype: loadedDtype, voices: Object.keys(engine.voices || {}) });
        return;
      }
      if (req.op === 'synthesize') {
        const text = String(req.text || '').trim();
        if (!text) throw new Error('Empty speech text.');
        const engine = await ensureLoaded(req.dtype);
        const voice = typeof req.voice === 'string' && engine.voices?.[req.voice] ? req.voice : 'af_heart';
        const speed = Number.isFinite(req.speed) ? Math.max(0.6, Math.min(1.8, req.speed)) : 1.0;
        const audio = await engine.generate(text, { voice, speed });
        const wav = encodeWav16(audio.audio, audio.sampling_rate || 24000);
        send({
          id,
          ok: true,
          wavBase64: wav.toString('base64'),
          sampleRate: audio.sampling_rate || 24000,
          durationSeconds: Number((audio.audio.length / (audio.sampling_rate || 24000)).toFixed(3))
        });
        return;
      }
      throw new Error('Unknown TTS operation.');
    } catch (error) {
      send({ id, ok: false, error: String(error?.message || error) });
    }
  });
});

rl.on('close', () => process.exit(0));
send({ event: 'ready' });

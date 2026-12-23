// Microphone recording & Read Aloud (Kokoro-82M neural streaming + Windows system voice fallback).
// Loaded as a module before desktop-ui.mjs and exposed on window.gemmaVoice.
import { encodeWav, level, speechRate, toMono } from './wav.mjs';
import { splitSpeechChunks } from './tts-catalog.mjs';

const maxSeconds = 300;

/** Records the microphone; stop() resolves to { wav: Uint8Array, seconds, level }. */
class VoiceRecorder {
  constructor({ onLevel, onLimit } = {}) {
    this.onLevel = onLevel;
    this.onLimit = onLimit;
    this.started = 0;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream);
    this.recorder.addEventListener('dataavailable', event => { if (event.data.size) this.chunks.push(event.data); });
    this.recorder.start(250);
    this.started = performance.now();
    // Live input level for the button's meter.
    this.context = new AudioContext();
    const analyser = this.context.createAnalyser();
    analyser.fftSize = 1024;
    this.context.createMediaStreamSource(this.stream).connect(analyser);
    const buffer = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (!this.recorder || this.recorder.state !== 'recording') return;
      analyser.getFloatTimeDomainData(buffer);
      const seconds = (performance.now() - this.started) / 1000;
      this.onLevel?.(Math.min(1, level(buffer) * 6), seconds);
      if (seconds >= maxSeconds) { this.onLimit?.(); return; }
      this.frame = requestAnimationFrame(tick);
    };
    tick();
  }

  get recording() { return this.recorder?.state === 'recording'; }

  async stop() {
    if (!this.recorder) throw new Error('Not recording.');
    const done = new Promise(resolve => this.recorder.addEventListener('stop', resolve, { once: true }));
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    await done;
    cancelAnimationFrame(this.frame);
    this.release();
    const blob = new Blob(this.chunks, { type: this.recorder.mimeType });
    this.recorder = null;
    const decoder = new AudioContext();
    try {
      const audio = await decoder.decodeAudioData(await blob.arrayBuffer());
      const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
      const samples = toMono(channels, audio.sampleRate, speechRate);
      return { wav: encodeWav(samples, speechRate), seconds: samples.length / speechRate, level: level(samples) };
    } finally {
      void decoder.close();
    }
  }

  cancel() {
    cancelAnimationFrame(this.frame);
    try { if (this.recorder?.state !== 'inactive') this.recorder?.stop(); } catch {}
    this.recorder = null;
    this.release();
  }

  release() {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    void this.context?.close();
    this.context = null;
  }
}

/** Turn rendered reply HTML into text worth speaking: no code blocks, tables read as rows. */
function speakableText(element) {
  const copy = element.cloneNode(true);
  for (const block of copy.querySelectorAll('pre')) block.replaceWith(document.createTextNode(' (code block) '));
  for (const cell of copy.querySelectorAll('td, th')) cell.append(document.createTextNode(', '));
  for (const row of copy.querySelectorAll('li, p, tr, h1, h2, h3, h4, blockquote')) row.append(document.createTextNode('. '));
  return copy.textContent.replace(/\s+/g, ' ').replace(/(\.\s*){2,}/g, '. ').replace(/\s+([.,])/g, '$1').trim();
}

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** Read text aloud with the Windows system voices. Returns a stop function. */
function speak(text, { voiceName = '', speed = 1, onEnd } = {}) {
  speechSynthesis.cancel();
  const parts = splitSpeechChunks(text, { firstMax: 240, max: 280 });
  if (!parts.length) { onEnd?.(); return () => {}; }
  const voices = speechSynthesis.getVoices();
  const chosen = (voiceName && voices.find(v => v.name === voiceName))
    || voices.find(v => v.default && /^en/i.test(v.lang))
    || voices.find(v => /^en/i.test(v.lang))
    || voices[0];
  let stopped = false;
  parts.forEach((part, index) => {
    const utterance = new SpeechSynthesisUtterance(part);
    if (chosen) utterance.voice = chosen;
    utterance.rate = Math.max(0.6, Math.min(1.8, Number(speed) || 1));
    if (index === parts.length - 1) {
      utterance.addEventListener('end', () => { if (!stopped) onEnd?.(); });
      utterance.addEventListener('error', () => { if (!stopped) onEnd?.(); });
    }
    speechSynthesis.speak(utterance);
  });
  return () => {
    if (stopped) return;
    stopped = true;
    speechSynthesis.cancel();
    onEnd?.();
  };
}

/**
 * Stream neural TTS sentence-by-sentence using Web Audio (100% CSP-safe, zero gaps between sentences).
 * Prefetches sentence N+1 while sentence N plays; falls back to Windows system voices if Kokoro isn't ready.
 */
function speakNeural(text, { synthesize, voice = 'af_heart', speed = 1, dtype = 'fp32', fallbackVoice = '', allowFallback = true, onPlaying, onEnd, onError } = {}) {
  speechSynthesis.cancel();
  const chunks = splitSpeechChunks(text, { firstMax: 140, max: 300 });
  if (!chunks.length) { onEnd?.(); return () => {}; }

  let stopped = false;
  let fallbackStop = null;
  let activeSource = null;
  const ctx = new AudioContext();

  const finish = () => {
    if (stopped) return;
    stopped = true;
    try { activeSource?.stop(); } catch {}
    activeSource = null;
    void ctx.close().catch(() => {});
    onEnd?.();
  };

  const fetchChunk = index => {
    if (index >= chunks.length) return null;
    return synthesize({ text: chunks[index], voice, speed, dtype });
  };

  (async () => {
    let nextPromise = fetchChunk(0);
    for (let i = 0; i < chunks.length; i++) {
      if (stopped) return;
      let res;
      try {
        res = await nextPromise;
      } catch (error) {
        if (stopped) return;
        onError?.(error);
        // If Kokoro isn't installed or failed on the first chunk, speak via system voice only when fallback is enabled.
        if (i === 0 && allowFallback) {
          void ctx.close().catch(() => {});
          fallbackStop = speak(text, { voiceName: fallbackVoice, speed, onEnd: () => { if (!stopped) { stopped = true; onEnd?.(); } } });
          return;
        }
        finish();
        return;
      }
      if (stopped) return;
      // Prefetch the next sentence right away while the current sentence plays!
      nextPromise = fetchChunk(i + 1);
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      const buffer = await ctx.decodeAudioData(base64ToArrayBuffer(res.wavBase64));
      if (stopped) return;
      if (i === 0) onPlaying?.();
      await new Promise(resolve => {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        activeSource = source;
        source.onended = () => { if (activeSource === source) activeSource = null; resolve(); };
        source.start();
      });
    }
    finish();
  })().catch(error => {
    if (!stopped) { onError?.(error); finish(); }
  });

  return () => {
    if (fallbackStop) { const stop = fallbackStop; fallbackStop = null; stop(); return; }
    finish();
  };
}

/**
 * Interactive multi-chunk speech player for long documents (stories in Margin MD & Margin Word).
 * Supports instant Pause/Resume (AudioContext.suspend/resume), Previous/Next passage, live voice/speed changes,
 * next-chunk prefetching, and both Kokoro-82M neural audio and Windows system voices.
 */
export function createSpeechPlayer({
  text,
  engine = 'kokoro',
  synthesize,
  voice = 'af_heart',
  systemVoice = '',
  speed = 1,
  dtype = 'fp32',
  allowFallback = false,
  onState
} = {}) {
  const chunks = splitSpeechChunks(text, { firstMax: 160, max: 320 });
  const opts = {
    engine: engine === 'kokoro' ? 'kokoro' : 'system',
    voice: voice || 'af_heart',
    systemVoice: systemVoice || '',
    speed: Math.max(0.6, Math.min(1.8, Number(speed) || 1)),
    dtype: dtype === 'q8' ? 'q8' : 'fp32'
  };

  let status = 'idle';
  let currentIndex = 0;
  let generation = 0;
  let ctx = null;
  let activeSource = null;
  let resumeWaiter = null;
  let lastError = '';
  const cache = new Map();

  const emit = (extra = {}) => {
    const snapshot = {
      status,
      index: currentIndex,
      total: chunks.length,
      chunkText: chunks[currentIndex] || '',
      error: lastError,
      ...extra
    };
    onState?.(snapshot);
    return snapshot;
  };

  const resolveResume = () => {
    if (resumeWaiter) {
      const fn = resumeWaiter;
      resumeWaiter = null;
      fn();
    }
  };

  const waitWhilePaused = gen => {
    if (status !== 'paused' || gen !== generation) return Promise.resolve();
    return new Promise(resolve => { resumeWaiter = resolve; });
  };

  const cacheKey = index => `${index}|${opts.voice}|${opts.speed}|${opts.dtype}`;

  const fetchChunk = index => {
    if (index < 0 || index >= chunks.length) return null;
    const key = cacheKey(index);
    if (cache.has(key)) return cache.get(key);
    const promise = synthesize({ text: chunks[index], voice: opts.voice, speed: opts.speed, dtype: opts.dtype });
    cache.set(key, promise);
    if (cache.size > 4) {
      const oldest = cache.keys().next().value;
      if (oldest !== key) cache.delete(oldest);
    }
    promise.catch(() => { if (cache.get(key) === promise) cache.delete(key); });
    return promise;
  };

  const stopAudioOnly = () => {
    try { activeSource?.stop(); } catch {}
    activeSource = null;
    try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch {}
  };

  const pickSystemVoice = () => {
    if (typeof speechSynthesis === 'undefined') return null;
    const voices = speechSynthesis.getVoices();
    return (opts.systemVoice && voices.find(v => v.name === opts.systemVoice))
      || voices.find(v => v.default && /^en/i.test(v.lang))
      || voices.find(v => /^en/i.test(v.lang))
      || voices[0]
      || null;
  };

  const runSystemLoop = async (startIndex, gen) => {
    if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
      status = 'error';
      lastError = 'System speech synthesis is unavailable.';
      emit();
      return;
    }
    for (let i = startIndex; i < chunks.length; i++) {
      if (gen !== generation) return;
      currentIndex = i;
      await waitWhilePaused(gen);
      if (gen !== generation) return;
      status = 'playing';
      lastError = '';
      emit();
      await new Promise(resolve => {
        const utterance = new SpeechSynthesisUtterance(chunks[i]);
        const chosen = pickSystemVoice();
        if (chosen) utterance.voice = chosen;
        utterance.rate = opts.speed;
        utterance.addEventListener('end', resolve, { once: true });
        utterance.addEventListener('error', resolve, { once: true });
        speechSynthesis.speak(utterance);
      });
    }
    if (gen !== generation) return;
    status = 'stopped';
    currentIndex = 0;
    emit();
  };

  const runKokoroLoop = async (startIndex, gen) => {
    for (let i = startIndex; i < chunks.length; i++) {
      if (gen !== generation) return;
      currentIndex = i;
      lastError = '';
      if (status !== 'paused') {
        status = 'loading';
        emit();
      }
      let res;
      try {
        res = await fetchChunk(i);
      } catch (error) {
        if (gen !== generation) return;
        if (i === startIndex && allowFallback) {
          void runSystemLoop(i, gen);
          return;
        }
        status = 'error';
        lastError = String(error?.message || error || 'Speech synthesis failed.');
        emit();
        return;
      }
      if (gen !== generation) return;
      if (i + 1 < chunks.length) void fetchChunk(i + 1);
      if (!ctx || ctx.state === 'closed') ctx = new AudioContext();
      let buffer;
      try {
        buffer = await ctx.decodeAudioData(base64ToArrayBuffer(res.wavBase64));
      } catch (error) {
        if (gen !== generation) return;
        status = 'error';
        lastError = String(error?.message || error || 'Could not decode synthesized audio.');
        emit();
        return;
      }
      if (gen !== generation) return;
      await waitWhilePaused(gen);
      if (gen !== generation) return;
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      if (gen !== generation) return;
      status = 'playing';
      emit();
      await new Promise(resolve => {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        activeSource = source;
        source.onended = () => { if (activeSource === source) activeSource = null; resolve(); };
        source.start();
      });
    }
    if (gen !== generation) return;
    status = 'stopped';
    currentIndex = 0;
    emit();
  };

  const playAt = index => {
    if (!chunks.length) {
      status = 'stopped';
      emit();
      return;
    }
    const clamped = Math.max(0, Math.min(chunks.length - 1, Math.floor(index) || 0));
    generation++;
    const gen = generation;
    resolveResume();
    stopAudioOnly();
    currentIndex = clamped;
    lastError = '';
    if (opts.engine === 'kokoro' && typeof synthesize === 'function') {
      void runKokoroLoop(clamped, gen);
    } else {
      void runSystemLoop(clamped, gen);
    }
  };

  const pause = () => {
    if (status !== 'playing' && status !== 'loading') return;
    status = 'paused';
    if (opts.engine === 'kokoro') {
      if (ctx?.state === 'running') void ctx.suspend().catch(() => {});
    } else if (typeof speechSynthesis !== 'undefined') {
      try { speechSynthesis.pause(); } catch {}
    }
    emit();
  };

  const resume = () => {
    if (status !== 'paused') return;
    status = 'playing';
    resolveResume();
    if (opts.engine === 'kokoro') {
      if (ctx?.state === 'suspended') void ctx.resume().catch(() => {});
    } else if (typeof speechSynthesis !== 'undefined') {
      try { speechSynthesis.resume(); } catch {}
    }
    emit();
  };

  const stop = () => {
    generation++;
    resolveResume();
    stopAudioOnly();
    cache.clear();
    if (ctx) {
      const old = ctx;
      ctx = null;
      void old.close().catch(() => {});
    }
    status = 'stopped';
    currentIndex = 0;
    lastError = '';
    emit();
  };

  const updateOptions = (patch = {}) => {
    let changed = false;
    if (patch.engine && (patch.engine === 'kokoro' || patch.engine === 'system') && patch.engine !== opts.engine) {
      opts.engine = patch.engine;
      changed = true;
    }
    if (typeof patch.voice === 'string' && patch.voice && patch.voice !== opts.voice) {
      opts.voice = patch.voice;
      changed = true;
    }
    if (typeof patch.systemVoice === 'string' && patch.systemVoice !== opts.systemVoice) {
      opts.systemVoice = patch.systemVoice;
      changed = true;
    }
    if (patch.speed !== undefined) {
      const nextSpeed = Math.max(0.6, Math.min(1.8, Number(patch.speed) || 1));
      if (nextSpeed !== opts.speed) { opts.speed = nextSpeed; changed = true; }
    }
    if (patch.dtype && (patch.dtype === 'fp32' || patch.dtype === 'q8') && patch.dtype !== opts.dtype) {
      opts.dtype = patch.dtype;
      changed = true;
    }
    if (!changed) return;
    cache.clear();
    if (status === 'playing' || status === 'loading') {
      playAt(currentIndex);
    }
  };

  return {
    play: () => (status === 'paused' ? resume() : playAt(currentIndex)),
    pause,
    resume,
    togglePause: () => (status === 'paused' ? resume() : (status === 'playing' || status === 'loading') ? pause() : playAt(currentIndex)),
    prev: () => playAt(Math.max(0, currentIndex - 1)),
    next: () => (currentIndex + 1 < chunks.length ? playAt(currentIndex + 1) : stop()),
    jumpTo: playAt,
    updateOptions,
    stop,
    getState: () => ({ status, index: currentIndex, total: chunks.length, chunkText: chunks[currentIndex] || '', error: lastError })
  };
}

function listSystemVoices() {
  try {
    return speechSynthesis.getVoices().map(v => ({ name: v.name, lang: v.lang, default: v.default }));
  } catch {
    return [];
  }
}

if (typeof window !== 'undefined') {
  window.gemmaVoice = {
    VoiceRecorder,
    speak,
    speakNeural,
    createSpeechPlayer,
    speakableText,
    listSystemVoices,
    supported: Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder)
  };
}

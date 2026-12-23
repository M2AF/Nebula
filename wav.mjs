// 16-bit PCM WAV helpers shared by the renderer (encoding microphone audio) and the main process
// (splitting long recordings into clips Gemma can hear). No Node or DOM APIs, so both sides can import it.

export const speechRate = 16000;

/** Mix any number of Float32 channels down to mono and resample linearly to `rate`. */
export function toMono(channels, fromRate, rate = speechRate) {
  if (!channels.length || !channels[0].length) return new Float32Array(0);
  const length = channels[0].length;
  const mono = new Float32Array(length);
  for (const channel of channels) for (let i = 0; i < length; i++) mono[i] += channel[i] / channels.length;
  if (fromRate === rate) return mono;
  const out = new Float32Array(Math.max(1, Math.round(length * rate / fromRate)));
  const step = fromRate / rate;
  for (let i = 0; i < out.length; i++) {
    const position = i * step;
    const left = Math.min(length - 1, Math.floor(position));
    const right = Math.min(length - 1, left + 1);
    out[i] = mono[left] + (mono[right] - mono[left]) * (position - left);
  }
  return out;
}

/** Encode mono Float32 samples (-1..1) as a 16-bit PCM WAV file. */
export function encodeWav(samples, rate = speechRate) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset, value) => { for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return bytes;
}

/** Read a mono 16-bit PCM WAV produced by encodeWav. Throws on anything else. */
export function decodeWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file.');
  let offset = 12;
  let format;
  while (offset + 8 <= bytes.length) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') format = { code: view.getUint16(offset + 8, true), channels: view.getUint16(offset + 10, true),
      rate: view.getUint32(offset + 12, true), bits: view.getUint16(offset + 22, true) };
    if (id === 'data') {
      if (!format || format.code !== 1 || format.channels !== 1 || format.bits !== 16) throw new Error('Expected mono 16-bit PCM audio.');
      const count = Math.floor(Math.min(size, bytes.length - offset - 8) / 2);
      const samples = new Float32Array(count);
      for (let i = 0; i < count; i++) samples[i] = view.getInt16(offset + 8 + i * 2, true) / 0x8000;
      return { samples, rate: format.rate };
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error('WAV file has no audio data.');
}

/**
 * Split samples into clips of at most `seconds`, cutting at the quietest point in the last
 * `search` seconds of each clip so words are not chopped in half.
 */
export function splitClips(samples, rate, seconds, search = 2) {
  const limit = Math.floor(seconds * rate);
  // A broken header (rate 0) or a tiny rate would otherwise loop forever: no clip length, or a zero search step.
  if (!(limit > 0) || samples.length <= limit) return [samples];
  const window = Math.max(1, Math.floor(rate * 0.05));
  const clips = [];
  let start = 0;
  while (samples.length - start > limit) {
    let cut = start + limit;
    let quietest = Infinity;
    for (let end = start + limit; end >= start + limit - search * rate && end - window > start; end -= window) {
      let energy = 0;
      for (let i = end - window; i < end; i++) energy += samples[i] * samples[i];
      if (energy < quietest) { quietest = energy; cut = end; }
    }
    clips.push(samples.subarray(start, cut));
    start = cut;
  }
  clips.push(samples.subarray(start));
  return clips;
}

/** Root-mean-square level, used to reject silent recordings before sending them to the model. */
export function level(samples) {
  let sum = 0;
  for (const value of samples) sum += value * value;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

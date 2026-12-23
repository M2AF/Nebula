// Decides whether a TV can play a Stremio stream as-is, finds the PC address the TV can reach,
// and pre-downloads the parts of the file a TV reads before it starts playing.
import {networkInterfaces} from 'node:os';

const MiB = 1024 * 1024;

// HEVC Main 10 with E-AC3 5.1 in Matroska was verified on a Samsung UN55RU7100 over DLNA (2026-12-16).
// H.264 (8-bit) and AAC/AC-3/MP3 are the standard DLNA video combinations. Anything else goes to
// Stremio's own converter instead, as before.
const videoCodecs = new Set(['h264', 'hevc']);
const audioCodecs = new Set(['aac', 'ac3', 'eac3', 'mp3']);
const containerMime = [['matroska', 'video/x-mkv'], ['mp4', 'video/mp4'], ['mov', 'video/mp4']];

/** {direct:true, mime} when the TV can play the file as-is, otherwise {direct:false, reason}. */
export function directPlayCheck(media) {
  if (!media) return {direct: false, reason: 'its formats could not be read'};
  const names = String(media.container ?? '').split(',');
  const mime = containerMime.find(([name]) => names.includes(name))?.[1];
  if (!mime) return {direct: false, reason: `the ${media.container || 'unknown'} file type`};
  const {video, audio} = media;
  if (!video || !videoCodecs.has(video.codec)) return {direct: false, reason: `${video?.codec || 'missing'} video`};
  if (video.codec === 'hevc' && !/^Main(?: 10)?$/.test(video.profile ?? '')) return {direct: false, reason: `HEVC ${video.profile || 'unknown'} video`};
  if (video.codec === 'h264' && (/High 10|4:2:2|4:4:4/.test(video.profile ?? '') || (video.pixFmt && video.pixFmt !== 'yuv420p'))) return {direct: false, reason: `H.264 ${video.profile || video.pixFmt} video`};
  if (!audio || !audioCodecs.has(audio.codec)) return {direct: false, reason: `${audio?.codec || 'missing'} audio`};
  return {direct: true, mime};
}

const ipv4ToInt = value => {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value ?? '');
  const parts = match?.slice(1).map(Number);
  if (!parts || parts.some(part => part > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
};

/** This PC's IPv4 address on the TV's subnet (never the VPN or Tailscale address), or null. */
export function lanAddressFor(host, interfaces = networkInterfaces()) {
  const target = ipv4ToInt(host);
  if (target === null) return null;
  for (const list of Object.values(interfaces ?? {})) {
    for (const item of list ?? []) {
      if ((item.family !== 'IPv4' && item.family !== 4) || item.internal) continue;
      const address = ipv4ToInt(item.address), mask = ipv4ToInt(item.netmask);
      if (address === null || !mask || mask === 0xffffffff) continue;
      if (((address & mask) >>> 0) === ((target & mask) >>> 0)) return item.address;
    }
  }
  return null;
}

async function readRange(url, start, end, {fetcher, signal, onBytes}) {
  const response = await fetcher(url, {headers: {range: `bytes=${start}-${end}`}, redirect: 'error', signal});
  if (response.status !== 206 && !(response.status === 200 && start === 0)) throw Error(`Stremio returned HTTP ${response.status} for part of the file.`);
  const want = end - start + 1;
  const reader = response.body?.getReader();
  // Cancel the read on abort even when the response body itself ignores the signal.
  const stop = () => reader?.cancel(signal.reason).catch(() => {});
  signal?.addEventListener('abort', stop, {once: true});
  let got = 0;
  try {
    while (reader && got < want) {
      const {done, value} = await reader.read();
      if (done) break;
      got += value.length;
      onBytes(value.length);
    }
  } finally {
    signal?.removeEventListener('abort', stop);
    await reader?.cancel().catch(() => {});
  }
  if (signal?.aborted) throw signal.reason;
  if (got < want) throw Error('Stremio stopped sending the file before it was ready.');
  return response;
}

/**
 * Downloads the start and end of a Stremio stream so a TV that reads both before playing
 * (as Samsung's DLNA player does with Matroska files) gets them without waiting on the torrent.
 */
export async function prebuffer(url, {fetcher = fetch, signal, headBytes = 40 * MiB, tailBytes = 16 * MiB, timeoutMs = 240000, onProgress = () => {}} = {}) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    let size = null;
    const probe = await fetcher(url, {headers: {range: 'bytes=0-0'}, redirect: 'error', signal: combined});
    size = Number(/\/(\d+)$/.exec(probe.headers.get('content-range') ?? '')?.[1]) || null;
    await probe.body?.cancel().catch(() => {});
    if (probe.status !== 206 || !size) throw Error('Stremio did not report the file size.');
    const ranges = size > headBytes + tailBytes ? [[0, headBytes - 1], [size - tailBytes, size - 1]] : [[0, size - 1]];
    const total = ranges.reduce((sum, [start, end]) => sum + end - start + 1, 0);
    let done = 0;
    for (const [start, end] of ranges) {
      await readRange(url, start, end, {fetcher, signal: combined, onBytes: bytes => { done += bytes; onProgress(Math.min(1, done / total)); }});
    }
    return {size, bytes: done};
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (deadline.aborted) throw Error('The torrent was too slow to get ready in time. Try a stream with more seeders.');
    throw error;
  }
}

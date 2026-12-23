import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {existsSync} from 'node:fs';

const run = promisify(execFile);

function ffprobePath() {
  const bundled = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,'Programs','Stremio','ffprobe.exe');
  return process.env.STREMIO_TV_FFPROBE || (bundled && existsSync(bundled) ? bundled : 'ffprobe');
}

// The installed Stremio DLNA player, and Samsung's own player, initially select the first audio stream.
export function audioEvidence(audio) {
  const language = audio[0]?.tags?.language?.trim();
  if (/^en(?:g|[-_][a-z]{2})?$/i.test(language ?? '')) return 'track-tag';
  if (audio.length === 1 && (!language || /^und$/i.test(language))) return 'single-track-listing';
  return null;
}

/** ffprobe summary of the formats a TV needs: container, first real video stream and first audio stream. */
export function mediaSummary(parsed) {
  const streams = parsed?.streams ?? [];
  const audio = streams.filter(stream => stream.codec_type === 'audio');
  const video = streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  return {
    audio,
    media: {
      container: String(parsed?.format?.format_name ?? ''),
      video: video && {codec: video.codec_name, profile: video.profile, pixFmt: video.pix_fmt, width: video.width, height: video.height},
      audio: audio[0] && {codec: audio[0].codec_name, channels: audio[0].channels, language: audio[0].tags?.language}
    }
  };
}

/** Probe returning {evidence, media}: English-audio evidence (or null) plus the stream formats; null if unreadable. */
export function stremioMediaProbe() {
  const executable = ffprobePath();
  return async (url,signal) => {
    try {
      const {stdout} = await run(executable, ['-v','error','-show_entries','stream=index,codec_type,codec_name,profile,pix_fmt,width,height,channels:stream_tags=language:stream_disposition=attached_pic:format=format_name','-of','json',url], {windowsHide:true,timeout:25000,maxBuffer:262144,signal});
      const {audio,media} = mediaSummary(JSON.parse(stdout));
      return {evidence:audioEvidence(audio),media};
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error.code === 'ENOENT') throw Error('FFprobe is required to check the stream. Set STREMIO_TV_FFPROBE to the ffprobe executable.');
      return null;
    }
  };
}

export function stremioAudioProbe() {
  const probe = stremioMediaProbe();
  return async (url,signal) => (await probe(url,signal))?.evidence ?? null;
}

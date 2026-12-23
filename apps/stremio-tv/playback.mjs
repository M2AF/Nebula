import {avTransportControl,DlnaRenderer,rendererLocation} from './dlna.mjs';
import {directPlayCheck,lanAddressFor,prebuffer} from './direct-play.mjs';

const cinemaOrigin = 'https://v3-cinemeta.strem.io';
const torrentioOrigin = 'https://torrentio.strem.fun';
export const torrentioBase = `${torrentioOrigin}/lite/`;
const imdbId = /^tt\d{7,12}$/;

/**
 * Movie and stream lookups. With `via` (the local Stremio server URL) they go through Stremio's /proxy route,
 * so they leave the PC from Stremio's process: Nebula and its connectors are excluded from the VPN, Stremio is not.
 */
export function lookupUrl(origin, path, via) {
  return via ? new URL(`proxy/d=${encodeURIComponent(origin)}/${path}`, via) : new URL(path, `${origin}/`);
}

async function json(url, {fetcher, signal, timeout = 15000, body, label}) {
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetcher(url, {
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    redirect: 'error',
    ...(body && {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)})
  }).catch(error => {
    if (signal?.aborted) throw signal.reason;
    throw Error(`${label} ${deadline.aborted ? 'timed out' : 'could not be reached'}.`, {cause:error});
  });
  if (!response.ok) throw Error(`${label} returned HTTP ${response.status}.`);
  const reader = response.body?.getReader();
  let size = 0;
  const chunks = [];
  try {
    while (reader) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2 * 1024 * 1024) { await reader.cancel(); throw Error('Response exceeds the size limit.'); }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    throw Error(`${label} did not return a usable response.`, {cause:error});
  } finally { reader?.releaseLock(); }
}

const normalize = value => value.normalize('NFKD').toLowerCase().replace(/\p{Mark}/gu, '').replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim();
const titleKey = value => normalize(value).replaceAll(' ', '');
const movieYear = meta => Number(String(meta.releaseInfo ?? meta.year ?? '').match(/^\d{4}/)?.[0]) || null;

export async function resolveMovie(title, year, {fetcher = fetch, signal, via} = {}) {
  if (typeof title !== 'string' || !title.trim() || title.length > 150) throw Error('Enter a movie title up to 150 characters.');
  const supplied = title.trim();
  const withYear = /^(.*?)\s*\(((?:18|19|20|21)\d{2})\)$/.exec(supplied);
  if (year != null && (!Number.isInteger(year) || year < 1880 || year > 2199)) throw Error('Enter a four-digit release year.');
  if (year && withYear && year !== Number(withYear[2])) throw Error('The supplied release years disagree.');
  const query = withYear?.[1] || supplied;
  const targetYear = year ?? (withYear ? Number(withYear[2]) : null);
  const result = await json(lookupUrl(cinemaOrigin, `catalog/movie/top/search=${encodeURIComponent(query)}.json`, via), {fetcher,signal,label:'Cinemeta'});
  if (!Array.isArray(result?.metas)) throw Error('Cinemeta returned an invalid movie list.');
  const candidates = [...new Map(result.metas.filter(meta => imdbId.test(meta?.id) && typeof meta.name === 'string').map(meta => [meta.id, {id:meta.id,title:meta.name,year:movieYear(meta)}])).values()];
  const matches = candidates.filter(movie => titleKey(movie.title) === titleKey(query) && (!targetYear || movie.year === targetYear));
  if (matches.length === 1) return {status:'matched',movie:matches[0]};
  const choices = (matches.length ? matches : candidates).slice(0, 6);
  return {status:choices.length ? 'needs_title_confirmation' : 'movie_not_found',choices};
}

function streamLabel(stream) { return [stream?.name, stream?.title, stream?.description, stream?.behaviorHints?.filename].filter(x => typeof x === 'string').join(' ').slice(0, 2000); }
export const min4kSeeders = 20;
export function streamDetails(stream) {
  const label = streamLabel(stream);
  const quality = (stream.name ?? '').toString().split('\n').at(-1).trim();
  const resolutionOf = value => /\b(?:2160p|4k)\b/i.test(value) ? '4K' : /\b1080p?\b/i.test(value) ? '1080p' : /\b(?:720p|576p|480p|360p)\b/i.test(value) ? 'other' : null;
  const resolution = resolutionOf(quality) ?? resolutionOf(label);
  const seeders = Number((/👤\s*([\d,]+)/u.exec(label)?.[1] ?? '0').replaceAll(',', ''));
  const audioLabel = label.replace(/\b(?:english|eng)[ ._-]+(?:subs?|subtitles)\b/gi, '');
  const english = /🇬🇧|🇺🇸|\b(?:english|eng)\b/iu.test(audioLabel);
  // Torrentio flags non-English audio; a listing with no language at all is usually the original English release.
  const otherLanguage = !english && (/\p{Regional_Indicator}{2}/u.test(audioLabel) || /\b(?:hindi|tamil|telugu|malayalam|kannada|bengali|punjabi|italiano?|french|fran[cç]ais|truefrench|vff|vfq|spanish|espa[nñ]ol|castellano|latino|german|deutsch|russian|rus|ukrainian|polish|pl|portuguese|dublado|turkish|korean|japanese|chinese|mandarin|cantonese|thai|vietnamese|arabic|persian|dutch|nl|swedish|danish|norwegian|finnish|czech|hungarian|greek|hebrew|indonesian|filipino)\b/i.test(audioLabel));
  const language = english ? 'english' : otherLanguage ? 'other' : 'unlisted';
  const hdr = /\b(?:hdr(?:10(?:plus)?|[ ._-]*vivid)?|dv|dovi|dolby[ ._-]*vision|hlg)(?![a-z0-9])/i.test(label);
  return {resolution,seeders,english,language,hdr};
}
export function rankStreams(streams) {
  return streams.filter(stream => {
    if (!stream || !/^[a-f0-9]{40}$/i.test(stream.infoHash ?? '')) return false;
    if (stream.fileIdx !== undefined && (!Number.isInteger(stream.fileIdx) || stream.fileIdx < 0 || stream.fileIdx > 65535)) return false;
    return !/\b(?:telesync|telecine|hdcam|camrip|sample)\b/i.test(streamLabel(stream));
  }).map(stream => ({stream,...streamDetails(stream)}))
    .filter(row => !row.hdr && row.language !== 'other' && (row.resolution === '4K' ? row.seeders >= min4kSeeders : row.resolution === '1080p' && row.seeders > 0))
    .sort((a,b) => Number(b.resolution === '4K') - Number(a.resolution === '4K') || Number(b.english) - Number(a.english) || b.seeders - a.seeders)
    .map(row => row.stream);
}

export async function movieStreams(id, {fetcher = fetch, signal, via} = {}) {
  if (!imdbId.test(id)) throw Error('Invalid IMDb movie ID.');
  const result = await json(lookupUrl(torrentioOrigin, `lite/stream/movie/${id}.json`, via), {fetcher,signal,label:'Torrentio'});
  if (!Array.isArray(result?.streams)) throw Error('Torrentio returned an invalid stream list.');
  return rankStreams(result.streams.slice(0, 250));
}

export function streamSource(stream, server) {
  if (!/^[a-f0-9]{40}$/i.test(stream?.infoHash ?? '') || stream.fileIdx !== undefined && (!Number.isInteger(stream.fileIdx) || stream.fileIdx < 0 || stream.fileIdx > 65535)) throw Error('Invalid Stremio torrent stream.');
  const url = new URL(`${stream.infoHash.toLowerCase()}/${stream.fileIdx ?? -1}`, server);
  // Keep tracker handling with Stremio's built-in defaults. Never pass remote-supplied URLs to its player.
  return url.href;
}

const videoFile = /\.(?:mkv|mp4|m4v|mov|avi|webm|ts)$/i;
const directStates = {PLAYING:'playing',PAUSED_PLAYBACK:'paused',TRANSITIONING:'loading',NO_MEDIA_PRESENT:'no_media'};

export class StremioTv {
  constructor({fetcher = fetch, port = 11470, preferredDevice = '', audioProbe, mediaProbe, lookups = 'stremio', interfaces, prebufferOptions = {}} = {}) {
    if (!Number.isInteger(port) || port < 11470 || port > 11474) throw Error('Use a local Stremio port from 11470 through 11474.');
    if (!['stremio','direct'].includes(lookups)) throw Error('Lookups go through "stremio" (its proxy) or "direct".');
    this.fetcher = fetcher;
    this.port = port;
    this.server = `http://127.0.0.1:${port}/`;
    this.preferredDevice = preferredDevice;
    this.audioProbe = audioProbe;
    this.mediaProbe = mediaProbe;
    this.via = lookups === 'stremio' ? this.server : undefined;
    this.interfaces = interfaces;
    this.prebufferOptions = prebufferOptions;
    this.job = null;
  }

  async #receivers(signal) {
    const result = await json(new URL('casting', this.server), {fetcher:this.fetcher,signal,label:'Local Stremio streaming server'});
    if (!Array.isArray(result)) throw Error('The local Stremio server returned an invalid device list.');
    return result.filter(device => typeof device?.id === 'string' && /^[\w-][\w:.-]{0,199}$/.test(device.id) && typeof device.name === 'string' && ['tv','chromecast'].includes(device.type))
      .map(({id,name,type,host,location}) => ({id,name:name.slice(0,150),type,host:typeof host === 'string' ? host : undefined,location:typeof location === 'string' ? location : undefined}));
  }

  async devices(signal) {
    return (await this.#receivers(signal)).map(({id,name,type}) => ({id,name,type}));
  }

  async #chooseReceiver(device, signal) {
    const receivers = await this.#receivers(signal);
    const devices = receivers.map(({id,name,type}) => ({id,name,type}));
    const wanted = device || this.preferredDevice;
    const samsung = receivers.filter(item => /samsung/i.test(item.name));
    const choices = wanted ? receivers.filter(item => item.id === wanted || normalize(item.name) === normalize(wanted)) : samsung.length ? samsung : receivers;
    return choices.length === 1 ? {receiver:choices[0],devices} : {status:devices.length ? 'needs_device_selection' : 'no_cast_receiver',devices};
  }

  async #probe(url, signal) {
    if (this.mediaProbe) return this.mediaProbe(url, signal);
    if (this.audioProbe) {
      const evidence = await this.audioProbe(url, signal);
      return evidence ? {evidence,media:null} : null;
    }
    return {evidence:'listing',media:null};
  }

  #cancelJob() {
    this.job?.controller.abort();
    this.job = null;
  }

  // Pre-download, then hand the TV Stremio's direct file link. Runs after the tool call returns;
  // status() reports progress. Superseded jobs are aborted.
  #startDirect({receiver,source,mime,title,lanIp}) {
    this.#cancelJob();
    const controller = new AbortController();
    const job = {deviceId:receiver.id,device:receiver.name,state:'preparing',progress:0,error:null,controller,renderer:null};
    this.job = job;
    this.lastDevice = receiver.id;
    const tvUrl = new URL(new URL(source).pathname, `http://${lanIp}:${this.port}/`).href;
    job.done = (async () => {
      try {
        await prebuffer(source, {fetcher:this.fetcher,signal:controller.signal,...this.prebufferOptions,onProgress:value => { job.progress = value; }});
        job.state = 'starting';
        const control = await avTransportControl(rendererLocation(receiver), {fetcher:this.fetcher,signal:controller.signal});
        job.renderer = new DlnaRenderer(control, {fetcher:this.fetcher});
        await job.renderer.load(tvUrl, {title,mime}, controller.signal);
        job.state = 'sent';
      } catch (error) {
        if (controller.signal.aborted) return;
        job.state = 'failed';
        job.error = String(error?.message ?? error).slice(0, 300);
      }
    })();
    return job;
  }

  async #cast({receiver,source,check,media,title}, signal) {
    let reason = check.reason;
    if (check.direct) {
      const lanIp = receiver.host ? lanAddressFor(receiver.host, this.interfaces) : null;
      let validLocation = false;
      try { rendererLocation(receiver); validLocation = true; } catch (error) { reason = error.message; }
      if (lanIp && validLocation) {
        this.#startDirect({receiver,source,mime:check.mime,title,lanIp});
        return {status:'preparing',mode:'direct',device:receiver.name,transport:receiver.type};
      }
      if (!lanIp) reason = 'this PC has no address on the TV network';
    }
    this.#cancelJob();
    const result = await json(new URL(`casting/${encodeURIComponent(receiver.id)}/player`,this.server), {
      fetcher:this.fetcher,signal,timeout:35000,body:{source,time:0},label:'Stremio cast request'
    });
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.error) throw Error('Stremio rejected the cast request. Check its player and TV connection.');
    this.lastDevice = receiver.id;
    // A successful POST can precede device loading, especially on DLNA.
    const tv = receiver.type === 'tv';
    return {
      status:'cast_requested',mode:'stremio_converter',device:receiver.name,transport:receiver.type,
      ...(tv && {conversionReason:reason}),
      ...(tv && media?.video?.height > 1080 && {warning:'Stremio converts this video on the PC while it plays. Above 1080p that is often too slow, and the TV may give up.'})
    };
  }

  async status(device, signal) {
    const job = this.job;
    if (job && (!device || device === job.deviceId)) return this.#directStatus(job, signal);
    const devices = await this.devices(signal);
    const receiver = devices.find(item => item.id === (device || this.lastDevice));
    if (!receiver) return {status:'no_selected_receiver',devices};
    const result = await json(new URL(`casting/${encodeURIComponent(receiver.id)}/player`, this.server), {fetcher:this.fetcher,signal,label:'Stremio player status'});
    const status = ({0:'idle',2:'transitioning',3:'playing',4:'paused',5:'stopped',6:'no_media',7:'playback_error'})[result?.state] ?? 'unknown';
    // Some server versions set state=3 before DLNA has actually started.
    const confirmed = new Set(['PLAYING','PAUSED_PLAYBACK','STOPPED','TRANSITIONING','ERROR_OCCURRED','NO_MEDIA_PRESENT']);
    const observed = confirmed.has(result?.realStatus) ? result.realStatus : null;
    return {device:receiver.name,status:receiver.type === 'tv' && status === 'playing' && observed !== 'PLAYING' ? 'awaiting_tv_confirmation' : status,receiverStatus:observed,timeMs:Number.isFinite(result?.time) ? result.time : null};
  }

  async #directStatus(job, signal) {
    const base = {device:job.device,mode:'direct'};
    if (job.state === 'preparing') return {...base,status:'preparing',progressPercent:Math.floor(job.progress * 100)};
    if (job.state === 'starting') return {...base,status:'starting'};
    if (job.state === 'failed') return {...base,status:'failed',error:job.error};
    const state = await job.renderer.state(signal);
    const status = state.transportState === 'STOPPED' ? (state.transportStatus === 'ERROR_OCCURRED' ? 'playback_error' : 'stopped') : directStates[state.transportState] ?? 'unknown';
    return {...base,status,receiverStatus:state.transportState || null,timeMs:state.positionMs,durationMs:state.durationMs};
  }

  async play({title,year,device}, signal) {
    const match = await resolveMovie(title,year,{fetcher:this.fetcher,signal,via:this.via});
    if (match.status !== 'matched') return match;
    const {movie} = match;
    const chosen = await this.#chooseReceiver(device, signal);
    if (!chosen.receiver) return {status:chosen.status,movie,devices:chosen.devices};
    const {receiver} = chosen;
    const probing = Boolean(this.mediaProbe || this.audioProbe);
    // Without a file check, only a listing that says English is evidence of English audio.
    const streams = (await movieStreams(movie.id,{fetcher:this.fetcher,signal,via:this.via})).filter(stream => probing || streamDetails(stream).english);
    if (!streams.length) return {status:'no_playable_stream',movie,rule:'English or no language listed, no HDR or Dolby Vision, 4K with at least 20 seeders or 1080p with active seeders'};
    const candidates = probing ? streams.slice(0,2) : streams.slice(0,1);
    const hdFallback = streams.find(stream => streamDetails(stream).resolution === '1080p');
    if (probing && hdFallback && !candidates.includes(hdFallback)) candidates.push(hdFallback);
    // First English candidate the TV can play directly; otherwise the first English candidate, through Stremio's converter.
    const readable = [];
    for (const candidate of candidates) {
      const source = streamSource(candidate,this.server);
      const probe = await this.#probe(source,signal);
      // The file decides: its first audio track must be tagged English, or be its only, untagged track.
      if (!probe?.evidence) continue;
      const check = receiver.type === 'tv' ? directPlayCheck(probe.media) : {direct:false,reason:'casting to this receiver type'};
      readable.push({candidate,source,probe,check});
      if (check.direct || !probe.media) break;
    }
    const pick = readable.find(item => item.check.direct) ?? readable[0];
    if (!pick) return {status:'no_playable_stream',movie,rule:'Could not verify an English first audio track or read the candidate stream in time.'};
    const result = await this.#cast({receiver,source:pick.source,check:pick.check,media:pick.probe.media,title:movie.title}, signal);
    return {...result,movie,selection:{...streamDetails(pick.candidate),audioEvidence:pick.probe.evidence}};
  }

  /** Sends the stream Stremio Desktop is playing on this PC to the TV. */
  async castCurrent({device,fileIdx} = {}, signal) {
    const chosen = await this.#chooseReceiver(device, signal);
    if (!chosen.receiver) return {status:chosen.status,devices:chosen.devices};
    const engines = await json(new URL('stats.json', this.server), {fetcher:this.fetcher,signal,label:'Stremio streaming server'});
    const active = Object.values(engines && typeof engines === 'object' && !Array.isArray(engines) ? engines : {})
      .filter(engine => /^[a-f0-9]{40}$/i.test(engine?.infoHash ?? '') && Array.isArray(engine.selections) && engine.selections.some(selection => selection?.priority > 0));
    if (active.length !== 1) return {status:active.length ? 'needs_stream_selection' : 'nothing_playing',streams:active.slice(0,10).map(engine => String(engine.name ?? '').slice(0,200))};
    const [engine] = active;
    const videos = (Array.isArray(engine.files) ? engine.files : []).map((file,idx) => ({idx,name:String(file?.name ?? '').slice(0,200)})).filter(file => videoFile.test(file.name));
    const file = fileIdx === undefined ? (videos.length === 1 ? videos[0] : null) : videos.find(item => item.idx === fileIdx);
    if (!file) return {status:'needs_file_selection',stream:String(engine.name ?? '').slice(0,200),files:videos.slice(0,50).map(({idx,name}) => ({fileIdx:idx,name}))};
    const source = streamSource({infoHash:engine.infoHash,fileIdx:file.idx},this.server);
    const probe = await this.#probe(source,signal);
    const check = chosen.receiver.type === 'tv' ? directPlayCheck(probe?.media) : {direct:false,reason:'casting to this receiver type'};
    const result = await this.#cast({receiver:chosen.receiver,source,check,media:probe?.media,title:file.name}, signal);
    return {...result,stream:file.name};
  }
}

// Main-process side of Margin Videoshoot. The editor frame never gets a path: it receives media as nebula-video:// URLs
// for files the user picked (or the agent was allowed to open), project bytes, and sends saved bytes back here.
// Every write goes through a temporary file and a rename; project saves only replace the file they came from, and
// only when it has not changed since; agent copies never replace anything.
import {execFile, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, extname, join} from 'node:path';
import {checkpointFileEffect} from './effect-intent.mjs';

export const videoMediaExtensions = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'mxf', 'mts', 'm2ts', 'ts', 'mpg', 'mpeg', 'wav', 'aif', 'aiff', 'flac', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'srt', 'vtt'];
export const maxProjectBytes = 512 * 1024 * 1024; // FilmCraft's own host open limit
export const maxSaveBytes = 8 * 1024 * 1024 * 1024;
export const maxConverterBytes = 256 * 1024 * 1024; // the bundled converter takes files as one base64 string
const maxPicks = 50, maxIndex = 1000, maxTokens = 2000;
const mimeOf = ext => ({mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo',
  wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', flac: 'audio/flac', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/opus',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff'}[ext] || '');
const bytesOf = value => (value instanceof Uint8Array ? value : null);

/** A safe file name: no path or reserved characters, at most 120 characters, with `ext`. */
export function videoFileName(name, ext) {
  const base = String(name || '').replace(/\.[A-Za-z0-9]{1,6}$/, '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').replace(/[. ]+$/, '').trim().slice(0, 120) || 'Untitled';
  return base + '.' + ext;
}

export async function writeAtomic(path, data) {
  await checkpointFileEffect(path, data);
  const temp = path + '.' + process.pid + '.' + Date.now() + '.tmp';
  try { await writeFile(temp, data, {flag: 'wx'}); await rename(temp, path); } catch (error) { await rm(temp, {force: true}); throw error; }
}
/** Write `data` as a new file in `folder`, adding (2), (3)… rather than replacing anything. */
export async function writeNew(folder, file, data) {
  const ext = extname(file), base = file.slice(0, -ext.length);
  for (let n = 1; n <= 500; n++) {
    const path = join(folder, n === 1 ? file : `${base} (${n})${ext}`);
    if (!await checkpointFileEffect(path, data, { newFile: true })) continue;
    try { await writeFile(path, data, {flag: 'wx'}); return path; } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  throw Error('Too many files with this name. Choose another name.');
}

export class VideoHost {
  /** dialogs: {open, save}; folder(): the Files folder; data: Margin Videoshoot's own folder in the app profile;
   * convert(inputs, target): Convert Anything; ffmpeg: optional executable name or path for the MP4 step. */
  constructor({dialogs, folder, data, convert, ffmpeg = 'ffmpeg'}) {
    Object.assign(this, {dialogs, folder, data, convert, ffmpegName: ffmpeg});
    this.media = new Map(); this.projects = new Map(); this.index = null; this.ffmpeg = undefined;
  }

  // ---- Media ----
  /** Issue a URL the editor may read `path` from. The caller has decided the file may be opened. */
  async issue(path) {
    const ext = extname(path).slice(1).toLowerCase(), info = await stat(path);
    if (!videoMediaExtensions.includes(ext)) throw Error(basename(path) + ' is not a video, audio, image or caption file Margin Videoshoot can import.');
    if (!info.isFile()) throw Error(basename(path) + ' is not a file.');
    const token = randomUUID(), name = basename(path), type = mimeOf(ext);
    this.media.set(token, {path, size: info.size, type, name});
    while (this.media.size > maxTokens) this.media.delete(this.media.keys().next().value);
    await this.remember({name, size: info.size, path});
    return {name, type, url: 'nebula-video://app/media/' + token + '/' + encodeURIComponent(name)};
  }
  /** For the protocol: the file behind a token, or null. */
  mediaFile(token) { return this.media.get(token) || null; }

  async pickMedia() {
    const choice = await this.dialogs.open({properties: ['openFile', 'multiSelections'], filters: [{name: 'Video, audio and images', extensions: videoMediaExtensions}]});
    if (choice.canceled || !choice.filePaths?.length) return null;
    if (choice.filePaths.length > maxPicks) throw Error(`Choose up to ${maxPicks} files at a time.`);
    const files = [];
    for (const path of choice.filePaths) files.push(await this.issue(path));
    return files;
  }

  // Where media the user picked before lives, so a reopened project can find its clips again (name + size + path).
  get indexFile() { return join(this.data, 'media-index.json'); }
  async loadIndex() {
    if (this.index) return this.index;
    try { const list = JSON.parse(await readFile(this.indexFile, 'utf8')); this.index = Array.isArray(list) ? list.filter(e => e && typeof e.name === 'string' && typeof e.path === 'string' && Number.isSafeInteger(e.size)) : []; }
    catch { this.index = []; }
    return this.index;
  }
  async remember(entry) {
    const index = await this.loadIndex();
    this.index = [entry, ...index.filter(e => e.path.toLowerCase() !== entry.path.toLowerCase())].slice(0, maxIndex);
    await mkdir(this.data, {recursive: true});
    await writeAtomic(this.indexFile, JSON.stringify(this.index));
  }
  /** Media files this computer has given Margin Videoshoot before, by name: only those still there, newest first. */
  async locateMedia(files) {
    if (!Array.isArray(files) || files.length > 500) throw Error('Invalid media request.');
    const index = await this.loadIndex(), found = [];
    for (const file of files) {
      if (typeof file?.name !== 'string' || file.name.length > 255) continue;
      for (const entry of index.filter(e => e.name === file.name)) {
        const info = await stat(entry.path).catch(() => null);
        if (info?.isFile() && info.size === entry.size) { found.push(await this.issue(entry.path)); break; }
      }
    }
    return found;
  }

  // ---- Projects ----
  async trackProject(path) {
    const info = await stat(path), token = randomUUID();
    this.projects.set(token, {path, size: info.size, mtimeMs: info.mtimeMs});
    while (this.projects.size > 200) this.projects.delete(this.projects.keys().next().value);
    return token;
  }
  async readProject(path) {
    if (extname(path).toLowerCase() !== '.fcproj') throw Error('Choose a Margin Videoshoot project (.fcproj).');
    const info = await stat(path);
    if (!info.isFile() || info.size > maxProjectBytes) throw Error(basename(path) + ' is not a project of 512 MB or less.');
    return {token: await this.trackProject(path), name: basename(path), bytes: new Uint8Array(await readFile(path))};
  }
  async openProject() {
    const choice = await this.dialogs.open({properties: ['openFile'], filters: [{name: 'Margin Videoshoot project', extensions: ['fcproj']}]});
    if (choice.canceled || !choice.filePaths?.length) return null;
    return this.readProject(choice.filePaths[0]);
  }

  /** A file FilmCraft saved. A project goes back over the file it came from when `token` names it and that file has
   * not changed since; otherwise (and for exports) the user picks where it goes. Returns null if cancelled. */
  async save(request) {
    if (!request || typeof request !== 'object' || Object.keys(request).some(key => !['name', 'token', 'project', 'bytes'].includes(key))) throw Error('Invalid save request.');
    const bytes = bytesOf(request.bytes), name = request.name;
    if (!bytes || !bytes.length || bytes.length > maxSaveBytes || typeof name !== 'string' || !name || name.length > 255) throw Error('Invalid save request.');
    const project = request.project === true, ext = (extname(name).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin').slice(0, 8);
    if (project && ext !== 'fcproj') throw Error('Invalid save request.');
    const known = project && typeof request.token === 'string' ? this.projects.get(request.token) : null;
    if (known) {
      const info = await stat(known.path).catch(() => null);
      if (info?.isFile() && info.size === known.size && info.mtimeMs === known.mtimeMs) {
        await writeAtomic(known.path, bytes);
        const after = await stat(known.path); known.size = after.size; known.mtimeMs = after.mtimeMs;
        return {path: known.path, name: basename(known.path), token: request.token};
      }
      // Changed or moved outside Nebula: keep both versions by asking where this one goes.
    }
    const choice = await this.dialogs.save({defaultPath: join(known ? dirname(known.path) : this.folder(), videoFileName(name, ext)),
      filters: [{name: project ? 'Margin Videoshoot project' : ext.toUpperCase() + ' file', extensions: [ext]}]});
    if (choice.canceled || !choice.filePath) return null;
    let path = choice.filePath; if (extname(path).toLowerCase() !== '.' + ext) path += '.' + ext;
    await mkdir(dirname(path), {recursive: true});
    await writeAtomic(path, bytes);
    return {path, name: basename(path), token: project ? await this.trackProject(path) : undefined};
  }

  /** Save a project copy as a new file in `folder` (the agent's saves). */
  async saveProjectCopy({name, bytes, folder}) {
    const data = bytesOf(bytes);
    if (!data || !data.length || data.length > maxProjectBytes || typeof folder !== 'string' || !folder) throw Error('Invalid project.');
    await mkdir(folder, {recursive: true});
    const path = await writeNew(folder, videoFileName(name, 'fcproj'), data);
    return {path, bytes: data.length};
  }

  // ---- Export ----
  async findFfmpeg() {
    if (this.ffmpeg !== undefined) return this.ffmpeg;
    this.ffmpeg = await new Promise(resolve => execFile(this.ffmpegName, ['-hide_banner', '-version'], {timeout: 15000, windowsHide: true},
      (error, stdout) => resolve(!error && /^ffmpeg version/m.test(String(stdout)) ? this.ffmpegName : null)));
    return this.ffmpeg;
  }
  /** Turn FilmCraft's intermediate (Motion JPEG .mov) into an H.264/AAC MP4 file at `output`. */
  async transcode(bytes, output) {
    const ffmpeg = await this.findFfmpeg(), work = join(tmpdir(), 'nebula-video-' + randomUUID());
    await mkdir(work, {recursive: true});
    try {
      if (ffmpeg) {
        const input = join(work, 'render.mov'), out = join(work, 'out.mp4');
        await writeFile(input, bytes);
        await new Promise((resolve, reject) => {
          const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out], {windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']});
          let errors = ''; child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-2000); });
          const timer = setTimeout(() => child.kill(), 4 * 3600 * 1000);
          child.on('error', reject);
          child.on('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(Error('FFmpeg could not make the MP4: ' + (errors.trim() || 'exit code ' + code))); });
        });
        await rename(out, output).catch(async () => { await writeFile(output, await readFile(out)); });
        return {encoder: 'ffmpeg'};
      }
      if (!this.convert) throw Error('MP4 export needs FFmpeg. Install FFmpeg, or export a MOV from File › Export › Media.');
      if (bytes.length > maxConverterBytes) throw Error('This video is too long for the built-in converter. Install FFmpeg (winget install ffmpeg) for longer exports, or export a MOV from File › Export › Media.');
      const outputs = await this.convert([{name: 'render.mov', base64: Buffer.from(bytes).toString('base64')}], 'mp4');
      const file = Array.isArray(outputs) ? outputs.find(o => /\.mp4$/i.test(o?.name || '') && typeof o.base64 === 'string') : null;
      if (!file) throw Error('The converter could not make an MP4. Nothing was saved.');
      const data = Buffer.from(file.base64, 'base64');
      if (!data.length) throw Error('The converter returned an empty MP4. Nothing was saved.');
      await writeFile(output, data);
      return {encoder: 'converter'};
    } finally { await rm(work, {recursive: true, force: true}); }
  }
  validRender(request) {
    const bytes = bytesOf(request?.bytes);
    if (!bytes || bytes.length < 16 || bytes.length > maxSaveBytes || typeof request.name !== 'string' || request.name.length > 255) throw Error('Invalid export request.');
    return bytes;
  }
  /** The header's Export: ask where, then make the MP4 there. Returns null if cancelled. */
  async exportMp4(request) {
    const bytes = this.validRender(request);
    const choice = await this.dialogs.save({defaultPath: join(this.folder(), videoFileName(request.name, 'mp4')), filters: [{name: 'MP4 video', extensions: ['mp4']}]});
    if (choice.canceled || !choice.filePath) return null;
    let path = choice.filePath; if (!/\.mp4$/i.test(path)) path += '.mp4';
    const temp = path + '.' + process.pid + '.' + Date.now() + '.tmp';
    try { const result = await this.transcode(bytes, temp); await rename(temp, path); return {path, name: basename(path), ...result}; }
    finally { await rm(temp, {force: true}); }
  }
  /** The agent's export: a new MP4 (or the MOV render itself) in `folder`, never replacing a file. */
  async exportCopy({name, bytes: input, folder, format = 'mp4'}) {
    const bytes = this.validRender({name, bytes: input});
    if (!['mp4', 'mov'].includes(format) || typeof folder !== 'string' || !folder) throw Error('Invalid export request.');
    await mkdir(folder, {recursive: true});
    if (format === 'mov') return {path: await writeNew(folder, videoFileName(name, 'mov'), bytes), encoder: 'filmcraft'};
    const temp = join(folder, '.' + randomUUID() + '.mp4.tmp');
    try { const result = await this.transcode(bytes, temp); return {path: await writeNew(folder, videoFileName(name, 'mp4'), await readFile(temp)), ...result}; }
    finally { await rm(temp, {force: true}); }
  }

  // ---- Recovery: the last unsaved project, kept in the app profile ----
  async saveRecovery({name, token, bytes}) {
    const data = bytesOf(bytes);
    if (!data || !data.length || data.length > maxProjectBytes || typeof name !== 'string' || name.length > 255) throw Error('Invalid recovery data.');
    await mkdir(this.data, {recursive: true});
    await writeAtomic(join(this.data, 'recovery.fcproj'), data);
    const source = typeof token === 'string' ? this.projects.get(token)?.path || null : null;
    await writeAtomic(join(this.data, 'recovery.json'), JSON.stringify({name: videoFileName(name, 'fcproj'), source, savedAt: Date.now()}));
    return true;
  }
  async recovery() {
    try {
      const meta = JSON.parse(await readFile(join(this.data, 'recovery.json'), 'utf8')), bytes = new Uint8Array(await readFile(join(this.data, 'recovery.fcproj')));
      // The original file is tracked again only if it still exists; saving then goes through the normal unchanged-file check.
      const token = typeof meta.source === 'string' && (await stat(meta.source).catch(() => null))?.isFile() ? await this.trackProject(meta.source) : null;
      return {name: typeof meta.name === 'string' ? meta.name : 'Recovered.fcproj', token, bytes};
    } catch { return null; }
  }
  async clearRecovery() {
    await rm(join(this.data, 'recovery.fcproj'), {force: true}); await rm(join(this.data, 'recovery.json'), {force: true});
    return true;
  }
}

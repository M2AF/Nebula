// Main-process side of Margin Photoshoot: native Open/Export dialogs and local background removal.
// The editor frame never gets a path or file handle; it receives bytes and sends bytes back.
import {createHash} from 'node:crypto';
import {mkdir, readdir, readFile, writeFile, rename, stat, rm} from 'node:fs/promises';
import {basename, dirname, extname, join} from 'node:path';
import {isProjectBytes, peekProjectMeta, MPHOTO_EXT, MPHOTO_MIME} from './native/margin-photoshoot/js/project.js';

export const photoInputExtensions = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'];
export const projectExtension = MPHOTO_EXT;
// No app-level file byte quota: available memory and the runtime determine capacity.
export const maxPhotoFiles = 10;
// [extension, dialog label, converter target]. Formats with a target go through Nebula's local converter
// (Convert Anything); the editor then sends a lossless PNG master.
const formats = {'image/png': ['png', 'PNG image'], 'image/jpeg': ['jpg', 'JPEG image'], 'image/webp': ['webp', 'WebP image'],
  'image/tiff': ['tiff', 'TIFF image', 'tiff'], 'image/bmp': ['bmp', 'BMP image', 'bmp'], 'application/pdf': ['pdf', 'PDF document', 'pdf']};
export const convertedPhotoFormats = Object.keys(formats).filter(format => formats[format][2]);
const isPng = bytes => bytes.length > 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value);
const extensionPattern = ext => new RegExp(`\\.(${ext === 'jpg' ? 'jpe?g' : ext === 'tiff' ? 'tiff?' : ext})$`, 'i');
const mime = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif', mphoto: MPHOTO_MIME};
const bytesOf = value => (value instanceof Uint8Array ? value : null);
const projectIdOf = path => createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex').slice(0, 24);

export function projectFileName(name) {
  const base = String(name || '').replace(/\.mphoto$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').replace(/[. ]+$/, '').trim().slice(0, 120) || 'Untitled';
  return base + '.' + MPHOTO_EXT;
}

/** Safe file name for the save dialog's suggestion, always with the format's extension. */
export function photoExportName(name, format) {
  const [ext] = formats[format] || formats['image/png'];
  const base = String(name || '').replace(/\.(png|jpe?g|webp|tiff?|bmp|gif|pdf)$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').replace(/[. ]+$/, '').trim().slice(0, 120) || 'photo';
  return base + '.' + ext;
}

export class PhotoshootHost {
  // Only load the trusted host shipped with the application, never code from a project.
  async font({action, payload} = {}) {
    if (!['font-download','font-installed','font-library','font-family','font-describe'].includes(action)) throw Error('Unknown font action.');
    this.fontService ??= import('./native/margin-photoshoot/js/fonts/host.mjs').then(module => module.createFontHost());
    return (await this.fontService).handle(action,payload);
  }

  constructor({dialogs, folder, projectsFolder, data, background, convert}) {
    Object.assign(this, {dialogs, folder, background, convert});
    this.projectsFolder = projectsFolder || (() => join(this.folder(), '..', 'Photoshoot Projects'));
    this.data = data || null;
    this.job = null;
    this.projects = new Map(); // projectId -> absolute .mphoto file path
    this.indexLoaded = false;
  }

  get indexFile() { return this.data ? join(this.data, 'projects-index.json') : null; }

  async loadProjectIndex() {
    if (this.indexLoaded) return;
    this.indexLoaded = true;
    if (!this.indexFile) return;
    try {
      const saved = JSON.parse(await readFile(this.indexFile, 'utf8'));
      for (const p of Array.isArray(saved?.paths) ? saved.paths : []) {
        if (typeof p === 'string' && p.toLowerCase().endsWith('.' + MPHOTO_EXT)) this.projects.set(projectIdOf(p), p);
      }
    } catch {}
  }

  async saveProjectIndex() {
    if (!this.indexFile) return;
    try {
      await mkdir(dirname(this.indexFile), {recursive: true});
      const temp = this.indexFile + '.' + process.pid + '.' + Date.now() + '.tmp';
      await writeFile(temp, JSON.stringify({version: 1, paths: [...this.projects.values()].slice(-200)}), 'utf8');
      await rename(temp, this.indexFile);
    } catch {}
  }

  async registerProjectPath(filePath) {
    await this.loadProjectIndex();
    const info = await stat(filePath);
    if (!info.isFile()) throw Error(basename(filePath) + ' is not a regular project file.');
    const raw = new Uint8Array(await readFile(filePath));
    if (!isProjectBytes(raw)) throw Error(basename(filePath) + ' is not a valid Margin Photoshoot project (.mphoto).');
    const id = projectIdOf(filePath);
    this.projects.set(id, filePath);
    await this.saveProjectIndex();
    return {id, name: basename(filePath), type: MPHOTO_MIME, bytes: raw};
  }

  async pick() {
    const choice = await this.dialogs.open({filters: [
      {name: 'Images & Projects', extensions: [...photoInputExtensions, MPHOTO_EXT]},
      {name: 'Images', extensions: photoInputExtensions},
      {name: 'Margin Photoshoot Projects', extensions: [MPHOTO_EXT]}
    ]});
    if (choice.canceled || !choice.filePaths?.length) return null;
    if (choice.filePaths.length > maxPhotoFiles) throw Error(`Choose up to ${maxPhotoFiles} files at a time.`);
    const files = [];
    for (const path of choice.filePaths) {
      const ext = extname(path).slice(1).toLowerCase(), info = await stat(path);
      if (!mime[ext]) throw Error(basename(path) + ' is not a supported image or project type.');
      if (!info.isFile()) throw Error(basename(path) + ' is not a regular file.');
      if (ext === MPHOTO_EXT) {
        const proj = await this.registerProjectPath(path);
        files.push({name: proj.name, type: MPHOTO_MIME, bytes: proj.bytes, projectId: proj.id});
      } else {
        files.push({name: basename(path), type: mime[ext], bytes: await readFile(path)});
      }
    }
    return {files};
  }

  async saveProject(request) {
    await this.loadProjectIndex();
    const bytes = bytesOf(request?.bytes);
    if (!bytes || !isProjectBytes(bytes)) throw Error('Invalid Photoshoot project data.');
    const name = typeof request?.name === 'string' && request.name.trim() ? request.name.trim().slice(0, 200) : 'Untitled';
    let targetPath = !request?.saveAs && request?.id ? this.projects.get(String(request.id)) : null;
    if (!targetPath) {
      const dir = this.projectsFolder();
      await mkdir(dir, {recursive: true}).catch(() => {});
      const choice = await this.dialogs.save({
        title: 'Save Photoshoot Project',
        defaultPath: join(dir, projectFileName(name)),
        filters: [{name: 'Margin Photoshoot Project', extensions: [MPHOTO_EXT]}]
      });
      if (choice.canceled || !choice.filePath) return null;
      targetPath = choice.filePath;
      if (!new RegExp(`\\.${MPHOTO_EXT}$`, 'i').test(targetPath)) targetPath += '.' + MPHOTO_EXT;
    }
    await mkdir(dirname(targetPath), {recursive: true});
    const temp = targetPath + '.' + process.pid + '.' + Date.now() + '.tmp';
    try { await writeFile(temp, bytes, {flag: 'wx'}); await rename(temp, targetPath); }
    catch (error) { await rm(temp, {force: true}); throw error; }
    const id = projectIdOf(targetPath);
    this.projects.set(id, targetPath);
    await this.saveProjectIndex();
    return {id, name: basename(targetPath), savedAt: Date.now()};
  }

  async listProjects() {
    await this.loadProjectIndex();
    const dir = this.projectsFolder();
    const entries = await readdir(dir, {withFileTypes: true}).catch(() => []);
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.' + MPHOTO_EXT)) {
        const full = join(dir, entry.name);
        this.projects.set(projectIdOf(full), full);
      }
    }
    const out = [];
    for (const [id, filePath] of [...this.projects.entries()]) {
      const info = await stat(filePath).catch(() => null);
      if (!info?.isFile()) continue;
      try {
        const raw = new Uint8Array(await readFile(filePath));
        const meta = peekProjectMeta(raw);
        const preview = meta.preview ? `data:${meta.preview.type};base64,${Buffer.from(meta.preview.bytes).toString('base64')}` : null;
        out.push({
          id,
          name: meta.name || basename(filePath, '.' + MPHOTO_EXT),
          fileName: basename(filePath),
          folder: basename(dirname(filePath)),
          width: meta.width,
          height: meta.height,
          layerCount: meta.layerCount,
          savedAt: meta.savedAt || info.mtimeMs,
          modifiedAt: info.mtimeMs,
          size: info.size,
          preview
        });
      } catch { /* skip unreadable/corrupted file */ }
    }
    out.sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0));
    return out;
  }

  async openProject(id) {
    await this.loadProjectIndex();
    const filePath = this.projects.get(String(id));
    if (!filePath) throw Error('That project could not be found.');
    const info = await stat(filePath).catch(() => null);
    if (!info?.isFile()) throw Error('That project file was moved or deleted.');
    const raw = new Uint8Array(await readFile(filePath));
    if (!isProjectBytes(raw)) throw Error(basename(filePath) + ' is not a valid Margin Photoshoot project.');
    return {id: String(id), name: basename(filePath), bytes: raw};
  }

  async removeProject(id) {
    await this.loadProjectIndex();
    const existed = this.projects.delete(String(id));
    if (existed) await this.saveProjectIndex();
    return existed;
  }

  async export(request) {
    if (!request || typeof request !== 'object' || Object.keys(request).some(key => !['name', 'format', 'bytes'].includes(key))) throw Error('Invalid export request.');
    const bytes = bytesOf(request.bytes), format = request.format;
    if (!formats[format] || !bytes || !bytes.length || typeof request.name !== 'string' || request.name.length > 200) throw Error('Invalid export request.');
    const [ext, label, target] = formats[format];
    if (target && (!this.convert || !isPng(bytes))) throw Error('Invalid export request.');
    const choice = await this.dialogs.save({defaultPath: join(this.folder(), photoExportName(request.name, format)), filters: [{name: label, extensions: ext === 'jpg' ? ['jpg', 'jpeg'] : ext === 'tiff' ? ['tiff', 'tif'] : [ext]}]});
    if (choice.canceled || !choice.filePath) return null;
    let path = choice.filePath; if (!extensionPattern(ext).test(path)) path += '.' + ext;
    const data = await this.encode(request.name, format, bytes);
    // Write beside the target and rename, so an existing file the user chose to replace is never left half-written.
    const temp = path + '.' + process.pid + '.' + Date.now() + '.tmp';
    try { await writeFile(temp, data, {flag: 'wx'}); await rename(temp, path); } catch (error) { await rm(temp, {force: true}); throw error; }
    return {path};
  }

  /** Final file bytes for a format: the editor's bytes, or the converter's output from the PNG master. */
  async encode(name, format, bytes) {
    const [ext, label, target] = formats[format];
    if (!target) return bytes;
    const outputs = await this.convert([{name: photoExportName(name, 'image/png'), base64: Buffer.from(bytes).toString('base64')}], target);
    const output = Array.isArray(outputs) ? outputs.find(file => extensionPattern(ext).test(file?.name || '') && typeof file.base64 === 'string') : null;
    if (!output) throw Error(`The converter could not make a ${label}. Nothing was saved.`);
    const data = Buffer.from(output.base64, 'base64');
    if (!data.length) throw Error(`The converter returned an empty ${label}. Nothing was saved.`);
    return data;
  }

  /** Save as a new file in a folder without a dialog (the agent's exports). Never replaces an existing file. */
  async saveCopy({name, format, bytes, folder}) {
    const data0 = bytesOf(bytes);
    if (!formats[format] || !data0 || !data0.length || typeof name !== 'string' || name.length > 200 || typeof folder !== 'string' || !folder) throw Error('Invalid export request.');
    const [ext, , target] = formats[format];
    if (target && (!this.convert || !isPng(data0))) throw Error('Invalid export request.');
    const data = await this.encode(name, format, data0), file = photoExportName(name, format), base = file.slice(0, -(ext.length + 1));
    for (let n = 1; n <= 500; n++) {
      const path = join(folder, n === 1 ? file : `${base} (${n}).${ext}`);
      try { await writeFile(path, data, {flag: 'wx'}); return {path, bytes: data.length}; }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    throw Error('Too many files with this name. Choose another name.');
  }

  /** Read an image the agent may open (the caller checks the folder). */
  async readImage(path) {
    const ext = extname(path).slice(1).toLowerCase(), info = await stat(path);
    if (!mime[ext]) throw Error(basename(path) + ' is not a supported image (PNG, JPEG, WebP, GIF, BMP or AVIF).');
    if (!info.isFile()) throw Error(basename(path) + ' is not a regular image file.');
    return {name: basename(path), type: mime[ext], bytes: await readFile(path)};
  }

  async removeBackground(request) {
    const bytes = bytesOf(request?.bytes);
    if (!bytes || !bytes.length || bytes.length > 128 * 1024 * 1024) throw Error('Background removal accepts images up to 128 MB.');
    if (this.job) throw Error('Background removal is already running.');
    const controller = new AbortController(); this.job = controller;
    try {
      const result = await this.background.process(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {action: 'remove-explicit', edgeMode: 'mask', signal: controller.signal});
      if (!result?.data?.has_transparency || !result.data.has_visible_content) throw Error('Background removal found no clear subject. The photo is unchanged.');
      return {bytes: new Uint8Array(result.image)};
    } catch (error) {
      if (controller.signal.aborted) throw Error('Background removal stopped. The photo is unchanged.');
      throw error;
    } finally { if (this.job === controller) this.job = null; }
  }

  cancel() { this.job?.abort(new Error('Background removal stopped.')); return true; }
}

// Main-process side of Margin Word. The editor frame never gets a path: it receives a document's bytes with a token
// naming its file, and sends saved bytes back here. Every write goes through a temporary file and a rename; a document
// save only replaces the file it came from, and only when that file has not changed since; agent copies never replace
// anything.
import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rm, stat} from 'node:fs/promises';
import {basename, dirname, extname, join} from 'node:path';
import {videoFileName as safeName, writeAtomic, writeNew} from './video-host.mjs';

/** Files WordCraft opens (and, except .doc and templates, saves back). */
export const wordExtensions = ['docx', 'docm', 'dotx', 'dotm', 'doc', 'odt', 'ott', 'rtf', 'html', 'htm', 'md', 'markdown', 'tex', 'txt', 'xml'];
/** Formats an agent copy can be written in. */
export const wordCopyFormats = ['docx', 'odt', 'rtf', 'html', 'md', 'tex', 'txt', 'pdf'];
export const maxDocumentBytes = 256 * 1024 * 1024;
const maxSaveBytes = 1024 * 1024 * 1024;
const bytesOf = value => (value instanceof Uint8Array ? value : null);
const extOf = name => extname(String(name || '')).slice(1).toLowerCase();
const labels = {docx: 'Word document', docm: 'Word document', dotx: 'Word template', dotm: 'Word template', doc: 'Word 97-2003 document', odt: 'OpenDocument text',
  ott: 'OpenDocument template', rtf: 'Rich Text', html: 'Web page', htm: 'Web page', md: 'Markdown', markdown: 'Markdown', tex: 'LaTeX', txt: 'Plain text', xml: 'Word XML', pdf: 'PDF', png: 'PNG image'};
export const wordFileName = (name, ext) => safeName(name, ext);

export class WordHost {
  /** dialogs: {open, save}; folder(): the Files folder; data: Margin Word's own folder in the app profile. */
  constructor({dialogs, folder, data}) {
    Object.assign(this, {dialogs, folder, data});
    this.documents = new Map();
  }

  async track(path) {
    const info = await stat(path), token = randomUUID();
    this.documents.set(token, {path, size: info.size, mtimeMs: info.mtimeMs});
    while (this.documents.size > 200) this.documents.delete(this.documents.keys().next().value);
    return token;
  }
  /** Read a document the user or the agent may open: {name, token, bytes}. */
  async readDocument(path) {
    if (!wordExtensions.includes(extOf(path))) throw Error(basename(path) + ' is not a document Margin Word opens (Word, OpenDocument, RTF, HTML, Markdown, LaTeX or text).');
    const info = await stat(path);
    if (!info.isFile() || info.size > maxDocumentBytes) throw Error(basename(path) + ' is not a document of 256 MB or less.');
    return {token: await this.track(path), name: basename(path), bytes: new Uint8Array(await readFile(path))};
  }
  async openDocument() {
    const choice = await this.dialogs.open({properties: ['openFile'], filters: [{name: 'Documents', extensions: wordExtensions}, {name: 'All files', extensions: ['*']}]});
    if (choice.canceled || !choice.filePaths?.length) return null;
    return this.readDocument(choice.filePaths[0]);
  }

  /** A file WordCraft saved. A document goes back over the file it came from when `token` names it and that file has
   * not changed since; otherwise (a first save, Save As, exports) the user picks where it goes. Null if cancelled. */
  async save(request) {
    if (!request || typeof request !== 'object' || Object.keys(request).some(key => !['name', 'token', 'document', 'bytes'].includes(key))) throw Error('Invalid save request.');
    const bytes = bytesOf(request.bytes), name = request.name;
    if (!bytes || !bytes.length || bytes.length > maxSaveBytes || typeof name !== 'string' || !name || name.length > 255) throw Error('Invalid save request.');
    const document = request.document === true, ext = (extOf(name).replace(/[^a-z0-9]/g, '') || 'bin').slice(0, 8);
    if (document && !wordExtensions.includes(ext)) throw Error('Invalid save request.');
    const known = document && typeof request.token === 'string' ? this.documents.get(request.token) : null;
    if (known && basename(known.path) === name) {
      const info = await stat(known.path).catch(() => null);
      if (info?.isFile() && info.size === known.size && info.mtimeMs === known.mtimeMs) {
        await writeAtomic(known.path, bytes);
        const after = await stat(known.path); known.size = after.size; known.mtimeMs = after.mtimeMs;
        return {name: basename(known.path), token: request.token};
      }
      // Changed or moved outside Nebula: keep both versions by asking where this one goes.
    }
    const choice = await this.dialogs.save({defaultPath: join(known ? dirname(known.path) : this.folder(), wordFileName(name, ext)),
      filters: [{name: labels[ext] || ext.toUpperCase() + ' file', extensions: [ext]}]});
    if (choice.canceled || !choice.filePath) return null;
    let path = choice.filePath; if (extOf(path) !== ext) path += '.' + ext;
    await mkdir(dirname(path), {recursive: true});
    await writeAtomic(path, bytes);
    return {name: basename(path), token: document ? await this.track(path) : undefined};
  }

  /** The agent's saves: a new file in `folder`, never replacing one. */
  async saveCopy({name, format, bytes, folder}) {
    const data = bytesOf(bytes);
    if (!data || !data.length || data.length > maxSaveBytes || !wordCopyFormats.includes(format) || typeof folder !== 'string' || !folder) throw Error('Invalid copy.');
    await mkdir(folder, {recursive: true});
    const path = await writeNew(folder, wordFileName(name, format), data);
    return {path, bytes: data.length};
  }

  // ---- Recovery: the last unsaved document (always as .docx), kept in the app profile ----
  async saveRecovery({name, token, bytes}) {
    const data = bytesOf(bytes);
    if (!data || !data.length || data.length > maxDocumentBytes || typeof name !== 'string' || !name || name.length > 255) throw Error('Invalid recovery data.');
    await mkdir(this.data, {recursive: true});
    await writeAtomic(join(this.data, 'recovery.docx'), data);
    const source = typeof token === 'string' ? this.documents.get(token)?.path || null : null;
    await writeAtomic(join(this.data, 'recovery.json'), JSON.stringify({name: wordFileName(name, extOf(name) || 'docx'), source, savedAt: Date.now()}));
    return true;
  }
  async recovery() {
    try {
      const meta = JSON.parse(await readFile(join(this.data, 'recovery.json'), 'utf8')), bytes = new Uint8Array(await readFile(join(this.data, 'recovery.docx')));
      const name = typeof meta.name === 'string' ? meta.name : 'Recovered.docx';
      // The copy is a Word document. Only a Word original is tracked again (if it still exists), so Save goes back
      // over it through the normal unchanged-file check; anything else is saved as a new .docx.
      if (extOf(name) === 'docx' && typeof meta.source === 'string' && (await stat(meta.source).catch(() => null))?.isFile())
        return {name, token: await this.track(meta.source), bytes};
      return {name: wordFileName(name, 'docx'), token: null, bytes};
    } catch { return null; }
  }
  async clearRecovery() {
    await rm(join(this.data, 'recovery.docx'), {force: true}); await rm(join(this.data, 'recovery.json'), {force: true});
    return true;
  }
}

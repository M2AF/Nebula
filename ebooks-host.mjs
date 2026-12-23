// Main-process side of Margin E-Books. The reader frame never gets a path: it receives a book's bytes with a library id,
// and sends back only reading state (position, progress, bookmarks, title, author, a small cover). Books are read where
// they are, never copied or changed; the library is a list in the app profile. A library folder the user chooses adds
// every e-book in it (and its subfolders) to the library; the frame learns only that folder's name.
import {createHash} from 'node:crypto';
import {mkdir, readdir, readFile, stat} from 'node:fs/promises';
import {basename, extname, isAbsolute, join, relative} from 'node:path';
import {writeAtomic} from './video-host.mjs';

/** Files the reader opens itself (foliate-js, plus our text and web page books). */
export const ebookExtensions = ['epub', 'mobi', 'azw3', 'azw', 'kf8', 'prc', 'fb2', 'fbz', 'cbz', 'txt', 'html', 'htm', 'xhtml'];
/** What a library folder adds by itself. Text files and web pages are left out: a folder holds many that are not books. */
export const folderExtensions = ebookExtensions.filter(format => !['txt', 'html', 'htm', 'xhtml'].includes(format));
/** Opened for the user, but handed to another Margin app. */
export const handOffExtensions = ['pdf'];
export const maxBookBytes = 512 * 1024 * 1024;
/** Largest book read in the background just to fill in its library card; bigger ones get theirs when opened. */
export const maxPeekBytes = 100 * 1024 * 1024;
const maxCoverChars = 400 * 1024, maxBooks = 2000, maxBookmarks = 500, maxFolderDepth = 6, maxFolderEntries = 20000, maxExcluded = 5000;
const key = path => process.platform === 'win32' ? path.toLowerCase() : path;
const inside = (folder, path) => { const rel = relative(key(folder), key(path)); return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel); };
const isFolder = async path => Boolean((await stat(path).catch(() => null))?.isDirectory());
const extOf = name => {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.fb2.zip')) return 'fbz';
  return extname(lower).slice(1);
};
const idOf = path => createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex').slice(0, 24);
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : undefined;

export class EbooksHost {
  /** dialogs: {open}; data: Margin E-Books' own folder in the app profile. */
  constructor({dialogs, data}) {
    Object.assign(this, {dialogs, data});
    this.books = null;
    /** The library folder, and the ids of its books the user removed (so a rescan does not bring them back). */
    this.home = null;
    this.excluded = new Set();
    this.writing = Promise.resolve();
  }

  get file() { return join(this.data, 'library.json'); }
  async load() {
    if (this.books) return this.books;
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8'));
      this.books = new Map((Array.isArray(saved?.books) ? saved.books : []).filter(book => typeof book?.id === 'string' && typeof book.path === 'string').map(book => [book.id, book]));
      this.home = typeof saved?.home === 'string' && isAbsolute(saved.home) ? saved.home : null;
      this.excluded = new Set((Array.isArray(saved?.excluded) ? saved.excluded : []).filter(id => typeof id === 'string'));
    } catch { this.books = new Map(); }
    return this.books;
  }
  /** Saves are queued so two updates never write over each other. */
  save() {
    const books = [...this.books.values()], home = this.home || undefined, excluded = [...this.excluded].slice(-maxExcluded);
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(this.data, {recursive: true});
      await writeAtomic(this.file, JSON.stringify({version: 1, books, home, excluded}));
    });
    return this.writing;
  }

  /** Read a book the user chose: {id, name, format, bytes, entry}. A PDF comes back as {handOff: 'pdf', path}. */
  async readBook(path) {
    const format = extOf(path);
    if (handOffExtensions.includes(format)) return {handOff: format, path};
    if (!ebookExtensions.includes(format)) throw Error(basename(path) + ' is not an e-book Margin E-Books opens (EPUB, MOBI, AZW3, FB2, CBZ, text or web page).');
    const info = await stat(path);
    if (!info.isFile() || info.size > maxBookBytes) throw Error(basename(path) + ' is not a book of 512 MB or less.');
    const bytes = new Uint8Array(await readFile(path));
    const books = await this.load(), id = idOf(path), now = Date.now();
    const entry = {...(books.get(id) || {id, addedAt: now, bookmarks: []}), path, name: basename(path), format, size: info.size, mtimeMs: info.mtimeMs, openedAt: now};
    books.delete(id); books.set(id, entry);
    this.excluded.delete(id);
    // A full library lets go of a book the folder added and nobody opened before one with reading state.
    while (books.size > maxBooks) books.delete([...books.values()].find(book => !book.openedAt)?.id ?? books.keys().next().value);
    await this.save();
    return {id, name: entry.name, format, bytes, entry: this.public(entry)};
  }
  async openDialog() {
    const choice = await this.dialogs.open({properties: ['openFile'], filters: [
      {name: 'E-books', extensions: [...ebookExtensions, ...handOffExtensions]}, {name: 'All files', extensions: ['*']}]});
    if (choice.canceled || !choice.filePaths?.length) return null;
    return this.readBook(choice.filePaths[0]);
  }
  async openFromLibrary(id) {
    const entry = (await this.load()).get(String(id));
    if (!entry) throw Error('That book is no longer in your library.');
    if (!(await stat(entry.path).catch(() => null))?.isFile()) throw Error(entry.name + ' was moved or deleted. Open it again from its new place.');
    return this.readBook(entry.path);
  }
  /** A library book's bytes so the reader can fill in its card (title, author, cover). It does not count as opening
   *  the book. null when the file is gone or too big to read just for its card. */
  async peek(id) {
    const entry = (await this.load()).get(String(id));
    if (!entry) throw Error('That book is no longer in your library.');
    const info = await stat(entry.path).catch(() => null);
    if (!info?.isFile() || info.size > maxPeekBytes) return null;
    return {id: entry.id, name: entry.name, format: entry.format, bytes: new Uint8Array(await readFile(entry.path))};
  }

  // ---- Library folder ----
  /** The library folder's name (never its path) and whether it can be read now; null when none is set. */
  async folder() {
    await this.load();
    return this.home ? {name: basename(this.home) || this.home, missing: !await isFolder(this.home)} : null;
  }
  /** Let the user choose the library folder, then add its books. {name, missing, added}, or null when cancelled. */
  async chooseFolder() {
    await this.load();
    const choice = await this.dialogs.open({title: 'Choose your library folder', properties: ['openDirectory'], ...(this.home ? {defaultPath: this.home} : {})});
    if (choice.canceled || !choice.filePaths?.length) return null;
    const home = choice.filePaths[0];
    if (!isAbsolute(home) || !await isFolder(home)) throw Error(basename(home) + ' is not a folder Margin E-Books can read.');
    if (!this.home || key(this.home) !== key(home)) this.excluded.clear();
    this.home = home;
    await this.save();
    const added = await this.scan();
    return {...await this.folder(), added};
  }
  /** Bring the library in line with the folder: add new e-books, and let go of books only the folder put there (never
   *  opened) whose file left it. Opened books keep their reading state wherever they are. When the folder cannot be
   *  read (a drive that is not plugged in), nothing changes. Returns how many books were added. */
  async scan() {
    const books = await this.load();
    if (!this.home || !await isFolder(this.home)) return 0;
    const found = new Map();
    let seen = 0;
    const walk = async (dir, depth) => {
      let entries;
      try { entries = await readdir(dir, {withFileTypes: true}); } catch { return; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (++seen > maxFolderEntries || found.size >= maxBooks) return;
        if (/^[.$]/.test(entry.name)) continue;
        const path = join(dir, entry.name);
        // Links and junctions are not followed, so a loop cannot trap the scan.
        if (entry.isDirectory()) { if (depth < maxFolderDepth) await walk(path, depth + 1); }
        else if (entry.isFile() && folderExtensions.includes(extOf(entry.name))) found.set(idOf(path), path);
      }
    };
    await walk(this.home, 0);
    let added = 0, changed = false;
    for (const [id, book] of books) if (!book.openedAt && !found.has(id)) { books.delete(id); changed = true; }
    for (const [id, path] of found) {
      if (books.has(id) || this.excluded.has(id)) continue;
      if (books.size >= maxBooks) break;
      books.set(id, {id, addedAt: Date.now(), bookmarks: [], path, name: basename(path), format: extOf(path)});
      added++; changed = true;
    }
    if (changed) await this.save();
    return added;
  }

  /** What the reader may know about a book: no path, only the folder name for the library card. */
  public(entry, missing = false) {
    const {path, ...rest} = entry;
    return {...rest, folder: basename(join(path, '..')), missing};
  }
  /** Books read most recently first, then the ones never opened by title. The library folder is checked first. */
  async library() {
    await this.scan().catch(() => 0);
    const name = book => String(book.title || book.name || '');
    const books = [...(await this.load()).values()].sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0) || name(a).localeCompare(name(b)));
    return Promise.all(books.map(async book => this.public(book, !(await stat(book.path).catch(() => null))?.isFile())));
  }

  /** Reading state from the frame. Only these fields, each checked. */
  async update(id, patch) {
    const entry = (await this.load()).get(String(id));
    if (!entry || !patch || typeof patch !== 'object') return false;
    const allowed = {};
    for (const [key, max] of [['title', 300], ['author', 300], ['location', 2000], ['chapter', 300]])
      if (typeof patch[key] === 'string') allowed[key] = text(patch[key], max);
    if (patch.fraction !== undefined && Number.isFinite(patch.fraction)) allowed.fraction = Math.min(1, Math.max(0, patch.fraction));
    if (patch.cover !== undefined) {
      if (patch.cover === null) allowed.cover = undefined;
      else if (typeof patch.cover === 'string' && patch.cover.length <= maxCoverChars && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(patch.cover)) allowed.cover = patch.cover;
    }
    if (patch.bookmarks !== undefined && Array.isArray(patch.bookmarks))
      allowed.bookmarks = patch.bookmarks.slice(0, maxBookmarks).filter(mark => typeof mark?.location === 'string')
        .map(mark => ({location: mark.location.slice(0, 2000), label: text(mark.label, 300) || '', fraction: Number.isFinite(mark.fraction) ? Math.min(1, Math.max(0, mark.fraction)) : 0, createdAt: Number.isFinite(mark.createdAt) ? mark.createdAt : Date.now()}));
    for (const [key, value] of Object.entries(allowed)) { if (value === undefined) delete entry[key]; else entry[key] = value; }
    await this.save();
    return true;
  }
  /** Forget a book (the file itself is left alone). A book in the library folder stays out until it is opened again. */
  async remove(id) {
    const books = await this.load(), entry = books.get(String(id));
    if (!entry) return false;
    books.delete(entry.id);
    if (this.home && inside(this.home, entry.path)) this.excluded.add(entry.id);
    await this.save();
    return true;
  }
}

// Gemma's hands in Margin E-Books: list e-books in workspace/Files, inspect the user's library, and open any e-book
// visually inside Nebula's Margin E-Books reader (with user permission for files outside the current workspace).
import {readdir, realpath, stat} from 'node:fs/promises';
import {basename, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {ebookExtensions} from './ebooks-host.mjs';
import {isProtected} from './pc-files.mjs';

const EBOOK = new RegExp('\\.(' + ebookExtensions.join('|') + '|fb2\\.zip)$', 'i');
const SKIP = new Set(['node_modules', '.git', 'dist', '.package-stage', '$RECYCLE.BIN']);
const inside = (root, path) => { const r = relative(root, path); return r === '' || (!!r && !r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r)); };
const toFileUrl = full => 'file:///' + resolve(full).replaceAll('\\', '/');

export function ebooksAgentTools({openInReader, host, folder = '', filesRoot = '', approve, allowPcFiles = false}) {
  const roots = () => [folder, filesRoot].filter(Boolean).map(r => resolve(r));
  const ask = async (title, detail) => {
    const allowed = approve && await approve({name: 'ebook_open', args: {}, risk: 'read', title, detail, undoable: true, alwaysAsk: true});
    if (!allowed) throw Error('The user declined this. Do not retry it; ask the user how to proceed.');
  };

  async function allowedPath(path) {
    const bases = roots();
    const candidates = isAbsolute(path) ? [resolve(path)] : bases.map(root => resolve(root, path));
    if (!candidates.length) throw Error('No folder is open in this chat. Pass an absolute file path or ask the user to open the book in Margin E-Books.');
    for (const candidate of candidates) {
      let real; try { real = await realpath(candidate); } catch { continue; }
      if (!EBOOK.test(real)) throw Error('Choose an e-book file (EPUB, MOBI, AZW3, FB2, CBZ, text, or HTML).');
      for (const root of bases) {
        let realRoot = root; try { realRoot = await realpath(root); } catch {}
        if (inside(realRoot, real)) return real;
      }
      if (allowPcFiles && isAbsolute(path) && approve) {
        if (isProtected(real)) throw Error('Refusing to open a protected secret file.');
        await ask('Open ' + basename(real) + ' in Margin E-Books?', 'Allow the assistant to open this e-book from your PC in Margin E-Books:\n' + real);
        return real;
      }
      throw Error("That file is outside this chat's folder and the Files folder. Ask the user to open it in Margin E-Books.");
    }
    throw Error('E-book not found: ' + path + '. Use ebook_files or ebook_library to see available books.');
  }

  async function listFiles() {
    const found = [];
    const walk = async (root, dir, depth) => {
      if (found.length >= 300 || depth > 4) return;
      let entries; try { entries = await readdir(dir, {withFileTypes: true}); } catch { return; }
      for (const entry of entries) {
        if (found.length >= 300) return;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) { if (!SKIP.has(entry.name) && !entry.name.startsWith('.')) await walk(root, path, depth + 1); }
        else if (entry.isFile() && EBOOK.test(entry.name)) {
          const info = await stat(path).catch(() => null);
          found.push({file: relative(root, path), path, sizeKB: info ? Math.round(info.size / 1024) : null});
        }
      }
    };
    for (const root of roots()) await walk(root, root, 0);
    return found;
  }

  const definitions = [
    ['ebook_files', 'List e-book files (EPUB, MOBI, AZW3, FB2, CBZ, etc.) in this chat\'s folder and the Files folder.', {},
      async () => ({data: {files: await listFiles()}})],
    ['ebook_library', 'List the e-books currently in the user\'s Margin E-Books library (id, title, author, format, reading progress, chapter, and bookmarks).', {},
      async () => {
        const books = await host.library();
        return {data: {count: books.length, books: books.map(b => ({id: b.id, title: b.title || b.name, author: b.author || '', format: b.format, progressPercent: Math.round((b.fraction || 0) * 100), chapter: b.chapter || '', bookmarks: Array.isArray(b.bookmarks) ? b.bookmarks.length : 0, missing: Boolean(b.missing)}))}};
      }],
    ['ebook_open', 'Open an e-book visually in Nebula\'s Margin E-Books reader so the user can read it or use Read Aloud. Pass either a file path (relative to this chat\'s folder/Files folder, or an absolute PC path) or a library_id from ebook_library.', {
      path: {type: 'string', description: 'Path to an e-book file (.epub, .mobi, .azw3, .fb2, .cbz, etc.).'},
      library_id: {type: 'string', description: 'Library book id from ebook_library (use instead of path).'}
    }, async args => {
      let book, link = null;
      if (args.library_id) {
        book = await host.openFromLibrary(String(args.library_id));
      } else if (args.path) {
        const real = await allowedPath(String(args.path));
        book = await host.readBook(real);
        if (book?.handOff === 'pdf') throw Error('That file is a PDF — use pdf_open to open it in Margin PDF.');
        link = `[${basename(real)}](${toFileUrl(real)})`;
      } else {
        throw Error('Provide either "path" or "library_id".');
      }
      await openInReader(book);
      return {data: {opened: true, id: book.id, name: book.name, format: book.format, title: book.entry?.title || book.name, author: book.entry?.author || '', ...(link ? {link} : {})}};
    }]
  ];

  return definitions.map(([name, description, properties, run]) => ({
    name,
    description,
    readOnly: true,
    schema: {type: 'object', properties},
    execute: args => run(args || {})
  }));
}

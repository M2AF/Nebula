// Gemma's hands in Margin Word. WordCraft exposes its whole word processor as engine commands (the same ids and
// parameters as its ribbon); word_command runs any of them, word_commands finds them. Edits behave like the user's
// typing: undoable and unsaved until saved, so they run without a prompt and are left out in plan mode. Commands that
// discard work, change the user's settings or lock a document ask first. Files open only from this chat's folder or the
// Files folder (other PC files ask), and saves are new files that never replace anything.
//
// `editor(op, args, timeoutMs)` reaches the Margin Word frame; `host` is the main-process WordHost.
import {readdir, readFile, realpath, stat} from 'node:fs/promises';
import {basename, extname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {wordCopyFormats, wordExtensions} from './word-host.mjs';
import {isProtected} from './pc-files.mjs';

const DOCUMENT = new RegExp('\\.(' + wordExtensions.join('|') + ')$', 'i'), PICTURE = /\.(png|jpe?g|gif|bmp|webp|tiff?|svg|emf|wmf)$/i;
const SKIP = new Set(['node_modules', '.git', 'dist', '.package-stage', '$RECYCLE.BIN']);
const inside = (root, path) => { const r = relative(root, path); return r === '' || (!!r && !r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r)); };
const MINUTE = 60000, maxPictureBytes = 25 * 1024 * 1024;

// Commands with a dedicated tool (they move files between WordCraft and this computer).
const redirect = {'file.open': 'word_open', 'file.newFromTemplate': 'word_open', 'insert.picture': 'word_insert_picture', 'file.save': 'word_save', 'file.saveAs': 'word_save',
  'file.exportPdf': 'word_save', 'file.exportPng': 'word_save', 'file.printPdf': 'word_save', 'file.saveTemplate': 'word_save', 'file.print': 'word_save'};
// Settings, passwords and protection: the user decides.
const settings = /^(file\.(options|privacyOptions|setAuthor|encrypt|protect|autosave|recover)|defaults\.[A-Za-z]+|tools\.(autocorrect|customize|macros|templates)|review\.restrict)$/;
/** Commands that can throw away work: closing a document with unsaved changes, Document Inspector removal, restoring a version. */
const discards = (id, params) => id === 'file.close' || (id === 'file.closeDocument' && params.force === true) || (id === 'file.inspect' && Array.isArray(params.remove) && params.remove.length > 0) ||
  (id === 'file.versions' && params.restore !== undefined);

export function wordAgentTools({editor, host, folder = '', filesRoot = '', approve, planOnly = false, allowPcFiles = false}) {
  const roots = () => [folder, filesRoot].filter(Boolean).map(r => resolve(r));
  let queue = Promise.resolve();
  const serial = fn => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };
  const where = path => { for (const root of roots()) if (inside(root, path)) return relative(root, path) || basename(path); return basename(path); };
  const ask = async (title, detail) => {
    const allowed = approve && await approve({name: 'word_change', args: {}, risk: 'write', title, detail, undoable: false, alwaysAsk: true});
    if (!allowed) throw Error('The user declined this. Do not retry it; ask the user how to proceed.');
  };
  async function allowedPath(path, pattern, kind) {
    const bases = roots();
    const candidates = isAbsolute(path) ? [resolve(path)] : bases.map(root => resolve(root, path));
    if (!candidates.length) throw Error('No folder is open in this chat. Ask the user to open the file in Margin Word.');
    for (const candidate of candidates) {
      let real; try { real = await realpath(candidate); } catch { continue; }
      if (!pattern.test(real)) throw Error('Choose ' + kind + '.');
      for (const root of bases) { let realRoot = root; try { realRoot = await realpath(root); } catch {} if (inside(realRoot, real)) return real; }
      if (allowPcFiles && isAbsolute(path) && approve) {
        if (isProtected(real)) throw Error('Refusing to open a protected secret file.');
        await ask('Open ' + basename(real) + ' in Margin Word?', 'Allow the assistant to use this file from your PC in Margin Word:\n' + real);
        return real;
      }
      throw Error('That file is outside this chat\'s folder and the Files folder. Ask the user to open it in Margin Word.');
    }
    throw Error('File not found: ' + path + '. Use word_files to see what can be opened.');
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
        else if (entry.isFile() && (DOCUMENT.test(entry.name) || PICTURE.test(entry.name))) {
          const info = await stat(path).catch(() => null);
          found.push({file: relative(root, path), kind: DOCUMENT.test(entry.name) ? 'document' : 'picture', sizeKB: info ? Math.round(info.size / 1024) : null});
        }
      }
    };
    for (const root of roots()) await walk(root, root, 0);
    return found;
  }
  const target = choice => {
    const dir = choice === 'chat' ? folder : filesRoot;
    if (!dir) throw Error(choice === 'chat' ? 'No folder is open in this chat. Use the Files folder instead.' : 'The Files folder is not available.');
    return dir;
  };
  const call = (op, args, timeout = MINUTE) => editor(op, args, timeout);

  // [name, description, properties, run, required, edits]
  const definitions = [
    ['word_state', 'See what is open in Margin Word: the open documents (title, file, unsaved), the active document\'s page, word and paragraph counts, comments and track-changes state, the selection, and its paragraphs and tables in order (block index, type, style and the start of the text). Page through long documents with fromBlock.', {
      fromBlock: {type: 'integer', minimum: 0, description: 'First block to list (default 0).'},
      blocks: {type: 'integer', minimum: 1, maximum: 200, description: 'How many blocks to list (default 60).'}
    }, async args => ({data: await call('state', args)})],
    ['word_read', 'Read the active document\'s full text (plain text, paragraphs on their own lines). Long documents come in parts: pass offset to continue.', {
      offset: {type: 'integer', minimum: 0}, limit: {type: 'integer', minimum: 1000, maximum: 50000, description: 'Characters to return (default 20000).'}
    }, async args => ({data: await call('read', args)})],
    ['word_commands', 'Find Margin Word commands by words (for example "heading", "table insert", "bullet", "find replace", "page number", "comment", "track changes", "footnote", "style"). Returns command ids, their ribbon location and their parameters. Margin Word has about 690 commands covering Word\'s ribbon: typing and selection, fonts and paragraphs, styles, lists, tables, pictures and shapes, headers and footers, references, review, layout and fields.', {
      query: {type: 'string', maxLength: 200, description: 'Words that must all appear in the id, label or location. Empty lists the first commands.'},
      limit: {type: 'integer', minimum: 1, maximum: 100, description: 'How many to return (default 40).'}
    }, async args => ({data: await call('commands', args)})],
    ['word_view', 'Look at Margin Word: a picture of the word processor with the page as it is laid out, so you can check formatting.', {},
      async () => {
        const r = await call('view', {});
        return {data: {width: r.width, height: r.height}, image: Buffer.from(r.bytes)};
      }],
    ['word_files', 'List the documents (Word, OpenDocument, RTF, HTML, Markdown, LaTeX, text) and pictures in this chat\'s folder and the Files folder.', {},
      async () => ({data: {files: await listFiles()}})],
    ['word_command', 'Run one Margin Word command in the active document (find ids and parameters with word_commands; block indexes come from word_state). Examples: text.insert {"text":"Hello"}; text.insert {"text":"Line one\\nLine two","paragraphs":true}; caret.docStart; para.style {"style":"Heading1"}; select.all; format.bold; insert.table {"rows":3,"cols":4}; edit.replaceAll {"text":"old","with":"new"}; file.new. Each command is one undo step. Opening and saving files and inserting pictures from disk have their own word_ tools.', {
      command: {type: 'string', minLength: 3, maxLength: 80, pattern: '^[A-Za-z0-9_.]+$', description: 'Command id only, such as text.insert or file.new. Put the text and other arguments in params, never in command. Use word_commands to find an id.'},
      params: {type: 'object', additionalProperties: true, description: 'The command\'s parameters, as listed by word_commands.'}
    }, async args => {
      const id = args.command, params = args.params || {};
      if (/^ui\./.test(id)) throw Error('Use word_view to look at the document; UI commands are not available here.');
      if (redirect[id]) throw Error('Use ' + redirect[id] + ' for ' + id + '.');
      if (discards(id, params)) await ask('Let the assistant run ' + id + ' in Margin Word?', 'This can discard unsaved changes or remove content that cannot be brought back with Undo.');
      if (settings.test(id)) await ask('Let the assistant change Margin Word settings or protection (' + id + ')?', 'This changes saved options, passwords or document protection.');
      return {data: await call('run', {command: id, params}, 5 * MINUTE)};
    }, ['command'], true],
    ['word_open', 'Open a document (Word .docx/.doc, OpenDocument, RTF, HTML, Markdown, LaTeX or text) from this chat\'s folder or the Files folder in a new Margin Word window. Saving it later from Margin Word goes back to that file.', {
      path: {type: 'string', minLength: 1, maxLength: 1000}
    }, async args => {
      const file = await host.readDocument(await allowedPath(args.path, DOCUMENT, 'a document Margin Word opens'));
      return {data: await call('open', file, 5 * MINUTE)};
    }, ['path'], true],
    ['word_insert_picture', 'Insert a picture file from this chat\'s folder or the Files folder at the cursor in the active document.', {
      path: {type: 'string', minLength: 1, maxLength: 1000}, width: {type: 'number', minimum: 8, maximum: 2000, description: 'Width in points (optional; 72 pt = 1 inch).'},
      alt: {type: 'string', maxLength: 500, description: 'Alternative text describing the picture.'}
    }, async args => {
      const path = await allowedPath(args.path, PICTURE, 'a picture');
      const info = await stat(path);
      if (info.size > maxPictureBytes) throw Error('Choose a picture of 25 MB or less.');
      const params = {path: basename(path), data: (await readFile(path)).toString('base64'), ...(args.width ? {width: args.width} : {}), ...(args.alt ? {alt: args.alt} : {})};
      return {data: await call('run', {command: 'insert.picture', params}, 2 * MINUTE)};
    }, ['path'], true],
    ['word_save', 'Save the active document as a new file (never replaces a file) in the Files folder, or in this chat\'s folder with folder "chat". Formats: docx (default), pdf, odt, rtf, html, md, tex, txt.', {
      format: {type: 'string', enum: wordCopyFormats}, name: {type: 'string', maxLength: 120, description: 'File name without extension (default: the document name).'},
      folder: {type: 'string', enum: ['files', 'chat']},
      password: {type: 'string', minLength: 1, maxLength: 127, description: 'Optional AES-256 encryption password (supported for format "pdf" only).'}
    }, async args => {
      const format = args.format || 'docx';
      if (args.password && format !== 'pdf') {
        throw Error('Password protection is not supported for ' + format + ' exports in Margin Word. Use format "pdf" or omit password.');
      }
      const dir = target(args.folder), r = await call('copy', {format}, 5 * MINUTE);
      let bytes = r.bytes;
      if (args.password) {
        const { default: mupdf } = await import('mupdf');
        const doc = new mupdf.PDFDocument(new Uint8Array(bytes));
        try {
          const buf = doc.saveToBuffer({ garbage: 4, compress: true, 'compress-fonts': true, 'compress-images': true, encrypt: 'aes-256', 'user-password': args.password, 'owner-password': args.password });
          try { bytes = buf.asUint8Array().slice(); } finally { buf.destroy(); }
        } finally { doc.destroy(); }
      }
      const saved = await host.saveCopy({name: args.name || basename(r.name, extname(r.name)), format, bytes, folder: dir});
      return {savedPath:saved.path, data: {saved: where(saved.path), folder: args.folder === 'chat' ? 'chat folder' : 'Files', sizeKB: Math.round(saved.bytes / 1024), ...(args.password ? { passwordProtected: true } : {})}};
    }, [], true],
  ];
  return definitions.filter(([, , , , , edits]) => !(planOnly && edits)).map(([name, description, properties, run, required = [], edits = false]) => ({
    risk: 'read',
    definition: {type: 'function', function: {name, description, parameters: {type: 'object', properties, required, additionalProperties: false}}},
    run: args => serial(() => run(args ?? {}))
  }));
}

// Gemma's hands in Margin PDF: list, open, read, search, look at, edit, save, export and close PDFs in the same
// PdfDocuments workspace the user sees. Edits go into the document's normal Undo history and are not written to
// disk until saved, so they run without a prompt. Saving over a file, deleting pages, redacting and discarding
// unsaved edits always ask the user first. Files are opened only from the chat's folder or the app's Files folder.
//
// Edit tools are marked risk 'read' so the agent does not show an approval card for every undoable edit; they are
// left out in plan mode, and every call here runs one at a time (the agent may run several read tools together).
import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isProtected } from './pc-files.mjs';

const page = { type: 'integer', minimum: 1, maximum: 2000, description: 'Page number, starting at 1.' };
const id = { type: 'string', minLength: 1, maxLength: 100, description: 'PDF id from pdf_list or pdf_open.' };
const rect = { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: 'Area [x0, y0, x1, y1] in PDF points from the top-left of the page, as given by pdf_read_page.' };
const KINDS = { comment: 'Text', highlight: 'Highlight', underline: 'Underline', strikeout: 'StrikeOut', text_box: 'FreeText', rectangle: 'Square', circle: 'Circle', line: 'Line' };
const FONTS = ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique', 'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic', 'Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'];
const SKIP = new Set(['node_modules', '.git', 'dist', '.package-stage', '$RECYCLE.BIN']);
const round = r => r.map(n => Math.round(n * 10) / 10);
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const inside = (root, path) => { const r = relative(root, path); return r === '' || (!!r && !r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r)); };

export function pdfAgentTools({ documents, folder = '', filesRoot = '', approve, notify = () => {}, planOnly = false, allowPcFiles = false }) {
  const roots = () => [folder, filesRoot].filter(Boolean).map(r => resolve(r));
  let queue = Promise.resolve();
  const serial = fn => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };
  // A tab by its id, or by the file it shows when a model passes the path it opened ("docs/lease.pdf") as the id.
  const session = value => {
    try { return documents.get(value); } catch (error) {
      const wanted = String(value ?? '').replaceAll('\\', '/').toLowerCase();
      const open = documents.list().map(item => documents.get(item.id));
      const named = name => name && (name.replaceAll('\\', '/').toLowerCase() === wanted || wanted.endsWith('/' + name.replaceAll('\\', '/').toLowerCase()));
      const matches = wanted ? open.filter(s => named(s.name) || named(where(s))) : [];
      if (matches.length === 1) return matches[0];
      throw Error('PDF tab not found. Use the id that pdf_open returned' + (open.length ? ': ' + open.map(s => s.id + ' (' + (where(s) || s.name) + ')').join(', ') : '; no PDF is open, so call pdf_open first') + '.');
    }
  };
  const view = s => documents.view(s);
  const where = s => { if (!s.source) return null; for (const root of roots()) if (inside(root, s.source)) return relative(root, s.source) || basename(s.source); return basename(s.source); };
  const tab = s => ({ id: s.id, name: s.name, file: where(s), pages: s.pages, unsaved: s.dirty === true, editingOnPhone: !!s.editOwner && s.editOwner !== 'pc' });
  const pageIndex = (s, number) => { if (!Number.isInteger(number) || number < 1 || number > s.pages) throw Error('Page ' + number + ' does not exist; this PDF has ' + s.pages + ' pages.'); return number - 1; };
  const info = (s, index) => documents.action({ id: s.id, action: 'info', value: { page: index } });
  const show = (s, index, note) => notify({ type: 'pdf-agent', id: s.id, page: index, note });
  const mutate = async (s, value, note) => {
    const before = documents.get(s.id);
    const after = await documents.action({ id: s.id, action: 'mutate', value, revision: before.revision }, 'pc');
    show(s, Number.isInteger(value.page) ? value.page : value.at ?? null, note);
    return after;
  };
  const ask = async (title, detail) => {
    const allowed = await approve({ name: 'pdf_change', args: {}, risk: 'write', title, detail, undoable: false, alwaysAsk: true });
    if (!allowed) throw Error('The user declined this. Do not retry it; ask the user how to proceed.');
  };
  async function allowedPath(path) {
    const bases = roots();
    if (!bases.length) throw Error('No folder is open in this chat. Ask the user to open the PDF in Margin PDF or choose a folder.');
    const candidates = isAbsolute(path) ? [resolve(path)] : bases.map(root => resolve(root, path));
    for (const candidate of candidates) {
      let real;
      try { real = await realpath(candidate); } catch { continue; }
      if (!/\.pdf$/i.test(real)) throw Error('Choose a .pdf file.');
      for (const root of bases) { let realRoot = root; try { realRoot = await realpath(root); } catch {} if (inside(realRoot, real)) return real; }
      if (allowPcFiles && isAbsolute(path) && approve) {
        if (isProtected(real)) throw Error('Refusing to open a protected secret file.');
        await ask('Open ' + basename(real) + ' in Margin PDF?', 'Allow the assistant to open this PC PDF in Margin PDF for viewing:\n' + real);
        return real;
      }
      throw Error('That PDF is outside this chat\'s folder and the Files folder. Ask the user to open it in Margin PDF.');
    }
    throw Error('PDF not found: ' + path + '. Use pdf_list to see available PDFs.');
  }
  async function listFiles() {
    const found = [];
    const walk = async (root, dir, depth) => {
      if (found.length >= 200 || depth > 4) return;
      let entries; try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (found.length >= 200) return;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) { if (!SKIP.has(entry.name) && !entry.name.startsWith('.')) await walk(root, path, depth + 1); }
        else if (entry.isFile() && /\.pdf$/i.test(entry.name)) { const info = await stat(path).catch(() => null); found.push({ file: relative(root, path), sizeKB: info ? Math.round(info.size / 1024) : null }); }
      }
    };
    for (const root of roots()) await walk(root, root, 0);
    return found;
  }
  function locate(details, { line, text, rect: area }, needed) {
    if (Array.isArray(area)) return area;
    if (Number.isInteger(line)) { const found = details.lines[line]; if (!found) throw Error('Line ' + line + ' is not on this page. Use pdf_read_page to see line numbers.'); return found.rect; }
    if (typeof text === 'string' && text.trim()) {
      const wanted = text.trim().toLowerCase();
      for (const found of details.lines) {
        const at = found.text.toLowerCase().indexOf(wanted);
        if (at < 0) continue;
        // Narrow the box to the matching characters, assuming roughly even character widths.
        const [x0, y0, x1, y1] = found.rect, each = (x1 - x0) / Math.max(1, found.text.length);
        return [x0 + each * at, y0, Math.min(x1, x0 + each * (at + wanted.length)), y1];
      }
      throw Error('"' + text + '" was not found on this page. Use pdf_find to locate it.');
    }
    if (needed) throw Error('Give line, text or rect to say where on the page.');
    return null;
  }

  const definitions = [
    ['pdf_list', 'List the PDFs open in Margin PDF (with their ids) and the PDF files in this chat\'s folder and the Files folder.', {}, async () => {
      const open = documents.list().map(v => tab(session(v.id)));
      return { data: { open, files: await listFiles(), note: open.length ? undefined : 'No PDFs are open. Use pdf_open with a file path.' } };
    }],
    ['pdf_open', 'Open a PDF from this chat\'s folder or the Files folder in Margin PDF, where the user can watch. Leave path out to start a new blank PDF. Returns its id.', {
      path: { type: 'string', minLength: 1, maxLength: 1000, description: 'File path, relative to the chat folder or absolute inside it.' }
    }, async ({ path }) => {
      if (!path) { const opened = await documents.open(null, { owner: 'pc' }); show(opened, 0, 'New PDF'); return { data: { opened: tab(session(opened.id)) } }; }
      const real = await allowedPath(path);
      const existing = [...documents.sessions.values()].find(s => s.source && same(resolve(s.source), real));
      if (existing) { show(existing, 0, 'Viewing ' + existing.name); return { data: { opened: tab(existing), note: 'It was already open.' } }; }
      let opened;
      try { opened = await documents.open(real, { owner: 'pc' }); } catch (error) { if (String(error.message).includes('PDF_PASSWORD_REQUIRED')) throw Error('This PDF is password-protected. Ask the user to open it in Margin PDF and enter the password.'); throw error; }
      show(opened, 0, 'Opened ' + opened.name);
      return { data: { opened: tab(session(opened.id)) } };
    }, []],
    ['pdf_read_page', 'Read one page: its text, numbered text lines with positions (for pdf_edit_text, pdf_annotate and pdf_redact), comments and form fields.', { id, page }, async args => {
      const s = session(args.id), index = pageIndex(s, args.page), details = await info(s, index);
      return { data: { id: s.id, name: s.name, page: args.page, pages: s.pages, size: round([details.bounds[2] - details.bounds[0], details.bounds[3] - details.bounds[1]]),
        text: details.text.slice(0, 12000), truncated: details.text.length > 12000 || undefined,
        lines: details.lines.slice(0, 300).map((l, line) => ({ line, text: l.text, rect: round(l.rect) })),
        comments: details.annotations.filter(a => a.type !== 'Widget').slice(0, 100).map(a => ({ index: a.index, type: a.type, contents: a.contents || undefined, rect: round(a.rect) })),
        fields: details.fields.slice(0, 100).map(f => ({ index: f.index, name: f.name, type: f.type, value: f.value, options: f.options, readonly: f.readonly || undefined })),
        images: details.images?.length || 0 } };
    }, ['id', 'page']],
    ['pdf_find', 'Find text in a PDF. Returns the pages and line numbers where it appears.', { id, text: { type: 'string', minLength: 1, maxLength: 200 } }, async args => {
      const s = session(args.id), wanted = args.text.toLowerCase(), matches = [];
      const last = Math.min(s.pages, 300);
      for (let i = 0; i < last && matches.length < 50; i++) {
        const details = await info(s, i);
        details.lines.forEach((l, line) => { if (matches.length < 50 && l.text.toLowerCase().includes(wanted)) matches.push({ page: i + 1, line, text: l.text }); });
      }
      return { data: { matches, searchedPages: last, note: matches.length ? undefined : 'No matches. Scanned pages may need OCR first.' } };
    }, ['id', 'text']],
    ['pdf_page_image', 'Look at a page as an image, for layout, pictures or scanned pages without text.', { id, page }, async args => {
      const s = session(args.id), index = pageIndex(s, args.page);
      const rendered = await documents.request(s.id, 'render', { page: index, scale: 1.25 });
      return { data: { page: args.page, width: rendered.width, height: rendered.height }, image: Buffer.from(rendered.png) };
    }, ['id', 'page']],
    ['pdf_edit_text', 'Change text on one line of a page. With find, only that text is replaced by text, the rest of the line stays (find "Novmber", text "November"). With line alone, the whole line is replaced by text; line numbers count from 0 exactly as pdf_read_page and pdf_find show them. The new text must fit the line\'s width. Fonts: Helvetica, Times or Courier variants.', {
      id, page, find: { type: 'string', minLength: 1, maxLength: 500 }, line: { type: 'integer', minimum: 0, maximum: 2500 }, text: { type: 'string', maxLength: 2000 },
      font: { type: 'string', enum: FONTS }, size: { type: 'number', minimum: 6, maximum: 96 }
    }, async args => {
      const s = session(args.id), index = pageIndex(s, args.page), details = await info(s, index);
      // Models often count lines from 1; text that is on the line says which one is meant. Both given must agree.
      const holding = args.find == null ? [] : details.lines.flatMap((l, i) => l.text.toLowerCase().includes(args.find.toLowerCase()) ? [i] : []);
      if (args.find != null && !holding.length) throw Error('"' + args.find + '" is not on page ' + args.page + '. Use pdf_find or pdf_read_page first.');
      if (args.line == null && args.find == null) throw Error('Say which line to replace: find (text on that line) or line (as numbered by pdf_read_page, from 0).');
      if (args.line == null && holding.length > 1) throw Error('"' + args.find + '" is on lines ' + holding.join(', ') + ' of page ' + args.page + '. Add line to choose one.');
      if (args.line != null && args.find != null && !holding.includes(args.line))
        throw Error('Line ' + args.line + ' does not contain "' + args.find + '"; it is "' + (details.lines[args.line]?.text ?? '(no such line)') + '". "' + args.find + '" is on line ' + holding.join(', ') + ' (lines count from 0). Nothing was changed.');
      args = { ...args, line: args.line ?? holding[0] };
      const found = details.lines[args.line];
      if (!found) throw Error('Line ' + args.line + ' is not on page ' + args.page + '. Use pdf_read_page first.');
      // find replaces only the text it names, like md_replace; the rest of the line is kept.
      if (args.find != null) {
        const at = found.text.toLowerCase().indexOf(args.find.toLowerCase());
        args = { ...args, text: found.text.slice(0, at) + args.text + found.text.slice(at + args.find.length) };
      }
      const edit = size => mutate(s, { type: 'replace-text', page: index, line: args.line, original: found.text, text: args.text, ...(args.font ? { font: args.font } : {}), ...(size ? { size } : {}) }, 'Edited text on page ' + args.page);
      let size = args.size;
      try { await edit(size); } catch (error) {
        // A slightly longer revision is retried once at the smaller size that fits the original line's width.
        if (args.size || !/does not fit/.test(error.message) || !args.text.length) throw error;
        size = Math.max(6, Math.floor((found.size || 12) * found.text.length / args.text.length * 0.95 * 10) / 10);
        await edit(size);
      }
      return { data: { page: args.page, line: args.line, before: found.text, after: args.text, ...(size && !args.size ? { fontSize: size, note: 'Reduced the font size to fit the line. Not saved yet.' } : { note: 'Not saved yet. Use pdf_save or pdf_export to keep it.' }) } };
    }, ['id', 'page', 'text'], true],
    ['pdf_annotate', 'Add a comment, highlight, underline, strikeout, text box, rectangle, circle or line. Say where with line (from pdf_read_page), text on the page, or rect.', {
      id, page, kind: { type: 'string', enum: Object.keys(KINDS) },
      line: { type: 'integer', minimum: 0, maximum: 2500 }, text: { type: 'string', minLength: 1, maxLength: 300, description: 'Text on the page to mark.' }, rect,
      contents: { type: 'string', maxLength: 5000, description: 'Comment or text box wording.' },
      color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description: 'Optional hex color such as #ffdd00 or #2266dd.' }
    }, async args => {
      const s = session(args.id), index = pageIndex(s, args.page), details = await info(s, index);
      let area = locate(details, args, !['comment', 'text_box'].includes(args.kind));
      const [, , width] = details.bounds;
      if (!area) area = [36, 36, args.kind === 'text_box' ? Math.min(width - 36, 300) : 60, args.kind === 'text_box' ? 80 : 60];
      if (args.kind === 'comment') area = [area[2], area[1], area[2] + 20, area[1] + 20];
      if (['comment', 'text_box'].includes(args.kind) && !args.contents) throw Error('Give contents for a ' + args.kind.replace('_', ' ') + '.');
      await mutate(s, { type: 'annotate', page: index, kind: KINDS[args.kind], rect: area, contents: args.contents, ...(args.color ? { color: args.color } : {}), author: 'Nebula agent' }, 'Added ' + args.kind.replace('_', ' ') + ' on page ' + args.page);
      return { data: { page: args.page, kind: args.kind, rect: round(area), note: 'Not saved yet.' } };
    }, ['id', 'page', 'kind'], true],
    ['pdf_fill_form', 'Fill a form field on a page, by its name or index from pdf_read_page.', {
      id, page, field: { type: 'string', minLength: 1, maxLength: 200, description: 'Field name or index.' }, value: { type: 'string', maxLength: 5000 }
    }, async args => {
      const s = session(args.id), index = pageIndex(s, args.page), details = await info(s, index);
      const field = details.fields.find(f => f.name === args.field) ?? details.fields[Number(args.field)];
      if (!field) throw Error('Field "' + args.field + '" is not on page ' + args.page + '. Use pdf_read_page to list fields.');
      if (field.readonly) throw Error('That field is read-only.');
      await mutate(s, { type: 'field', page: index, index: field.index, value: args.value }, 'Filled ' + (field.name || 'a field') + ' on page ' + args.page);
      return { data: { page: args.page, field: field.name, value: args.value, note: 'Not saved yet.' } };
    }, ['id', 'page', 'field', 'value'], true],
    ['pdf_pages', 'Change pages: insert a blank page after a page, rotate (-90, 90, or 180 degrees), duplicate, move or delete one. Deleting asks the user first.', {
      id, operation: { type: 'string', enum: ['insert_blank', 'rotate', 'duplicate', 'move', 'delete'] }, page,
      to: { ...page, description: 'For move: the page number it should become.' },
      degrees: { type: 'integer', enum: [-90, 90, 180], description: 'For rotate: clockwise degrees (-90, 90, or 180). Defaults to 90.' }
    }, async args => {
      const s = session(args.id), index = pageIndex(s, args.page);
      if (args.operation === 'delete') {
        if (s.pages < 2) throw Error('A PDF needs at least one page.');
        await ask('Delete page ' + args.page + ' of ' + s.name + '?', 'The page is removed from the open document. Undo can restore it until you close the PDF; the file on disk changes only when saved.');
        await mutate(s, { type: 'delete-page', page: index }, 'Deleted page ' + args.page);
      } else if (args.operation === 'move') {
        const target = pageIndex(s, args.to ?? 0), order = [...Array(s.pages).keys()];
        order.splice(index, 1); order.splice(target, 0, index);
        await mutate(s, { type: 'reorder', order, page: target }, 'Moved page ' + args.page + ' to ' + args.to);
      } else if (args.operation === 'insert_blank') await mutate(s, { type: 'blank-page', at: index + 1 }, 'Inserted a blank page after page ' + args.page);
      else if (args.operation === 'rotate') await mutate(s, { type: 'rotate', page: index, degrees: args.degrees ?? 90 }, 'Rotated page ' + args.page);
      else await mutate(s, { type: 'duplicate-page', page: index }, 'Duplicated page ' + args.page);
      return { data: { operation: args.operation, pages: session(args.id).pages, note: 'Not saved yet.' } };
    }, ['id', 'operation', 'page'], true],
    ['pdf_ocr', 'Run offline local English OCR on a scanned PDF page to add a searchable text layer while keeping original page pixels.', { id, page }, async args => {
      const s = session(args.id), index = pageIndex(s, args.page);
      await documents.action({ id: s.id, action: 'ocr', value: { page: index }, revision: s.revision }, 'pc');
      show(s, index, 'Ran OCR on page ' + args.page);
      return { data: { page: args.page, note: 'OCR complete. Not saved yet.' } };
    }, ['id', 'page'], true],
    ['pdf_metadata', 'Update PDF document properties (Title, Author, Subject, Keywords).', {
      id,
      title: { type: 'string', maxLength: 300 },
      author: { type: 'string', maxLength: 300 },
      subject: { type: 'string', maxLength: 500 },
      keywords: { type: 'string', maxLength: 500 }
    }, async args => {
      const s = session(args.id);
      await mutate(s, {
        type: 'metadata',
        ...(args.title !== undefined ? { Title: args.title } : {}),
        ...(args.author !== undefined ? { Author: args.author } : {}),
        ...(args.subject !== undefined ? { Subject: args.subject } : {}),
        ...(args.keywords !== undefined ? { Keywords: args.keywords } : {})
      }, 'Updated PDF properties');
      return { data: { updated: true, note: 'Not saved yet.' } };
    }, ['id'], true],
    ['pdf_create_field', 'Create a new fillable AcroForm field (text, checkbox, or choice dropdown) on a page.', {
      id, page, rect, name: { type: 'string', minLength: 1, maxLength: 120 },
      kind: { type: 'string', enum: ['text', 'checkbox', 'choice'] },
      options: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 120 }, maxItems: 50 }
    }, async args => {
      const s = session(args.id), index = pageIndex(s, args.page);
      await mutate(s, { type: 'create-field', page: index, rect: args.rect, name: args.name, kind: args.kind, ...(args.options ? { options: args.options } : {}) }, 'Added ' + args.kind + ' field "' + args.name + '"');
      return { data: { page: args.page, name: args.name, kind: args.kind, note: 'Not saved yet.' } };
    }, ['id', 'page', 'rect', 'name', 'kind'], true],
    ['pdf_marks', 'Add a header, footer or watermark to every page. {page} and {pages} become the page number and count.', {
      id, position: { type: 'string', enum: ['header', 'footer', 'watermark'] }, text: { type: 'string', minLength: 1, maxLength: 160 }
    }, async args => {
      const s = session(args.id);
      await mutate(s, { type: 'page-mark', position: args.position, text: args.text }, 'Added a ' + args.position);
      return { data: { position: args.position, text: args.text, note: 'Not saved yet.' } };
    }, ['id', 'position', 'text'], true],
    ['pdf_redact', 'Permanently black out an area: its text, images and comments are removed from the page. Asks the user first. Say where with line, text or rect.', {
      id, page, line: { type: 'integer', minimum: 0, maximum: 2500 }, text: { type: 'string', minLength: 1, maxLength: 300 }, rect
    }, async args => {
      const s = session(args.id), index = pageIndex(s, args.page), details = await info(s, index), area = locate(details, args, true);
      const covered = details.lines.filter(l => l.rect[0] < area[2] && l.rect[2] > area[0] && l.rect[1] < area[3] && l.rect[3] > area[1]).map(l => l.text).join(' / ').slice(0, 300);
      await ask('Redact on page ' + args.page + ' of ' + s.name + '?', 'This removes the content under the box' + (covered ? ': "' + covered + '"' : '') + '. Undo works until the PDF is closed; once saved, the file no longer contains it.');
      await mutate(s, { type: 'redact', page: index, rect: area }, 'Redacted on page ' + args.page);
      return { data: { page: args.page, rect: round(area), note: 'Not saved yet.' } };
    }, ['id', 'page'], true],
    ['pdf_undo', 'Undo (or redo) the last edit to a PDF.', { id, redo: { type: 'boolean' } }, async args => {
      const s = session(args.id), action = args.redo ? 'redo' : 'undo';
      if (!(args.redo ? s.redo : s.undo)) throw Error('Nothing to ' + action + '.');
      await documents.action({ id: s.id, action, revision: s.revision }, 'pc');
      show(s, null, args.redo ? 'Redo' : 'Undo');
      return { data: { done: action, pages: session(args.id).pages } };
    }, ['id'], true],
    ['pdf_save', 'Save a PDF over its original file. Always asks the user first. For a new or uploaded PDF, use pdf_export with format pdf instead.', {
      id,
      password: { type: 'string', minLength: 1, maxLength: 127, description: 'Optional AES-256 encryption password for the saved PDF.' }
    }, async args => {
      const s = session(args.id);
      if (!s.source || s.immutable) throw Error('This PDF has no file of its own to save over. Use pdf_export with format pdf to save a copy in the Files folder.');
      if (!s.dirty && !args.password) return { data: { saved: false, note: 'There are no unsaved edits.' } };
      await ask(
        'Save over ' + s.name + '?',
        (args.password ? 'Writes a password-protected copy over ' : 'Writes the edits to ') +
        (where(s) || s.name) + ', replacing the file\'s current contents. Undo still works while the PDF stays open.'
      );
      const result = await documents.save(s.id, args.password ? { password: args.password } : {});
      show(s, null, 'Saved ' + s.name);
      return { savedPath:s.source, data: { saved: true, file: where(s), ...(args.password ? { passwordProtected: true } : {}), result: result?.name } };
    }, ['id'], true],
    ['pdf_export', 'Save a copy as a new file in the Files folder, without changing the original: the edited PDF, its text, Word text, or one page as PNG.', {
      id, format: { type: 'string', enum: ['pdf', 'txt', 'docx', 'png'] }, page: { ...page, description: 'For png: which page.' },
      password: { type: 'string', minLength: 1, maxLength: 127, description: 'Optional AES-256 encryption password (supported for format "pdf" only).' }
    }, async args => {
      const s = session(args.id);
      if (args.password && args.format !== 'pdf') {
        throw Error('Password protection is only supported for PDF exports, not ' + args.format + '.');
      }
      const result = args.format === 'pdf'
        ? await documents.export(s.id, args.password ? { password: args.password } : {})
        : await documents.exportFormat(s.id, { format: args.format, page: args.format === 'png' ? pageIndex(s, args.page ?? 1) : 0 });
      const path = result?.ref?.id ? documents.output(result.ref.id) : null;
      return { savedPath:path, data: { saved: result.name, file: path && filesRoot ? relative(resolve(filesRoot), path) : result.name, folder: 'Files', ...(args.password ? { passwordProtected: true } : {}) } };
    }, ['id', 'format'], true],
    ['pdf_close', 'Close a PDF tab. If it has unsaved edits, save or export first, or set discard to true (asks the user).', { id, discard: { type: 'boolean' } }, async args => {
      const s = session(args.id);
      if (s.dirty && !args.discard) throw Error(s.name + ' has unsaved edits. Save it with pdf_save, export a copy, or close with discard true.');
      if (s.dirty) await ask('Close ' + s.name + ' without saving?', 'Its unsaved edits and their recovery copy are discarded.');
      await documents.action({ id: s.id, action: 'close', value: { discard: true } }, 'pc');
      return { data: { closed: s.name } };
    }, ['id'], true]
  ];
  return definitions.filter(([, , , , , edits]) => !(planOnly && edits)).map(([name, description, properties, run, required = Object.keys(properties).filter(k => k === 'id'), edits = false]) => ({
    risk: 'read',
    definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } },
    run: args => serial(() => run(args ?? {}))
  }));
}

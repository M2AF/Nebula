// Gemma's hands in Margin, the Markdown editor: list, open, read, edit, save and close Markdown tabs the user sees.
// Edits change the open tab like typing would and stay unsaved, so they run without a prompt; saving over a file and
// closing a tab with unsaved changes always ask the user first. A new copy in the Files folder never overwrites a file.
// Files are opened only from the chat's folder or the app's Files folder.
//
// `editor(op, args)` reaches the Margin frame in the window; `documents` is the main process MarginDocuments.
// Edit tools are marked risk 'read' so the agent does not show an approval card for every unsaved edit; they are left
// out in plan mode, and every call here runs one at a time.
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isProtected } from './pc-files.mjs';

const MARKDOWN = /\.(md|markdown|mdown|mkd)$/i;
const SKIP = new Set(['node_modules', '.git', 'dist', '.package-stage', '$RECYCLE.BIN']);
const tab = { type: 'string', minLength: 1, maxLength: 40, description: 'Tab id from md_list or md_open. Leave out for the tab the user is looking at.' };
const body = { type: 'string', maxLength: 5 * 1024 * 1024 };
const inside = (root, path) => { const r = relative(root, path); return r === '' || (!!r && !r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r)); };

// A short summary for the approval card: how many lines the save adds and removes compared with the file on disk.
export function lineChanges(before, after) {
  const counts = new Map();
  for (const line of before.split('\n')) counts.set(line, (counts.get(line) || 0) + 1);
  let added = 0;
  for (const line of after.split('\n')) { const n = counts.get(line); if (n) counts.set(line, n - 1); else added++; }
  let removed = 0; for (const n of counts.values()) removed += n;
  return { added, removed };
}

export function markdownAgentTools({ documents, editor, folder = '', filesRoot = '', approve, planOnly = false, allowPcFiles = false }) {
  const roots = () => [folder, filesRoot].filter(Boolean).map(r => resolve(r));
  let queue = Promise.resolve();
  const serial = fn => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };
  const where = path => { if (!path) return null; for (const root of roots()) if (inside(root, path)) return relative(root, path) || basename(path); return path; };
  const shown = t => t && ({ ...t, file: where(t.file) });
  const ask = async (title, detail) => {
    const allowed = await approve({ name: 'markdown_change', args: {}, risk: 'write', title, detail, undoable: false, alwaysAsk: true });
    if (!allowed) throw Error('The user declined this. Do not retry it; ask the user how to proceed.');
  };
  async function allowedPath(path) {
    const bases = roots();
    if (!bases.length) throw Error('No folder is open in this chat. Ask the user to open the file in Margin or choose a folder.');
    const candidates = isAbsolute(path) ? [resolve(path)] : bases.map(root => resolve(root, path));
    for (const candidate of candidates) {
      let real;
      try { real = await realpath(candidate); } catch { continue; }
      if (!MARKDOWN.test(real)) throw Error('Choose a Markdown file (.md, .markdown, .mdown or .mkd).');
      for (const root of bases) { let realRoot = root; try { realRoot = await realpath(root); } catch {} if (inside(realRoot, real)) return real; }
      if (allowPcFiles && isAbsolute(path) && approve) {
        if (isProtected(real)) throw Error('Refusing to open a protected secret file.');
        await ask('Open ' + basename(real) + ' in Margin Markdown?', 'Allow the assistant to open this PC file in Margin Markdown for viewing:\n' + real);
        return real;
      }
      throw Error('That file is outside this chat\'s folder and the Files folder. Ask the user to open it in Margin.');
    }
    throw Error('Markdown file not found: ' + path + '. Use md_list to see available files.');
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
        else if (entry.isFile() && MARKDOWN.test(entry.name)) { const info = await stat(path).catch(() => null); found.push({ file: relative(root, path), sizeKB: info ? Math.round(info.size / 1024) : null }); }
      }
    };
    for (const root of roots()) await walk(root, root, 0);
    return found;
  }

  const definitions = [
    ['md_list', 'List the Markdown tabs open in Margin (with their tab ids and unsaved state) and the Markdown files in this chat\'s folder and the Files folder.', {}, async () => {
      const open = (await editor('list')).tabs.map(shown);
      return { data: { open, files: await listFiles() } };
    }],
    ['md_open', 'Open a Markdown file from this chat\'s folder or the Files folder in a Margin tab, where the user can read it. A file that is already open switches to its tab.', {
      path: { type: 'string', minLength: 1, maxLength: 1000, description: 'File path, relative to the chat folder or absolute inside it.' }
    }, async ({ path }) => {
      const doc = await documents.read(await allowedPath(path));
      return { data: { opened: shown(await editor('open', { document: doc })) } };
    }, ['path']],
    ['md_read', 'Read the Markdown text of an open Margin tab, including edits that are not saved yet.', {
      tab, from_line: { type: 'integer', minimum: 1, description: 'First line to return (default 1).' }, lines: { type: 'integer', minimum: 1, maximum: 2000, description: 'How many lines (default 400).' }
    }, async args => ({ data: shown(await editor('read', { tab: args.tab, from: args.from_line, lines: args.lines })) })],
    ['md_new', 'Open a new unsaved Markdown tab in Margin, for example to show the user a draft or preview. Save it with md_save_copy.', {
      name: { type: 'string', minLength: 1, maxLength: 200, description: 'File name, such as notes.md.' }, text: { ...body, description: 'Markdown text.' }
    }, async args => ({ data: { opened: shown(await editor('new', { name: args.name, text: args.text ?? '' })) } }), [], true],
    ['md_replace', 'Replace exact text in a Margin tab. The text must appear once unless all is true. The change is not saved to disk until md_save.', {
      tab, find: { ...body, minLength: 1, description: 'Exact text to replace, copied from md_read.' }, replace: { ...body, description: 'Replacement text.' }, all: { type: 'boolean', description: 'Replace every match.' }
    }, async args => ({ data: { edited: shown(await editor('replace', args)) } }), ['find', 'replace'], true],
    ['md_insert', 'Insert Markdown text in a Margin tab: after exact text, before a line number, or at the end. Not saved to disk until md_save.', {
      tab, text: { ...body, minLength: 1 }, after: { ...body, minLength: 1, description: 'Insert right after this exact text.' }, line: { type: 'integer', minimum: 1, description: 'Insert before this line (one past the last line appends).' }
    }, async args => ({ data: { edited: shown(await editor('insert', args)) } }), ['text'], true],
    ['md_rewrite', 'Replace the whole text of a Margin tab. Prefer md_replace for small changes. Not saved to disk until md_save.', {
      tab, text: body
    }, async args => ({ data: { edited: shown(await editor('rewrite', args)) } }), ['text'], true],
    ['md_save', 'Save a Margin tab over the file it was opened from. The user is always asked first. Fails if the file changed outside Nebula; then use md_save_copy.', { tab }, async args => {
      const current = await editor('text', { tab: args.tab });
      if (!current.docId) throw Error(current.name + ' has no file to save over (it is new, or was restored after a restart). Use md_save_copy, or ask the user to save it.');
      if (!await documents.unchanged(current.docId)) throw Error(current.name + ' changed outside Nebula since it was opened, or was moved. Use md_save_copy to keep both versions, and tell the user.');
      let detail = 'File: ' + current.file;
      try { const { added, removed } = lineChanges(await readFile(current.file, 'utf8'), current.text); detail += '\n' + added + ' line' + (added === 1 ? '' : 's') + ' added, ' + removed + ' removed.'; } catch {}
      await ask('Save over ' + current.name + '?', detail);
      const saved = await documents.save({ id: current.docId, text: current.text });
      await editor('saved', { tab: current.tab, doc: saved, text: current.text });
      return { savedPath:saved.path, savedText:current.text, data: { saved: true, file: where(saved.path) } };
    }, [], true],
    ['md_save_copy', 'Save a Margin tab as a new Markdown file in the Files folder (never overwrites a file). The tab then belongs to the new file.', {
      tab, name: { type: 'string', minLength: 1, maxLength: 200, description: 'File name for the copy (default: the tab name).' }
    }, async args => {
      const current = await editor('text', { tab: args.tab });
      const saved = await documents.saveCopy({ name: args.name || current.name, text: current.text });
      await editor('saved', { tab: current.tab, doc: saved, text: current.text });
      return { savedPath:saved.path, savedText:current.text, data: { saved: saved.name, file: where(saved.path), folder: 'Files' } };
    }, [], true],
    ['md_close', 'Close a Margin tab. If it has unsaved changes, save first or set discard to true (asks the user).', { tab, discard: { type: 'boolean' } }, async args => {
      const current = await editor('text', { tab: args.tab });
      if (current.unsaved && !args.discard) throw Error(current.name + ' has unsaved changes. Save it with md_save or md_save_copy, or close with discard true.');
      if (current.unsaved) await ask('Close ' + current.name + ' without saving?', 'Its unsaved changes are discarded.');
      const result = await editor('close', { tab: current.tab, discard: true });
      return { data: { closed: result.closed, open: result.tabs.map(shown) } };
    }, [], true]
  ];
  return definitions.filter(([, , , , , edits]) => !(planOnly && edits)).map(([name, description, properties, run, required = [], edits = false]) => ({
    risk: 'read',
    definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } },
    run: args => serial(() => run(args ?? {}))
  }));
}

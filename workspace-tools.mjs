import { mkdir, open, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { readWorkspaceImage } from './workspace-image.mjs';
import { checkpointFileEffect } from './effect-intent.mjs';
import { gitignore, globToRegExp, isProtected, isSecretContent, redact } from './pc-files.mjs';

const execFileAsync = promisify(execFile);

const secretRefusal = 'This file may hold secrets (keys, passwords or credentials), so it is not read into the chat. Ask the user to check it themselves.';

const pathProperty = { path: { type: 'string', minLength: 1, maxLength: 500 } };

function tool(name, description, properties, required = Object.keys(properties)) {
  return {
    type: 'function', function: { name, description, parameters: {
      type: 'object', properties, required, additionalProperties: false
    } }
  };
}

export const workspaceTools = [
  tool('workspace_view_image', 'View a PNG or JPEG image in the chosen workspace and report its dimensions. Returns the pixels for reference analysis or output review. Maximum 12 MiB and 16 megapixels; paths are relative to the workspace.', pathProperty),
  tool('workspace_list', 'List files and directories in the chosen workspace. Use "." for its root.', pathProperty),
  tool('workspace_glob', 'Find workspace files matching a glob pattern (for example "**/*.test.mjs" or "src/*.ts"). Respects .gitignore.', {
    pattern: { type: 'string', minLength: 1, maxLength: 300 },
    path: { type: 'string', minLength: 1, maxLength: 500 }
  }, ['pattern']),
  tool('workspace_read', 'Read text from a workspace file, starting at the given line (1-based).', {
    ...pathProperty, line: { type: 'integer', minimum: 1, maximum: 100000 }
  }),
  tool('workspace_search', 'Search workspace text files for a regular expression (case-insensitive). Returns file, line number, and matching text. Use path "." to search everything.', {
    ...pathProperty, pattern: { type: 'string', minLength: 1, maxLength: 300 }
  })
];

export const workspaceWriteTools = [
  tool('workspace_write', 'Create a new file or replace a whole file in the workspace with the given content. Prefer workspace_edit for changes to existing files.', {
    ...pathProperty, content: { type: 'string', maxLength: 400000 }
  }),
  tool('workspace_edit', 'Replace exact text in an existing workspace file. old_text must match the file exactly, including whitespace, and be unique unless replace_all is true. Read the file first.', {
    ...pathProperty,
    old_text: { type: 'string', minLength: 1, maxLength: 100000 },
    new_text: { type: 'string', maxLength: 100000 },
    replace_all: { type: 'boolean' }
  }, ['path', 'old_text', 'new_text']),
  tool('workspace_patch', 'Apply several exact text edits to one existing workspace file in order. All edits are checked before saving; if any fails, nothing is written.', {
    ...pathProperty,
    edits: {
      type: 'array',
      minItems: 1,
      maxItems: 30,
      items: {
        type: 'object',
        properties: {
          old_text: { type: 'string', minLength: 1, maxLength: 100000 },
          new_text: { type: 'string', maxLength: 100000 },
          replace_all: { type: 'boolean' }
        },
        required: ['old_text', 'new_text'],
        additionalProperties: false
      }
    }
  }, ['path', 'edits']),
  tool('workspace_delete', 'Delete one file inside the workspace.', pathProperty),
  tool('workspace_rename', 'Move or rename one file inside the workspace. The destination must not already exist.', {
    from: { type: 'string', minLength: 1, maxLength: 500 },
    to: { type: 'string', minLength: 1, maxLength: 500 }
  })
];

const skipped = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '__pycache__', '.venv']);

function inside(root, file) {
  const path = relative(root, file);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

/** The refusal for a path outside the workspace, saying what to do instead so the model does not route around it. */
function outsideWorkspace(base) {
  return new Error('Path is outside the workspace (' + base + '). Workspace tools only work inside it. To read elsewhere, use pc_read or pc_list when available. ' +
    'To create or change files in another folder, ask the user to choose that folder with Choose folder; do not use shell_run or any other tool to write there.');
}

async function resolveExisting(root, path) {
  const base = await realpath(root);
  if (isAbsolute(path)) {
    // The workspace as given or with links resolved: an absolute path inside either gets its relative form suggested.
    const within = [resolve(root), base].find(folder => inside(folder, resolve(path)));
    if (!within) throw outsideWorkspace(base);
    const relativePath = relative(within, resolve(path)).split(sep).join('/');
    throw new Error('Use a path relative to the workspace' + (relativePath ? ': "' + relativePath + '".' : ', such as ".".'));
  }
  if (path.includes(':')) throw new Error('Use a path relative to the workspace.');
  const requested = resolve(base, path);
  if (!inside(base, requested)) throw outsideWorkspace(base);
  return { base, requested };
}

/** Resolve a path that may not exist yet; its nearest existing ancestor must stay inside the workspace. */
async function resolveWritable(root, path) {
  const { base, requested } = await resolveExisting(root, path);
  let probe = requested;
  for (;;) {
    try {
      const real = await realpath(probe);
      if (!inside(base, real) && real !== base) throw new Error('Path resolves outside the workspace.');
      if (probe === requested) {
        const info = await stat(real);
        if (!info.isFile()) throw new Error('Path is a directory.');
        if (info.nlink > 1) throw new Error('This file has multiple hard links. Editing it could change a file outside the workspace; copy it to a separate file first.');
      }
      return probe === requested ? real : requested;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(probe);
      if (parent === probe) throw new Error('Path is outside the workspace.');
      probe = parent;
    }
  }
}

export async function readBackWorkspace(root, path) {
  return readText(await resolveWritable(root, path));
}

/** Whether a workspace file exists now, and when it last changed. Throws for paths outside the workspace. */
export async function statWorkspace(root, path) {
  const file = await resolveWritable(root, path);
  try {
    const info = await stat(file);
    return info.isFile() ? { exists: true, mtimeMs: info.mtimeMs, size: info.size } : { exists: false };
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false };
    throw error;
  }
}

async function readText(file) {
  const info = await stat(file);
  if (!info.isFile() || info.size > 1048576) throw new Error('Choose a text file no larger than 1 MiB.');
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (buffer.subarray(0, bytesRead).includes(0)) throw new Error('File is binary.');
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally { await handle.close(); }
}

/** Files under directory, skipping dependency and build folders and what the workspace's .gitignore ignores. */
async function* walk(directory, depth = 0, ignored = () => false, base = directory) {
  if (depth > 12) return;
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (skipped.has(entry.name)) continue;
    const full = join(directory, entry.name);
    if (ignored(relative(base, full).split(sep).join('/'), entry.isDirectory())) continue;
    if (entry.isDirectory()) yield* walk(full, depth + 1, ignored, base);
    else if (entry.isFile()) yield full;
  }
}

function compilePattern(pattern) {
  try { return new RegExp(pattern, 'i'); }
  catch { return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
}

/**
 * What workspace_edit should replace. Small models often copy text with LF where the file has CRLF, or drop trailing
 * spaces. Exact text wins; then the same text in the file's own line endings (and new_text gets them too, so the
 * file stays consistent); then whole lines that match apart from trailing spaces, when exactly one place does.
 * @param {string} previous @param {string} oldText @param {string} newText
 * @returns {{old: string, new: string}}
 */
export function matchEdit(previous, oldText, newText) {
  if (!oldText || previous.includes(oldText)) return { old: oldText, new: newText };
  const eol = previous.includes('\r\n') ? '\r\n' : '\n';
  const old = oldText.replace(/\r?\n/g, eol);
  const replacement = newText.replace(/\r?\n/g, eol);
  if (previous.includes(old)) return { old, new: replacement };
  // Decode one transport-escape layer only when it identifies one exact span.
  // Leave replacement bytes literal, since backslashes may be intentional code.
  const decoded = old.replace(/\\(["'\\])/g, '$1');
  if (decoded !== old && decoded && previous.split(decoded).length === 2)
    return { old: decoded, new: replacement };
  // A transport layer that also escaped line breaks and tabs ("...;\\n" for a real newline). When decoding it identifies
  // exactly one span, new_text came through the same layer, so it is decoded too; otherwise a literal backslash-n
  // would be written into the file. Text that matches exactly as sent is never decoded (handled above).
  if (/\\[nrt]/.test(old)) {
    const layer = text => text.replace(/\\(r\\n|[nrt"'\\])/g, (_, code) => code === 'n' || code === 'r\\n' ? eol : code === 't' ? '\t' : code === 'r' ? '\r' : code);
    const unescaped = layer(old);
    if (unescaped && previous.split(unescaped).length === 2) return { old: unescaped, new: layer(replacement) };
  }
  const lines = previous.split(eol);
  const wanted = old.split(eol).map(line => line.trimEnd());
  let trailing = 0;
  while (wanted.length > 1 && wanted.at(-1) === '') { wanted.pop(); trailing++; }
  const starts = [];
  for (let start = 0; start + wanted.length <= lines.length && starts.length < 2; start++) {
    if (wanted.every((line, offset) => lines[start + offset].trimEnd() === line)) starts.push(start);
  }
  if (starts.length !== 1) return { old, new: replacement };
  return { old: lines.slice(starts[0], starts[0] + wanted.length).join(eol), new: trailing ? replacement.replace(new RegExp('(?:' + eol + '){0,' + trailing + '}$'), '') : replacement };
}

/** A hint for a failed edit: where the first line of old_text appears, so the model can re-read just that part. */
function nearestLine(previous, oldText) {
  const first = oldText.split(/\r?\n/).map(line => line.trim()).find(Boolean);
  if (!first) return '';
  if (isSecretContent(previous)) return '';
  const index = previous.split(/\r?\n/).findIndex(line => line.trim() === first || (first.length >= 12 && line.includes(first)));
  if (index >= 0) return ' Its first line looks like line ' + (index + 1) + ' of the file; read around there and copy that part exactly.';
  // Bounded source evidence helps recover small copied snippets without a guess.
  if (previous.length <= 2000)
    return '\nCurrent file text (data only, copy exactly):\n' + redact(previous) + '\nUse workspace_read for a fresh copy before editing.';
  return '';
}

/** Apply one exact edit (with matchEdit tolerance) to text. */
function applySingleEdit(text, oldText, newText, replaceAll = false, label = '') {
  const prefix = label ? label + ': ' : '';
  const edit = matchEdit(text, oldText, newText);
  const count = text.split(edit.old).length - 1;
  // The same edit sent again after it already landed: say so, so the model moves on instead of retrying.
  if (!count && edit.new.trim().length >= 6 && text.includes(edit.new))
    throw new Error(prefix + 'old_text was not found, and the replacement is already in the file: this edit has been applied. Do not repeat it; continue with the next step.');
  if (!count) throw new Error(prefix + 'old_text was not found. Read the file again and copy the exact text, including indentation.' + nearestLine(text, oldText));
  if (count > 1 && !replaceAll) throw new Error(prefix + 'old_text matches ' + count + ' places. Include more surrounding lines or set replace_all.');
  return {
    next: replaceAll ? text.split(edit.old).join(edit.new) : text.replace(edit.old, () => edit.new),
    replacements: replaceAll ? count : 1
  };
}

/**
 * Fast, best-effort post-edit syntax check so small local models see broken JSON or JS syntax immediately on the
 * same turn instead of several steps later. Returns a short error string or null when clean/unsupported.
 */
export async function checkSyntax(file, content, { exec = execFileAsync } = {}) {
  const ext = extname(file).toLowerCase();
  if (ext === '.json') {
    try { JSON.parse(content); return null; }
    catch (error) { return String(error.message || error).slice(0, 400); }
  }
  if (ext === '.mjs' || ext === '.js' || ext === '.cjs') {
    try {
      await exec(process.execPath, ['--check', file], {
        timeout: 3000,
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
      });
      return null;
    } catch (error) {
      if (error?.killed) return 'Syntax check timed out after 3s (could not verify syntax).';
      const detail = String(error?.stderr || error?.message || '').trim();
      if (!detail) return 'Syntax check failed to run (could not verify syntax).';
      return detail.split(/\r?\n/).slice(0, 6).join('\n').slice(0, 500);
    }
  }
  return null;
}

/**
 * Run a workspace tool. hooks.beforeWrite(absolutePath, previousContentOrNull) is awaited
 * before any file is modified so callers can checkpoint for undo.
 */
/**
 * Checks that a workspace_edit or workspace_patch applies to the file as it is now, without writing anything, and
 * throws the same error the edit itself would. The agent runs it before asking for approval, so an edit that cannot
 * apply fails at once instead of asking the user to approve it first. The write checks again.
 */
export async function planWorkspaceEdit(root, name, args) {
  if (name !== 'workspace_edit' && name !== 'workspace_patch') return;
  const file = await resolveWritable(root, args.path);
  let previous;
  try { previous = await readText(file); }
  catch (error) { if (error.code === 'ENOENT') throw new Error('File does not exist. Use workspace_write to create it.'); throw error; }
  if (name === 'workspace_edit') { applySingleEdit(previous, args.old_text, args.new_text, args.replace_all); return; }
  let next = previous;
  for (let index = 0; index < args.edits.length; index++)
    next = applySingleEdit(next, args.edits[index].old_text, args.edits[index].new_text, args.edits[index].replace_all, 'Edit #' + (index + 1)).next;
}

/** Missing paths need a new argument, not another identical call. Never auto-correct writes. */
export async function runWorkspace(root, name, args, hooks = {}) {
  try { return await executeWorkspace(root, name, args, hooks); }
  catch (error) {
    if (error.code !== 'ENOENT' || !args.path || name === 'workspace_write') throw error;
    // Resolve and check the parent independently before exposing any names.
    // A link outside the workspace must not turn a failed read into a listing.
    try {
      const { base, requested } = await resolveExisting(root, args.path);
      const parent = await realpath(dirname(requested));
      if (!inside(base, parent) && parent !== base) throw error;
      const ignored = await gitignore(base);
      const entries = (await readdir(parent, { withFileTypes: true }))
        .filter(entry => entry.isFile() && !isProtected(join(parent, entry.name)) &&
          !ignored(relative(base, join(parent, entry.name)).split(sep).join('/'), false))
        .map(entry => entry.name).sort().slice(0, 25);
      if (entries.length) throw Object.assign(new Error('No file exists at ' + JSON.stringify(args.path) +
        '. Do not repeat this path unchanged. Current files in ' +
        JSON.stringify(relative(base, parent).split(sep).join('/') || '.') + ': ' +
        JSON.stringify(entries) + '. Copy the exact filename; a leading "." changes its name.'), { correctedPathHint: true });
    } catch (detail) { if (detail.correctedPathHint) throw detail; }
    throw error;
  }
}

async function executeWorkspace(root, name, args, hooks = {}) {
  if (name === 'workspace_write' || name === 'workspace_edit' || name === 'workspace_patch') {
    const file = await resolveWritable(root, args.path);
    let previous = null;
    try { previous = await readText(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    let next;
    let replacements = 1;
    if (name === 'workspace_write') next = args.content;
    else if (name === 'workspace_edit') {
      if (previous === null) throw new Error('File does not exist. Use workspace_write to create it.');
      ({ next, replacements } = applySingleEdit(previous, args.old_text, args.new_text, args.replace_all));
    } else {
      if (previous === null) throw new Error('File does not exist. Use workspace_write to create it.');
      next = previous;
      replacements = 0;
      for (let index = 0; index < args.edits.length; index++) {
        const hunk = args.edits[index];
        const applied = applySingleEdit(next, hunk.old_text, hunk.new_text, hunk.replace_all, 'Edit #' + (index + 1));
        next = applied.next;
        replacements += applied.replacements;
      }
    }
    await hooks.beforeWrite?.(file, previous);
    await mkdir(dirname(file), { recursive: true });
    await checkpointFileEffect(file, next, { previous });
    await writeFile(file, next, 'utf8');
    hooks.onWritten?.(args.path, next);
    const syntaxError = await checkSyntax(file, next);
    return { data: { path: args.path, status: previous === null ? 'created' : name === 'workspace_write' ? 'replaced' : 'edited',
      replacements, lines: next.split(/\r?\n/).length, ...(syntaxError ? { syntaxError } : {}) } };
  }

  if (name === 'workspace_delete') {
    const { base, requested } = await resolveExisting(root, args.path);
    const file = await realpath(requested);
    if (!inside(base, file) || file === base) throw new Error('Path resolves outside the workspace.');
    if (!(await stat(file)).isFile()) throw new Error('workspace_delete only deletes files, not directories.');
    const previous = await readText(file);
    await hooks.beforeWrite?.(file, previous);
    await unlink(file);
    return { data: { path: args.path, status: 'deleted' } };
  }

  if (name === 'workspace_rename') {
    const { base, requested } = await resolveExisting(root, args.from);
    const source = await realpath(requested);
    if (!inside(base, source) || source === base) throw new Error('Source path resolves outside the workspace.');
    if (!(await stat(source)).isFile()) throw new Error('workspace_rename only moves files, not directories.');
    const destination = await resolveWritable(root, args.to);
    try { await stat(destination); throw new Error('Destination already exists.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const previous = await readText(source);
    await hooks.beforeWrite?.(source, previous);
    await hooks.beforeWrite?.(destination, null);
    await mkdir(dirname(destination), { recursive: true });
    await rename(source, destination);
    return { data: { from: args.from, to: args.to, status: 'renamed' } };
  }

  const targetPath = name === 'workspace_glob' ? (args.path || '.') : args.path;
  const { base, requested } = await resolveExisting(root, targetPath);
  const file = await realpath(requested);
  if (!inside(base, file) && file !== base) throw new Error('Path resolves outside the workspace.');

  if (name === 'workspace_view_image') return readWorkspaceImage(file, args.path);

  if (name === 'workspace_list') {
    const entries = await readdir(file, { withFileTypes: true });
    const ignored = await gitignore(base);
    const listed = entries.filter(entry => !['.git', 'node_modules'].includes(entry.name));
    const visible = listed.filter(entry => !ignored(relative(base, join(file, entry.name)).split(sep).join('/'), entry.isDirectory()))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    return { data: { path: args.path, entries: visible.slice(0, 130).map(entry => ({
      name: entry.name, type: entry.isDirectory() ? 'directory' : entry.isSymbolicLink() ? 'link' : 'file'
    })), truncated: visible.length > 130, ...(listed.length > visible.length ? { hiddenByGitignore: listed.length - visible.length } : {}) } };
  }

  if (name === 'workspace_glob') {
    const expression = globToRegExp(args.pattern);
    const matchPath = String(args.pattern).replace(/\\/g, '/').includes('/');
    const matches = [];
    let scanned = 0;
    const files = (await stat(file)).isFile() ? [file] : walk(file, 0, await gitignore(base), base);
    for await (const candidate of files) {
      if (++scanned > 6000 || matches.length >= 200) break;
      const rel = relative(base, candidate).split(sep).join('/');
      const target = matchPath ? relative(file, candidate).split(sep).join('/') : basename(candidate);
      if (expression.test(target) || (matchPath && expression.test(rel))) matches.push(rel);
    }
    matches.sort((a, b) => a.localeCompare(b));
    return { data: { pattern: args.pattern, path: targetPath, files: matches, truncated: matches.length >= 200 || scanned > 6000 } };
  }

  if (name === 'workspace_search') {
    const expression = compilePattern(args.pattern);
    const matches = [];
    let scanned = 0;
    const files = (await stat(file)).isFile() ? [file] : walk(file, 0, await gitignore(base), base);
    for await (const candidate of files) {
      if (++scanned > 4000 || matches.length >= 80) break;
      // Files that hold secrets are never searched, so their contents can't reach the chat, transcripts or exports.
      if (isProtected(candidate)) continue;
      let text;
      try { text = await readText(candidate); } catch { continue; }
      if (isSecretContent(text)) continue;
      const lines = text.split(/\r?\n/);
      for (let index = 0; index < lines.length && matches.length < 80; index++) {
        if (expression.test(lines[index])) {
          matches.push({ file: relative(base, candidate).split(sep).join('/'), line: index + 1, text: redact(lines[index].trim()).slice(0, 200) });
        }
      }
    }
    return { data: { pattern: args.pattern, matches, truncated: matches.length >= 80 || scanned > 4000 } };
  }

  if (isProtected(file)) throw new Error(secretRefusal);
  const text = await readText(file);
  if (isSecretContent(text)) throw new Error(secretRefusal);
  const lines = text.split(/\r?\n/);
  const start = args.line - 1;
  const excerpt = lines.slice(start, start + 200);
  return { data: { path: args.path, line: args.line, totalLines: lines.length,
    text: redact(excerpt.join('\n')).slice(0, 16000), nextLine: start + excerpt.length < lines.length ? start + excerpt.length + 1 : null } };
}

/** Restore files captured by beforeWrite, newest first. Entries: { path, before } where before null means delete. */
export async function restoreCheckpoints(entries, remove) {
  const restored = [];
  for (const entry of [...entries].reverse()) {
    if (entry.before === null) await remove(entry.path);
    else {
      await mkdir(dirname(entry.path), { recursive: true });
      await writeFile(entry.path, entry.before, 'utf8');
    }
    restored.push(entry.path);
  }
  return restored;
}


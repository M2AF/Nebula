// Built-in Code Explorer backend: safe, project-scoped folder tree, file reading, creating, renaming, deleting, filename search, and saving.
import { lstat, mkdir, open, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { buildSaveDialogFilters, detectLanguage, languageLabel } from './code-languages.mjs';

export { buildSaveDialogFilters, detectLanguage, languageLabel };

export const MAX_CODE_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB text view cap
const MAX_DIR_ENTRIES = 2000;
const MAX_SEARCH_RESULTS = 200;
const MAX_SEARCH_VISITED = 8000;

const INVALID_WIN_CHARS = /[<>:"|?*\x00-\x1f]/;
const RESERVED_WIN_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export const DIMMED_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', 'output', '.next', '.nuxt', '.svelte-kit',
  '__pycache__', '.venv', 'venv', 'target', '.cache', '.turbo', '.parcel-cache', 'coverage'
]);

function inside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

function normalizeRelPath(relPath = '') {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (clean.includes('\0')) throw new Error('Invalid path.');
  if (clean === '.' || clean === '') return '';
  if (clean.split('/').some(part => part === '..')) throw new Error('Path must stay inside the project folder.');
  return clean;
}

function validateNewRelPath(relPath = '') {
  const raw = String(relPath || '').trim();
  if (!raw) throw new Error('Enter a file or folder name.');
  if (isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)) throw new Error('Use a name relative to the project folder.');
  const rel = normalizeRelPath(raw);
  if (!rel) throw new Error('Enter a file or folder name.');
  for (const part of rel.split('/')) {
    if (!part || part === '.' || part === '..') throw new Error('Invalid path segment.');
    if (INVALID_WIN_CHARS.test(part)) throw new Error('Name contains invalid characters (< > : " | ? *).');
    if (/[ .]$/.test(part)) throw new Error('Name cannot end with a space or period.');
    if (RESERVED_WIN_NAMES.test(part)) throw new Error(`"${part}" is a reserved system name.`);
  }
  return rel;
}

async function resolveInsideRoot(rootDir, relPath = '') {
  if (!rootDir || typeof rootDir !== 'string') throw new Error('Choose a project folder first.');
  const base = await realpath(rootDir);
  const rel = normalizeRelPath(relPath);
  const target = rel ? resolve(base, rel) : base;
  if (!inside(base, target)) throw new Error('Path must stay inside the project folder.');
  const real = await realpath(target);
  if (!inside(base, real)) throw new Error('Link points outside the project folder.');
  return { base, target: real, rel: relative(base, real).split(sep).join('/') };
}

async function resolveTargetForCreate(rootDir, relPath = '') {
  if (!rootDir || typeof rootDir !== 'string') throw new Error('Choose a project folder first.');
  const base = await realpath(rootDir);
  const rel = validateNewRelPath(relPath);
  const target = resolve(base, rel);
  if (!inside(base, target) || target === base) throw new Error('Path must stay inside the project folder.');
  // Walk up to the deepest existing ancestor to ensure no symlink escapes the workspace root.
  let probe = dirname(target);
  while (inside(base, probe)) {
    try {
      const realProbe = await realpath(probe);
      if (!inside(base, realProbe)) throw new Error('Link points outside the project folder.');
      break;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      if (probe === base) break;
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
  }
  return { base, target, rel: relative(base, target).split(sep).join('/') };
}

function isBinaryBuffer(buf) {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

async function atomicWriteUtf8(target, serialized) {
  const token = randomBytes(6).toString('hex');
  const tmp = join(dirname(target), `.${basename(target)}.nebula-code-${process.pid}-${token}.tmp`);
  try {
    await writeFile(tmp, serialized, 'utf8');
    await rename(tmp, target);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

function serializeContent(content, eol = 'LF') {
  return eol === 'CRLF' ? content.replace(/\r?\n/g, '\r\n') : content.replace(/\r\n/g, '\n');
}

function countLines(content) {
  return content === '' ? 1 : content.replace(/\r\n/g, '\n').split('\n').length;
}

async function readTextFileMetadata(target, displayPath) {
  const info = await stat(target);
  if (!info.isFile()) throw new Error('Path is not a file.');
  const name = basename(target);
  const ext = extname(name).toLowerCase();
  const language = detectLanguage(name);
  if (info.size > MAX_CODE_FILE_BYTES) {
    return {
      path: displayPath, name, ext, language, languageLabel: languageLabel(language),
      size: info.size, mtimeMs: Math.round(info.mtimeMs), tooLarge: true, binary: false,
      content: '', lineCount: 0, encoding: 'UTF-8', eol: 'LF'
    };
  }
  const fh = await open(target, 'r');
  let buf;
  try {
    buf = await fh.readFile();
  } finally {
    await fh.close();
  }
  if (isBinaryBuffer(buf)) {
    return {
      path: displayPath, name, ext, language, languageLabel: languageLabel(language),
      size: info.size, mtimeMs: Math.round(info.mtimeMs), tooLarge: false, binary: true,
      content: '', lineCount: 0, encoding: 'Binary', eol: ''
    };
  }
  const raw = buf.toString('utf8');
  const eol = raw.includes('\r\n') ? 'CRLF' : 'LF';
  const content = raw.replace(/\r\n/g, '\n');
  const lineCount = content === '' ? 1 : content.split('\n').length;
  return {
    path: displayPath, name, ext, language, languageLabel: languageLabel(language),
    size: info.size, mtimeMs: Math.round(info.mtimeMs), tooLarge: false, binary: false,
    content, lineCount, encoding: 'UTF-8', eol
  };
}

/** Return the normalized relative path if `absPath` sits inside `rootDir`, otherwise null. */
export async function relativePathIfInsideRoot(rootDir, absPath) {
  if (!rootDir || !absPath || !isAbsolute(absPath)) return null;
  try {
    const base = await realpath(rootDir);
    const real = await realpath(absPath);
    if (!inside(base, real) || real === base) return null;
    return relative(base, real).split(sep).join('/');
  } catch {
    return null;
  }
}

/** List direct children of a directory inside `rootDir` (folders first, then files, A–Z). */
export async function listCodeDirectory(rootDir, relDir = '') {
  const { base, target, rel } = await resolveInsideRoot(rootDir, relDir);
  const info = await stat(target);
  if (!info.isDirectory()) throw new Error('Not a folder.');
  const items = await readdir(target, { withFileTypes: true });
  const entries = [];
  for (const item of items) {
    if (entries.length >= MAX_DIR_ENTRIES) break;
    const full = join(target, item.name);
    let kind = item.isDirectory() ? 'dir' : item.isFile() ? 'file' : null;
    if (!kind && item.isSymbolicLink()) {
      try {
        const real = await realpath(full);
        if (!inside(base, real)) continue;
        const s = await stat(real);
        kind = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null;
      } catch { continue; }
    }
    if (!kind) continue;
    const childRel = rel ? `${rel}/${item.name}` : item.name;
    const ext = kind === 'file' ? extname(item.name).toLowerCase() : '';
    entries.push({
      name: item.name,
      path: childRel,
      kind,
      ext,
      language: kind === 'file' ? detectLanguage(item.name) : '',
      dimmed: kind === 'dir' ? DIMMED_DIRS.has(item.name) : false
    });
  }
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  return {
    root: base,
    rootName: basename(base) || base,
    dir: rel,
    truncated: items.length > MAX_DIR_ENTRIES,
    entries
  };
}

/** Read a single text file inside `rootDir` for display/editing in the Code Explorer. */
export async function readCodeFile(rootDir, relPath) {
  if (!relPath || typeof relPath !== 'string') throw new Error('Choose a file to open.');
  const { target, rel } = await resolveInsideRoot(rootDir, relPath);
  return readTextFileMetadata(target, rel);
}

/** Read a single text file at an explicit, user-approved absolute path. */
export async function readCodeFileAtAbsolutePath(absPath) {
  if (!absPath || typeof absPath !== 'string' || !isAbsolute(absPath)) throw new Error('Invalid file path.');
  const target = await realpath(absPath);
  const data = await readTextFileMetadata(target, `external:${target}`);
  return { ...data, externalPath: target };
}

/** Create a new text file inside `rootDir` (creating missing parent folders as needed). */
export async function createCodeFile(rootDir, { path: relPath, content = '', eol = 'LF', overwrite = false } = {}) {
  if (typeof content !== 'string') throw new Error('Invalid file content.');
  if (Buffer.byteLength(content, 'utf8') > MAX_CODE_FILE_BYTES) throw new Error('File exceeds the 2 MiB editor limit.');
  const { target, rel } = await resolveTargetForCreate(rootDir, relPath);
  try {
    const existing = await lstat(target);
    if (existing.isSymbolicLink() || existing.isDirectory()) throw new Error('Cannot overwrite this target.');
    if (!overwrite) throw new Error('A file already exists at that path.');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  await mkdir(dirname(target), { recursive: true });
  const serialized = serializeContent(content, eol);
  await atomicWriteUtf8(target, serialized);
  const updated = await stat(target);
  const name = basename(target);
  const ext = extname(name).toLowerCase();
  const language = detectLanguage(name);
  const normalizedContent = content.replace(/\r\n/g, '\n');
  return {
    path: rel,
    name,
    ext,
    language,
    languageLabel: languageLabel(language),
    size: updated.size,
    mtimeMs: Math.round(updated.mtimeMs),
    lineCount: countLines(normalizedContent),
    encoding: 'UTF-8',
    eol,
    content: normalizedContent,
    binary: false,
    tooLarge: false
  };
}

/** Create a new folder inside `rootDir` (creating missing parent folders as needed). */
export async function createCodeFolder(rootDir, relPath) {
  const { target, rel } = await resolveTargetForCreate(rootDir, relPath);
  try {
    const existing = await lstat(target);
    if (existing.isDirectory()) throw new Error('A folder already exists at that path.');
    throw new Error('A file already exists at that path.');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  await mkdir(target, { recursive: true });
  return { path: rel, name: basename(target) };
}

/** Save text edits back to an existing file inside `rootDir` with conflict check and atomic replace. */
export async function saveCodeFile(rootDir, { path: relPath, content, expectedMtimeMs, eol = 'LF', force = false, createIfMissing = false } = {}) {
  if (!relPath || typeof relPath !== 'string') throw new Error('Choose a file to save.');
  if (typeof content !== 'string') throw new Error('Invalid file content.');
  if (Buffer.byteLength(content, 'utf8') > MAX_CODE_FILE_BYTES) throw new Error('File exceeds the 2 MiB editor limit.');
  let resolved;
  try {
    resolved = await resolveInsideRoot(rootDir, relPath);
  } catch (error) {
    if (createIfMissing && error?.code === 'ENOENT') {
      return createCodeFile(rootDir, { path: relPath, content, eol, overwrite: true });
    }
    throw error;
  }
  const { target, rel } = resolved;
  const info = await lstat(target);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('Cannot save over this target.');
  const currentMtime = Math.round(info.mtimeMs);
  if (!force && Number.isFinite(expectedMtimeMs) && Math.abs(currentMtime - expectedMtimeMs) > 5) {
    throw new Error('This file changed on disk since you opened it. Reload or save again to overwrite.');
  }
  await atomicWriteUtf8(target, serializeContent(content, eol));
  const updated = await stat(target);
  const name = basename(target);
  const ext = extname(name).toLowerCase();
  const language = detectLanguage(name);
  return {
    path: rel,
    name,
    ext,
    language,
    languageLabel: languageLabel(language),
    size: updated.size,
    mtimeMs: Math.round(updated.mtimeMs),
    lineCount: countLines(content),
    encoding: 'UTF-8',
    eol
  };
}

/** Save text content to an explicit, user-approved absolute path (chosen via native Save As / Open dialog). */
export async function saveCodeFileAtAbsolutePath(absPath, { content = '', expectedMtimeMs, eol = 'LF', force = false } = {}) {
  if (!absPath || typeof absPath !== 'string' || !isAbsolute(absPath)) throw new Error('Choose a destination file.');
  if (typeof content !== 'string') throw new Error('Invalid file content.');
  if (Buffer.byteLength(content, 'utf8') > MAX_CODE_FILE_BYTES) throw new Error('File exceeds the 2 MiB editor limit.');
  const target = resolve(absPath);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('Cannot save over this target.');
    const currentMtime = Math.round(info.mtimeMs);
    if (!force && Number.isFinite(expectedMtimeMs) && Math.abs(currentMtime - expectedMtimeMs) > 5) {
      throw new Error('This file changed on disk since you opened it. Reload or save again to overwrite.');
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  await mkdir(dirname(target), { recursive: true });
  await atomicWriteUtf8(target, serializeContent(content, eol));
  const updated = await stat(target);
  const realTarget = await realpath(target).catch(() => target);
  const name = basename(realTarget);
  const ext = extname(name).toLowerCase();
  const language = detectLanguage(name);
  return {
    filePath: realTarget,
    name,
    ext,
    language,
    languageLabel: languageLabel(language),
    size: updated.size,
    mtimeMs: Math.round(updated.mtimeMs),
    lineCount: countLines(content),
    encoding: 'UTF-8',
    eol
  };
}

/** Rename or move a file or folder inside `rootDir`. */
export async function renameCodeEntry(rootDir, { from, to } = {}) {
  if (!from || typeof from !== 'string') throw new Error('Choose an item to rename.');
  const src = await resolveInsideRoot(rootDir, from);
  if (!src.rel || src.target === src.base) throw new Error('Cannot rename the project root folder.');
  const dst = await resolveTargetForCreate(rootDir, to);
  if (src.rel === dst.rel) {
    const name = basename(dst.target);
    const ext = extname(name).toLowerCase();
    const language = detectLanguage(name);
    return { from: src.rel, to: dst.rel, name, ext, language, languageLabel: languageLabel(language) };
  }
  const caseOnlySame = process.platform === 'win32' && src.target.toLowerCase() === dst.target.toLowerCase();
  if (!caseOnlySame) {
    try {
      await lstat(dst.target);
      throw new Error('A file or folder already exists at that path.');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  await mkdir(dirname(dst.target), { recursive: true });
  await rename(src.target, dst.target);
  const name = basename(dst.target);
  const ext = extname(name).toLowerCase();
  const language = detectLanguage(name);
  return { from: src.rel, to: dst.rel, name, ext, language, languageLabel: languageLabel(language) };
}

/** Resolve and validate a file or folder inside `rootDir` before moving it to trash. */
export async function resolveCodeEntryForDelete(rootDir, relPath) {
  if (!relPath || typeof relPath !== 'string') throw new Error('Choose an item to delete.');
  const { base, target, rel } = await resolveInsideRoot(rootDir, relPath);
  if (!rel || target === base) throw new Error('Cannot delete the project root folder.');
  return { target, rel, name: basename(target) };
}

/** Search filenames recursively inside `rootDir` (skipping heavy generated/vendor folders). */
export async function searchCodeFiles(rootDir, query = '') {
  const { base } = await resolveInsideRoot(rootDir, '');
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return { root: base, results: [], truncated: false };
  const words = needle.split(/\s+/).filter(Boolean);
  const results = [];
  let visited = 0;
  let truncated = false;
  const queue = [''];

  while (queue.length && results.length < MAX_SEARCH_RESULTS && visited < MAX_SEARCH_VISITED) {
    const dirRel = queue.shift();
    const fullDir = dirRel ? join(base, dirRel) : base;
    let items;
    try { items = await readdir(fullDir, { withFileTypes: true }); } catch { continue; }
    for (const item of items) {
      visited++;
      if (visited >= MAX_SEARCH_VISITED) { truncated = true; break; }
      if (item.isSymbolicLink()) continue;
      const childRel = dirRel ? `${dirRel}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (DIMMED_DIRS.has(item.name)) continue;
        queue.push(childRel);
      } else if (item.isFile()) {
        const hay = childRel.toLowerCase();
        if (words.every(w => hay.includes(w))) {
          results.push({
            name: item.name,
            path: childRel,
            ext: extname(item.name).toLowerCase(),
            language: detectLanguage(item.name)
          });
          if (results.length >= MAX_SEARCH_RESULTS) { truncated = true; break; }
        }
      }
    }
  }
  results.sort((a, b) => {
    const aName = a.name.toLowerCase().includes(needle) ? 0 : 1;
    const bName = b.name.toLowerCase().includes(needle) ? 0 : 1;
    if (aName !== bName) return aName - bName;
    return a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' });
  });
  return { root: base, results, truncated };
}

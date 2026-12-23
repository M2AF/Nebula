// PC-wide, read-only file tools for Gemma: find files and folders by name or glob pattern, search inside files with
// regular expressions, read a file by path, and list a folder. They work anywhere on the user's PC, unlike the
// workspace_* tools, which are limited to the chosen folder and are the only way to change files.
//
// Safety: secret files (keys, .env files, credential and wallet files, browser profiles, password databases) are
// refused, and anything that looks like a key or token is blanked out before Gemma sees it. Searches are bounded
// by time and size and skip dependency, cache and system folders.
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readWorkspaceImage } from './workspace-image.mjs';

// ---------------------------------------------------------------------------------------------------------------
// Secrets

/** Paths never read or searched, whatever is asked. Matched against the full path with forward slashes. */
const protectedPaths = [
  /(^|\/)partitions\/nebula-dot-chat(\/|$)/i,
  /(^|\/)\.env(\.[^/]*)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks|kdbx|kdb|asc|gpg|ppk|ovpn|token)$/i,
  /(^|\/)(id_rsa|id_dsa|id_ed25519|id_ecdsa)[^/]*$/i,
  /(^|\/)(credentials|secrets?)(\.[a-z]+)?$/i,
  /(^|\/)\.(npmrc|netrc|pypirc|git-credentials|pgpass)$/i,
  /(^|\/)(wallet\.dat|[^/]+\.wallet|utc--[^/]+|mnemonic[^/]*|seed[-_ ]?phrase[^/]*|seed\.txt)$/i,
  /(^|\/)(auth-profiles|auth|tokens?)\.json$/i,
  /(^|\/)\.(ssh|gnupg|aws|azure|kube|docker|agent-office|codex|claude)(\/|$)/i,
  /(^|\/)appdata\/(local|roaming)\/(google\/chrome|microsoft\/edge|bravesoftware|mozilla|opera software|vivaldi)\//i,
  /(^|\/)appdata\/(local|roaming)\/microsoft\/(credentials|protect|vault)(\/|$)/i,
  /(^|\/)appdata\/roaming\/(gemma-harness|gemma harness)\/[^/]*secret/i
];

/** True when a path holds or may hold secrets. */
export function isProtected(path) {
  const shown = String(path).replace(/\\/g, '/');
  return protectedPaths.some(pattern => pattern.test(shown));
}

const secretText = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bsk-or-v1-[A-Za-z0-9]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\bxprv[1-9A-HJ-NP-Za-km-z]{50,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/gi
];

/**
 * Files whose content marks them as credentials, whatever they are named: private keys, cloud service-account keys,
 * and SSH or PGP key files. Such a file is refused whole rather than redacted.
 */
export function isSecretContent(text) {
  const head = String(text).slice(0, 20000);
  return /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/.test(head) || /"type"\s*:\s*"service_account"/.test(head) ||
    /"private_key"\s*:\s*"-----BEGIN/.test(head) || /^PuTTY-User-Key-File/m.test(head);
}

/** Blank out anything that looks like a key, token or password. */
export function redact(text) {
  let out = String(text);
  for (const pattern of secretText) out = out.replace(pattern, (match, label) => (typeof label === 'string' && match.startsWith(label) ? label : '') + '[redacted]');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Walking and matching

/** Folders that are never useful to search: dependencies, caches, version control, system folders. */
const noise = new Set(['node_modules', '.git', '.hg', '.svn', '__pycache__', '.venv', 'venv', '.next', '.nuxt', '.cache', '.parcel-cache',
  '.gradle', '.idea', '.vs', '$recycle.bin', 'system volume information', '.office-worktrees']);
/** Also skipped when searching the whole PC rather than a folder the user named. */
const wideNoise = new Set(['appdata', 'windows', 'program files', 'program files (x86)', 'programdata', '.npm', '.nuget', '.m2', '.cargo',
  '.rustup', 'site-packages', 'dist', 'build', 'out', 'target', 'bin', 'obj', 'temp', 'tmp', 'cache', 'msocache', 'recovery', 'perflogs']);

/** Where to look when no folder is given: the home folder, then the root of every other fixed drive. */
export async function defaultRoots(home = homedir()) {
  const roots = [{ path: home, depth: 7 }];
  for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
    const drive = letter + ':\\';
    if (await stat(drive).then(entry => entry.isDirectory(), () => false)) roots.push({ path: drive, depth: 5 });
  }
  return roots;
}

/** A glob ("**\/*.mjs", "src/*.{js,ts}", "*report?.pdf") as a case-insensitive regular expression. */
export function globToRegExp(glob) {
  let out = '';
  const text = String(glob).replace(/\\/g, '/');
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '*') {
      if (text[index + 1] === '*') {
        index++;
        if (text[index + 1] === '/') { index++; out += '(?:.*/)?'; } else out += '.*';
      } else out += '[^/]*';
    } else if (char === '?') out += '[^/]';
    else if (char === '{') {
      const end = text.indexOf('}', index);
      if (end < 0) { out += '\\{'; continue; }
      out += '(?:' + text.slice(index + 1, end).split(',').map(part => part.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('|') + ')';
      index = end;
    } else if (char === '[') {
      const end = text.indexOf(']', index);
      if (end < 0) { out += '\\['; continue; }
      out += '[' + text.slice(index + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\') + ']';
      index = end;
    } else out += char.replace(/[.+^$()|\\]/g, '\\$&');
  }
  return new RegExp('^' + out + '$', 'i');
}

const isGlob = text => /[*?[\]{}]/.test(text);
const words = text => String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * A simple .gitignore reader: plain names, globs and folder patterns ending in "/". Negations (!) are ignored,
 * which can only hide fewer files than git would, never more. Returns ignored(relativePath, isFolder); paths use /.
 * Used by the PC file tools, the workspace tools and the workspace's search index.
 */
export async function gitignore(root) {
  const text = await readFile(join(root, '.gitignore'), 'utf8').catch(() => '');
  const rules = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const folderOnly = line.endsWith('/');
    line = line.replace(/\/+$/, '');
    const anchored = line.startsWith('/') || line.slice(0, -1).includes('/');
    line = line.replace(/^\//, '');
    rules.push({ pattern: globToRegExp(anchored ? line : '**/' + line), folderOnly });
  }
  return (relativePath, folder) => rules.some(rule => (!rule.folderOnly || folder) && (rule.pattern.test(relativePath) || rule.pattern.test(relativePath + '/')));
}

/**
 * Walk folders breadth-first, yielding { path, rel, name, folder, depth }. Skips noise folders (and system folders
 * when searching wide), protected paths, links and .gitignore'd paths; stops at maxDepth, maxEntries or the deadline.
 */
async function* walk(roots, { wide = false, maxEntries = 400000, deadline = Infinity, now = Date.now, state = {}, parallel = 48 } = {}) {
  for (const root of roots) {
    const ignored = wide ? () => false : await gitignore(root.path);
    // Level by level, reading many folders at once: disk listing is the slow part, and it overlaps well.
    let level = [{ path: root.path, depth: 0 }];
    while (level.length) {
      const next = [];
      for (let start = 0; start < level.length; start += parallel) {
        if (now() > deadline || (state.entries ?? 0) > maxEntries) { state.complete = false; return; }
        const listed = await Promise.all(level.slice(start, start + parallel).map(folder =>
          readdir(folder.path, { withFileTypes: true }).then(entries => [folder, entries], () => [folder, []])));
        for (const [{ path, depth }, entries] of listed) {
          for (const entry of entries) {
            state.entries = (state.entries ?? 0) + 1;
            if (entry.isSymbolicLink()) continue;
            const lower = entry.name.toLowerCase();
            const full = join(path, entry.name);
            const folder = entry.isDirectory();
            if (folder && (noise.has(lower) || (wide && (wideNoise.has(lower) || lower.startsWith('.'))))) continue;
            if (isProtected(full)) continue;
            const rel = relative(root.path, full).split(sep).join('/');
            if (ignored(rel, folder)) continue;
            yield { path: full, rel, name: entry.name, folder, depth: depth + 1, root: root.path };
            if (folder && depth + 1 < root.depth) next.push({ path: full, depth: depth + 1 });
          }
        }
      }
      level = next;
    }
  }
}

/** An absolute path the user's PC can resolve, or a clear error. Relative paths are taken from the home folder. */
async function existing(path, { home = homedir() } = {}) {
  const given = String(path ?? '').trim().replace(/^~(?=$|[\\/])/, home);
  if (!given) throw new Error('Give a full path, for example C:\\Users\\you\\Documents\\project.');
  const full = isAbsolute(given) && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(given) ? given : resolve(home, given);
  const real = await realpath(full).catch(() => null);
  if (!real) throw new Error('Nothing exists at ' + full + '. Use pc_find to locate it.');
  return real;
}

// ---------------------------------------------------------------------------------------------------------------
// The four operations

/**
 * Find files and folders. A glob pattern matches the path below the root when it has a "/", else the name; plain
 * words match names containing every word. Glob results are newest first; name results put exact names and code
 * projects first.
 */
export async function pcFind({ pattern, root, type = 'any', modified_within_days: days, limit = 50 }, { roots, timeBudget = 12000, now = Date.now, home } = {}) {
  const text = String(pattern ?? '').trim();
  if (!text) throw new Error('Give a name or glob pattern, such as "agent office" or "**/*.pdf".');
  const glob = isGlob(text);
  const regex = glob ? globToRegExp(text) : null;
  const wanted = glob ? [] : words(text);
  if (!glob && !wanted.length) throw new Error('Give part of a name to look for.');
  const exact = wanted.join(' ');
  const searchRoots = root ? [{ path: await existing(root, { home }), depth: 25 }] : (roots ?? await defaultRoots(home));
  const since = days ? now() - days * 86400000 : 0;
  const state = { complete: true };
  const found = [];
  for await (const entry of walk(searchRoots, { wide: !root, deadline: now() + timeBudget, now, state })) {
    if (type === 'file' && entry.folder) continue;
    if (type === 'folder' && !entry.folder) continue;
    let hit;
    if (glob) hit = regex.test(text.includes('/') ? entry.rel : entry.name);
    else {
      const nameWords = words(entry.name);
      hit = wanted.every(word => nameWords.some(part => part.includes(word)));
    }
    if (!hit) continue;
    found.push({ ...entry, exact: !glob && words(entry.name).join(' ') === exact });
    if (found.length > 5000) { state.complete = false; break; }
  }
  const described = (await Promise.all(found.map(async entry => {
    const info = await stat(entry.path).catch(() => null);
    if (!info || (since && info.mtimeMs < since)) return null;
    let project = '';
    if (entry.folder && !glob) {
      const pkg = await readFile(join(entry.path, 'package.json'), 'utf8').then(value => JSON.parse(value).name || 'package.json', () => '');
      const git = await stat(join(entry.path, '.git')).then(() => true, () => false);
      project = pkg || (git ? 'git repository' : '');
    }
    return { path: entry.path, type: entry.folder ? 'folder' : 'file', ...(entry.folder ? {} : { size: info.size }), modified: info.mtime.toISOString().slice(0, 16).replace('T', ' '),
      ...(project ? { project } : {}), _exact: entry.exact, _depth: entry.depth, _time: info.mtimeMs };
  }))).filter(Boolean);
  described.sort(glob ? (a, b) => b._time - a._time
    : (a, b) => Number(b._exact) - Number(a._exact) || Number(Boolean(b.project)) - Number(Boolean(a.project)) || a._depth - b._depth || b._time - a._time);
  const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return { matches: described.slice(0, max).map(({ _exact, _depth, _time, ...rest }) => rest), total: described.length, complete: state.complete };
}

async function readTextFile(file, maxBytes) {
  const info = await stat(file);
  if (!info.isFile()) throw new Error(file + ' is a folder. Use pc_list to see what is in it.');
  const handle = await open(file, 'r');
  try {
    const length = Math.min(info.size, maxBytes);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.subarray(0, 8000).includes(0)) return { binary: true, size: info.size };
    return { text: bytes.toString('utf8'), size: info.size, cut: info.size > maxBytes };
  } finally { await handle.close(); }
}

/**
 * Search inside files under a folder (or one file) for a regular expression. output "content" gives matching lines
 * with line numbers and optional context, "files" gives the files that match, "count" gives matches per file.
 */
export async function pcSearch({ pattern, path, glob, case_sensitive: caseSensitive = false, output = 'content', context = 0, limit = 100 },
  { timeBudget = 20000, now = Date.now, home } = {}) {
  const source = String(pattern ?? '');
  if (!source) throw new Error('Give a pattern to search for.');
  let expression;
  try { expression = new RegExp(source, caseSensitive ? '' : 'i'); }
  catch (error) { throw new Error('Invalid regular expression (' + error.message + '). Escape special characters such as ( [ . * with a backslash.'); }
  const target = await existing(path, { home });
  if (isProtected(target)) throw new Error(target + ' is protected: it can hold secrets, so it is never searched.');
  const filter = glob ? globToRegExp(String(glob).includes('/') ? glob : '**/' + glob) : null;
  const info = await stat(target);
  const around = Math.min(Math.max(Number(context) || 0, 0), 5);
  const max = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const state = { complete: true };
  const files = info.isFile() ? [{ path: target, rel: basename(target), folder: false }] : walk([{ path: target, depth: 30 }], { deadline: now() + timeBudget, now, state });
  const results = [];
  let matchCount = 0;
  let scanned = 0;
  let skippedLarge = 0;
  let secretFiles = 0;
  for await (const entry of files) {
    if (entry.folder) continue;
    if (filter && !filter.test(entry.rel)) continue;
    scanned++;
    let file;
    try { file = await readTextFile(entry.path, 4 * 1048576); } catch { continue; }
    if (file.binary) continue;
    if (isSecretContent(file.text)) { secretFiles++; continue; }
    if (file.cut) skippedLarge++;
    const lines = file.text.split(/\r?\n/);
    const hits = [];
    for (let index = 0; index < lines.length; index++) if (expression.test(lines[index])) hits.push(index);
    if (!hits.length) continue;
    matchCount += hits.length;
    const shown = info.isFile() ? target : entry.path;
    if (output === 'files') results.push(shown);
    else if (output === 'count') results.push({ file: shown, matches: hits.length });
    else {
      const blocks = [];
      let last = -1;
      for (const index of hits) {
        const from = Math.max(index - around, last + 1);
        for (let line = from; line <= Math.min(index + around, lines.length - 1); line++) {
          blocks.push((line + 1) + (line === index ? ': ' : '- ') + redact(lines[line]).slice(0, 300));
          last = line;
        }
        if (results.reduce((sum, result) => sum + result.lines.length, 0) + blocks.length >= max) break;
      }
      results.push({ file: shown, lines: blocks });
    }
    const size = output === 'content' ? results.reduce((sum, result) => sum + result.lines.length, 0) : results.length;
    if (size >= max) { state.complete = false; break; }
  }
  return { pattern: source, path: target, output, results, filesWithMatches: results.length,
    totalMatches: matchCount, filesScanned: scanned, complete: state.complete, ...(skippedLarge ? { note: skippedLarge + ' large files were searched only in their first 4 MiB.' } : {}),
    ...(secretFiles ? { protectedFiles: secretFiles + ' files holding keys or credentials were skipped.' } : {}) };
}

const imageTypes = new Set(['.png', '.jpg', '.jpeg']);

/** Read a text file by path from a line (1-based), with line numbers; or view a PNG or JPEG image. */
export async function pcRead({ path, line = 1, limit = 400 }, { home } = {}) {
  const file = await existing(path, { home });
  if (isProtected(file)) throw new Error(file + ' is protected: it can hold secrets (keys, tokens, passwords), so it is never read.');
  if (imageTypes.has(extname(file).toLowerCase())) return readWorkspaceImage(file, file);
  const content = await readTextFile(file, 10 * 1048576);
  if (content.binary) throw new Error(file + ' is a binary file (' + content.size + ' bytes), not text.');
  if (isSecretContent(content.text)) throw new Error(file + ' holds a private key or service-account credentials, so it is never read.');
  const lines = content.text.split(/\r?\n/);
  const start = Math.max(Number(line) || 1, 1) - 1;
  const count = Math.min(Math.max(Number(limit) || 400, 1), 2000);
  const excerpt = [];
  let chars = 0;
  for (let index = start; index < Math.min(lines.length, start + count); index++) {
    const text = (index + 1) + '\t' + redact(lines[index]).slice(0, 2000);
    if (chars + text.length > 60000) break;
    excerpt.push(text);
    chars += text.length + 1;
  }
  const next = start + excerpt.length < lines.length ? start + excerpt.length + 1 : null;
  return { data: { path: file, totalLines: lines.length, from: start + 1, to: start + excerpt.length, text: excerpt.join('\n'), nextLine: next,
    ...(content.cut ? { note: 'Only the first 10 MiB of this file were read.' } : {}) } };
}

/** List a folder: sub-folders first, with sizes and modification dates. Protected entries are named but marked. */
export async function pcList({ path }, { home } = {}) {
  const folder = await existing(path, { home });
  const entries = await readdir(folder, { withFileTypes: true });
  const described = await Promise.all(entries.map(async entry => {
    const full = join(folder, entry.name);
    const info = await stat(full).catch(() => null);
    return { name: entry.name, type: entry.isDirectory() ? 'folder' : entry.isSymbolicLink() ? 'link' : 'file',
      ...(info && !entry.isDirectory() ? { size: info.size } : {}), ...(info ? { modified: info.mtime.toISOString().slice(0, 10) } : {}),
      ...(isProtected(full) ? { protected: true } : {}) };
  }));
  described.sort((a, b) => Number(b.type === 'folder') - Number(a.type === 'folder') || a.name.localeCompare(b.name));
  return { path: folder, parent: dirname(folder) !== folder ? dirname(folder) : null, entries: described.slice(0, 300), total: described.length };
}

// ---------------------------------------------------------------------------------------------------------------
// Agent tools

const definition = (name, description, properties, required) => ({ type: 'function', function: { name, description,
  parameters: { type: 'object', properties, required, additionalProperties: false } } });

/** The four tools. All read-only: they cannot change files. options are passed to the operations (for tests). */
export function pcFileTools(options = {}) {
  return [{
    risk: 'read',
    definition: definition('pc_find', 'Find files or folders anywhere on the user\'s PC by name or glob pattern. Plain words ("agent office", ' +
      '"tax return 2025") match names containing every word, best and code projects first. A glob ("**/*.mjs", "*invoice*.pdf", "src/**/*.{js,ts}") ' +
      'matches names, or paths below root when it contains "/", newest first. Without root it searches the home folder and other drives.', {
      pattern: { type: 'string', minLength: 1, maxLength: 300 },
      root: { type: 'string', maxLength: 500, description: 'Full path of a folder to search in. Optional.' },
      type: { type: 'string', enum: ['any', 'file', 'folder'], description: 'Default any.' },
      modified_within_days: { type: 'integer', minimum: 1, maximum: 36500, description: 'Only things changed in this many days. Optional.' },
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 50.' }
    }, ['pattern']),
    run: async args => ({ data: await pcFind(args, options) })
  }, {
    risk: 'read',
    definition: definition('pc_search', 'Search inside files for a regular expression, in a folder (recursively, honouring .gitignore and skipping ' +
      'binary files and node_modules) or a single file, anywhere on the PC. output "content" (default) gives matching lines with line numbers, ' +
      '"files" gives matching files, "count" gives matches per file. Narrow it with glob ("*.ts", "**/*.{js,mjs}").', {
      pattern: { type: 'string', minLength: 1, maxLength: 500, description: 'Regular expression, case-insensitive unless case_sensitive.' },
      path: { type: 'string', minLength: 1, maxLength: 500, description: 'Full path of the folder or file to search.' },
      glob: { type: 'string', maxLength: 200 },
      case_sensitive: { type: 'boolean' },
      output: { type: 'string', enum: ['content', 'files', 'count'] },
      context: { type: 'integer', minimum: 0, maximum: 5, description: 'Lines of context around each match. Default 0.' },
      limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Most lines or files to return. Default 100.' }
    }, ['pattern', 'path']),
    run: async args => ({ data: await pcSearch(args, options) })
  }, {
    risk: 'read',
    definition: definition('pc_read', 'Read a text file anywhere on the PC by full path, with line numbers, from a line (1-based); or view a PNG or ' +
      'JPEG image. Long files come in pieces: call again with nextLine.', {
      path: { type: 'string', minLength: 1, maxLength: 500 },
      line: { type: 'integer', minimum: 1, maximum: 10000000 },
      limit: { type: 'integer', minimum: 1, maximum: 2000, description: 'Lines to read. Default 400.' }
    }, ['path']),
    run: args => pcRead(args, options)
  }, {
    risk: 'read',
    definition: definition('pc_list', 'List a folder anywhere on the PC by full path: sub-folders and files with sizes and dates.', {
      path: { type: 'string', minLength: 1, maxLength: 500 }
    }, ['path']),
    run: async args => ({ data: await pcList(args, options) })
  }];
}

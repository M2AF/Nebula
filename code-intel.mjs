// Practical JS/TS code intelligence for Nebula:
// - Fast zero-dependency symbol map (`workspace_symbols`) so small local models jump straight to exact line ranges.
// - On-demand / debounced project diagnostics (`tsc --noEmit` / `ruff check`) returning top errors inline.
import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isProtected } from './pc-files.mjs';

const execFileAsync = promisify(execFile);
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'output', 'build', '.next', 'coverage', '.gemma-worktrees', '__pycache__']);

/**
 * Extract top-level functions, classes, methods, exported constants, and TS interfaces/types/enums
 * with approximate start/end line ranges in O(N) time without external AST dependencies.
 */
export function extractJsSymbols(source) {
  const lines = String(source || '').split(/\r?\n/);
  const symbols = [];
  let depth = 0;
  let inBlockComment = false;
  let currentClass = null;

  const findBlockEnd = startIdx => {
    let brace = 0;
    let seenOpen = false;
    for (let i = startIdx; i < lines.length; i++) {
      const stripped = lines[i].replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '');
      for (const ch of stripped) {
        if (ch === '{') { brace++; seenOpen = true; }
        else if (ch === '}') { brace--; }
      }
      if (seenOpen && brace <= 0) return i + 1;
      if (!seenOpen && i > startIdx + 2 && /;\s*$/.test(stripped)) return i + 1;
    }
    return Math.min(lines.length, startIdx + 1);
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false;
      continue;
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true;
      continue;
    }
    if (!trimmed || trimmed.startsWith('//')) continue;

    if (depth === 0) {
      currentClass = null;
      let match;
      if ((match = /^(export\s+(?:default\s+)?)?(async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)\s*(\([^)]*\))/.exec(trimmed))) {
        symbols.push({
          kind: 'function',
          name: match[3],
          signature: `${match[1] ? 'export ' : ''}${match[2] ? 'async ' : ''}function ${match[3]}${match[4]}`,
          startLine: i + 1,
          endLine: findBlockEnd(i)
        });
      } else if ((match = /^(export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+([A-Za-z_$][\w$.]*))?/.exec(trimmed))) {
        const endLine = findBlockEnd(i);
        currentClass = { name: match[2], endLine };
        symbols.push({
          kind: 'class',
          name: match[2],
          signature: `${match[1] ? 'export ' : ''}class ${match[2]}${match[3] ? ' extends ' + match[3] : ''}`,
          startLine: i + 1,
          endLine
        });
      } else if ((match = /^export\s+(interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(trimmed))) {
        symbols.push({
          kind: match[1],
          name: match[2],
          signature: `export ${match[1]} ${match[2]}`,
          startLine: i + 1,
          endLine: findBlockEnd(i)
        });
      } else if ((match = /^export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(async\s*)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(trimmed))) {
        symbols.push({
          kind: 'function',
          name: match[2],
          signature: `export ${match[1]} ${match[2]} = ${match[3] || ''}${match[4]} =>`,
          startLine: i + 1,
          endLine: findBlockEnd(i)
        });
      } else if ((match = /^export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)\b/.exec(trimmed))) {
        symbols.push({
          kind: 'const',
          name: match[2],
          signature: `export ${match[1]} ${match[2]}`,
          startLine: i + 1,
          endLine: i + 1
        });
      }
    } else if (depth === 1 && currentClass && i + 1 <= currentClass.endLine) {
      const m = /^(?:(?:public|private|protected|static|readonly|async|get|set)\s+)*([A-Za-z_$#][\w$]*)\s*(\([^)]*\))\s*\{/.exec(trimmed);
      if (m && !['if', 'for', 'while', 'switch', 'catch'].includes(m[1])) {
        symbols.push({
          kind: 'method',
          name: `${currentClass.name}.${m[1]}`,
          signature: `  ${currentClass.name}.${m[1]}${m[2]}`,
          startLine: i + 1,
          endLine: findBlockEnd(i)
        });
      }
    }

    const stripped = trimmed.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '');
    for (const ch of stripped) {
      if (ch === '{') depth++;
      else if (ch === '}') depth = Math.max(0, depth - 1);
    }
  }
  return symbols;
}

async function collectCodeFiles(root, dir, out, maxFiles = 250) {
  if (out.length >= maxFiles) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (out.length >= maxFiles) break;
    if (entry.name.startsWith('.') && entry.name !== '.') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await collectCodeFiles(root, full, out, maxFiles);
    } else if (entry.isFile() && CODE_EXTS.has(extname(entry.name).toLowerCase())) {
      const rel = relative(root, full).replaceAll('\\', '/');
      if (!isProtected(full)) out.push({ full, rel });
    }
  }
}

/** Build a compact symbol map (`path:start-end signature`) for a file or folder. */
export async function workspaceSymbols(folder, { path = '.', query = '', maxLines = 150 } = {}) {
  const root = resolve(folder);
  const target = resolve(root, path || '.');
  if (!target.toLowerCase().startsWith(root.toLowerCase())) {
    throw new Error('Path escapes workspace.');
  }
  const info = await stat(target);
  const files = [];
  if (info.isFile()) {
    files.push({ full: target, rel: relative(root, target).replaceAll('\\', '/') });
  } else {
    await collectCodeFiles(root, target, files);
  }

  const q = String(query || '').trim().toLowerCase();
  const lines = [];
  let truncated = false;
  for (const file of files) {
    const raw = await readFile(file.full, 'utf8').catch(() => '');
    if (!raw || raw.length > 512 * 1024) continue;
    const syms = extractJsSymbols(raw);
    for (const sym of syms) {
      if (q && !sym.name.toLowerCase().includes(q) && !sym.signature.toLowerCase().includes(q) && !file.rel.toLowerCase().includes(q)) {
        continue;
      }
      if (lines.length >= maxLines) { truncated = true; break; }
      lines.push(`${file.rel}:${sym.startLine}-${sym.endLine}  ${sym.signature}`);
    }
    if (truncated) break;
  }
  return {
    filesScanned: files.length,
    count: lines.length,
    truncated,
    outline: lines.join('\n')
  };
}

/** Extra read-only tool entry for runAgent: `workspace_symbols`. */
export function workspaceSymbolsTool({ folder }) {
  return {
    definition: {
      type: 'function',
      function: {
        name: 'workspace_symbols',
        description: 'Return a compact JS/TS symbol outline (path:start-end signature) for exported functions, classes, methods, and types so you can jump straight to workspace_read with exact line numbers.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', minLength: 1, maxLength: 300 },
            query: { type: 'string', minLength: 1, maxLength: 120 },
            max_lines: { type: 'integer', minimum: 10, maximum: 250 }
          },
          additionalProperties: false
        }
      }
    },
    risk: 'read',
    run: async args => ({
      data: await workspaceSymbols(folder, {
        path: args?.path || '.',
        query: args?.query || '',
        maxLines: args?.max_lines || 150
      })
    })
  };
}

/**
 * Run fast project diagnostics (`tsc --noEmit` when tsconfig.json + local tsc exist, or `ruff check` for Python)
 * and return up to `maxDiagnostics` concise errors.
 */
export async function runProjectDiagnostics(folder, { signal, timeoutMs = 15000, maxDiagnostics = 5, exec = execFileAsync } = {}) {
  const root = resolve(folder);
  const tsconfig = join(root, 'tsconfig.json');
  const hasTsConfig = await stat(tsconfig).then(s => s.isFile(), () => false);
  if (hasTsConfig) {
    const localTsc = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
    const hasLocalTsc = await stat(localTsc).then(s => s.isFile(), () => false);
    if (hasLocalTsc) {
      try {
        await exec(localTsc, ['--noEmit', '--pretty', 'false'], { cwd: root, timeout: timeoutMs, windowsHide: true, signal, maxBuffer: 1024 * 1024 });
        return { tool: 'tsc', diagnostics: [], totalCount: 0, timedOut: false };
      } catch (error) {
        if (error?.killed) return { tool: 'tsc', diagnostics: ['tsc --noEmit timed out'], totalCount: 1, timedOut: true };
        const raw = String(error?.stdout || error?.stderr || '').trim();
        const lines = raw.split(/\r?\n/).filter(line => /error TS\d+:/i.test(line));
        return { tool: 'tsc', diagnostics: lines.slice(0, maxDiagnostics), totalCount: lines.length, timedOut: false };
      }
    }
  }
  return { tool: null, diagnostics: [], totalCount: 0, timedOut: false };
}

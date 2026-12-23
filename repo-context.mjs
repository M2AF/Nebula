import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { redact } from './pc-files.mjs';

const execFileAsync = promisify(execFile);

const instructionFiles = ['AGENTS.md', 'CLAUDE.md', '.gemma/instructions.md'];
const maxFileChars = 6000;
const maxTotalChars = 10000;

async function runGit(folder, args, signal) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: folder,
      timeout: 2500,
      maxBuffer: 256 * 1024,
      windowsHide: true,
      signal
    });
    return stdout.trimEnd();
  } catch {
    return null;
  }
}

/**
 * Load repo-native context for a workspace folder:
 * - Project instruction files (AGENTS.md, CLAUDE.md, .gemma/instructions.md), redacted and bounded.
 * - Compact git snapshot (branch, short status, last 3 commits) when the folder is a git repo.
 */
export async function loadRepoContext(folder, { signal, trusted = true } = {}) {
  if (!folder) return { instructions: [], git: null, verify: null };
  const instructions = [];
  if (trusted) {
    let used = 0;
    for (const rel of instructionFiles) {
      if (used >= maxTotalChars) break;
      const full = join(folder, rel);
      try {
        const info = await stat(full);
        if (!info.isFile() || info.size === 0 || info.size > 200000) continue;
        const raw = await readFile(full, 'utf8');
        const remaining = Math.min(maxFileChars, maxTotalChars - used);
        const cleaned = redact(raw).trim();
        if (!cleaned) continue;
        const text = cleaned.length > remaining ? cleaned.slice(0, remaining) + '\n…[truncated]' : cleaned;
        instructions.push({ file: rel, text });
        used += text.length;
      } catch { /* file does not exist or unreadable */ }
    }
  }

  let git = null;
  const branch = await runGit(folder, ['rev-parse', '--abbrev-ref', 'HEAD'], signal);
  if (branch) {
    const [statusRaw, logRaw] = await Promise.all([
      runGit(folder, ['status', '--short'], signal),
      runGit(folder, ['log', '-n', '3', '--oneline'], signal)
    ]);
    const statusLines = statusRaw ? statusRaw.split(/\r?\n/).filter(Boolean) : [];
    const status = statusLines.length > 25
      ? [...statusLines.slice(0, 25), '…(' + (statusLines.length - 25) + ' more)'].join('\n')
      : statusLines.join('\n');
    git = {
      branch: branch.trim(),
      status: status || '(clean)',
      recentCommits: logRaw ? redact(logRaw) : ''
    };
  }
  let verify = null;
  if (trusted) {
    try {
      const verifyPath = join(folder, '.gemma', 'verify.json');
      const info = await stat(verifyPath);
      if (info.isFile() && info.size > 0 && info.size <= 16384) {
        const parsed = JSON.parse(await readFile(verifyPath, 'utf8'));
        if (parsed && typeof parsed.command === 'string' && parsed.command.trim()) {
          const timeout = Number.isFinite(parsed.timeoutSeconds) ? Math.max(5, Math.min(600, Math.floor(parsed.timeoutSeconds))) : 120;
          verify = { command: parsed.command.trim().slice(0, 500), timeoutSeconds: timeout, source: '.gemma/verify.json' };
        }
      }
    } catch { /* no verify config or invalid JSON */ }

    // Existing project tests are a useful default; a project-specific verify.json remains authoritative.
    if (!verify) try {
      const path = join(folder, 'package.json');
      const info = await stat(path);
      if (info.isFile() && info.size <= 131072) {
        const pkg = JSON.parse(await readFile(path, 'utf8'));
        const script = pkg.scripts?.test;
        if (typeof script === 'string' && script.trim() && !/no test specified/i.test(script)) {
          const manager = /^(pnpm|yarn|bun)@/.exec(pkg.packageManager || '')?.[1] || 'npm';
          verify = { command: manager + (process.platform === 'win32' ? '.cmd' : '') + ' test', timeoutSeconds: 120, source: 'package.json' };
        }
      }
    } catch { /* no runnable Node test script */ }
  }

  return { instructions, git, verify, ...(trusted ? {} : { untrusted: true }) };
}

/** Format repo context for buildTurnContext(). Returns '' when there is nothing to add. */
export function formatRepoContext(repo) {
  if (!repo) return '';
  const parts = [];
  if (repo.git) {
    parts.push([
      'Git status for this workspace:',
      'Branch: ' + repo.git.branch,
      'Working tree:\n' + repo.git.status,
      ...(repo.git.recentCommits ? ['Recent commits:\n' + repo.git.recentCommits] : [])
    ].join('\n'));
  }
  for (const entry of repo.instructions || []) {
    parts.push('Project instructions from ' + entry.file + ' (follow these conventions for this repository):\n' + entry.text);
  }
  return parts.join('\n\n');
}

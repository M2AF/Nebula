import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, lstat, mkdir, readFile, rm, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { redact } from './pc-files.mjs';

const WORKTREE_DIR = '.gemma-worktrees';
const MAX_BUFFER = 8 * 1024 * 1024;

function runGit(cwd, args, { signal, timeoutMs = 30000 } = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile('git', args, { cwd, signal, timeout: timeoutMs, windowsHide: true, maxBuffer: MAX_BUFFER }, (err, stdout, stderr) => {
      if (err) {
        const message = (stderr || err.message || 'git command failed').trim();
        const wrapped = new Error(message);
        wrapped.code = err.code;
        wrapped.stdout = stdout;
        wrapped.stderr = stderr;
        reject(wrapped);
        return;
      }
      resolvePromise({ stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function runGitWithInput(cwd, args, input, { signal, timeoutMs = 30000 } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('git', args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolvePromise(value);
    };
    const onAbort = () => {
      try { child.kill(); } catch {}
      finish(new Error('Cancelled'));
    };
    if (signal?.aborted) { onAbort(); return; }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error('git command timed out'));
    }, timeoutMs);
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.on('error', err => finish(err));
    child.on('close', code => {
      if (code === 0) finish(null, { stdout, stderr });
      else finish(new Error((stderr || stdout || 'git exited with code ' + code).trim()));
    });
    child.stdin.end(input);
  });
}

export async function findGitRoot(folder, { signal } = {}) {
  if (!folder) return null;
  try {
    const { stdout } = await runGit(resolve(folder), ['rev-parse', '--show-toplevel'], { signal, timeoutMs: 5000 });
    const root = stdout.trim();
    return root ? resolve(root) : null;
  } catch {
    return null;
  }
}

async function ensureWorktreeDirExcluded(repoRoot, { signal } = {}) {
  try {
    const { stdout } = await runGit(repoRoot, ['rev-parse', '--git-common-dir'], { signal, timeoutMs: 5000 });
    const raw = stdout.trim();
    const gitDir = isAbsolute(raw) ? raw : resolve(repoRoot, raw);
    const excludePath = join(gitDir, 'info', 'exclude');
    await mkdir(dirname(excludePath), { recursive: true });
    const current = await readFile(excludePath, 'utf8').catch(() => '');
    const entry = WORKTREE_DIR + '/';
    if (!current.split(/\r?\n/).some(line => line.trim() === entry || line.trim() === WORKTREE_DIR)) {
      const prefix = current && !current.endsWith('\n') ? '\n' : '';
      await appendFile(excludePath, prefix + entry + '\n', 'utf8');
    }
  } catch {
    // Best-effort only.
  }
}

export async function createWorktree(folder, { label = '', signal } = {}) {
  const targetFolder = resolve(folder);
  const repoRoot = await findGitRoot(targetFolder, { signal });
  if (!repoRoot) throw new Error('Folder is not inside a git repository.');

  try {
    await runGit(repoRoot, ['rev-parse', '--verify', 'HEAD'], { signal, timeoutMs: 5000 });
  } catch {
    throw new Error('Git repository has no commits yet. Make an initial commit before using worktree isolation.');
  }

  await ensureWorktreeDirExcluded(repoRoot, { signal });

  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
  const id = (slug ? slug + '-' : '') + randomUUID().slice(0, 8);
  const branch = 'gemma/wt-' + id;
  const baseDir = join(repoRoot, WORKTREE_DIR);
  await mkdir(baseDir, { recursive: true });
  const worktreePath = join(baseDir, id);

  await runGit(repoRoot, ['worktree', 'add', '-b', branch, worktreePath, 'HEAD'], { signal });

  // Link node_modules via NTFS junction (Windows) or symlink (POSIX) so verify_gate (npm test / tsc) works inside the worktree.
  const linkedPaths = [];
  const rootModules = join(repoRoot, 'node_modules');
  const wtModules = join(worktreePath, 'node_modules');
  try {
    const rootInfo = await lstat(rootModules);
    if (rootInfo.isDirectory()) {
      const existsInWt = await lstat(wtModules).then(() => true, () => false);
      if (!existsInWt) {
        await symlink(rootModules, wtModules, process.platform === 'win32' ? 'junction' : 'dir');
        linkedPaths.push(wtModules);
      }
    }
  } catch { /* repo has no node_modules or link not supported */ }

  const relSubpath = relative(repoRoot, targetFolder);
  const workFolder = relSubpath && !relSubpath.startsWith('..') ? join(worktreePath, relSubpath) : worktreePath;

  return { repoRoot, worktreePath, workFolder, branch, linkedPaths };
}

async function unlinkWorktreeLinks(worktreePath) {
  const wtModules = join(worktreePath, 'node_modules');
  try {
    const info = await lstat(wtModules);
    if (info.isSymbolicLink()) await unlink(wtModules);
  } catch { /* not present or not a symlink */ }
}

export async function inspectWorktree(worktreePath, { signal, maxDiffChars = 24000 } = {}) {
  const cwd = resolve(worktreePath);
  const [statusRes, statRes, diffRes, untrackedRes] = await Promise.all([
    runGit(cwd, ['status', '--short'], { signal }).catch(() => ({ stdout: '' })),
    runGit(cwd, ['diff', '--stat', 'HEAD'], { signal }).catch(() => ({ stdout: '' })),
    runGit(cwd, ['diff', 'HEAD'], { signal }).catch(() => ({ stdout: '' })),
    runGit(cwd, ['ls-files', '--others', '--exclude-standard'], { signal }).catch(() => ({ stdout: '' }))
  ]);

  const status = redact(statusRes.stdout.trim());
  const diffStat = redact(statRes.stdout.trim());
  const rawDiff = redact(diffRes.stdout.trim());
  const diff = rawDiff.length > maxDiffChars ? rawDiff.slice(0, maxDiffChars) + '\n... (truncated)' : rawDiff;
  const untracked = untrackedRes.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const changedFiles = status
    ? status.split(/\r?\n/).map(line => line.slice(3).trim()).filter(Boolean)
    : [];

  return {
    status,
    diffStat,
    diff,
    untracked,
    changedFiles,
    hasChanges: changedFiles.length > 0
  };
}

export async function applyWorktree(repoRoot, worktreePath, { signal } = {}) {
  const root = resolve(repoRoot);
  const wt = resolve(worktreePath);

  await unlinkWorktreeLinks(wt);
  await runGit(wt, ['add', '-A'], { signal });
  const { stdout: namesRaw } = await runGit(wt, ['diff', '--cached', '--name-only', 'HEAD'], { signal });
  const files = namesRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!files.length) {
    return { ok: true, applied: false, files: [] };
  }

  const { stdout: patch } = await runGit(wt, ['diff', '--cached', '--binary', 'HEAD'], { signal });
  if (!patch.trim()) {
    return { ok: true, applied: false, files: [] };
  }

  try {
    await runGitWithInput(root, ['apply', '--check', '--whitespace=nowarn', '-'], patch, { signal });
  } catch (err) {
    return {
      ok: false,
      applied: false,
      files,
      error: 'Worktree patch does not apply cleanly to the workspace: ' + err.message
    };
  }

  await runGitWithInput(root, ['apply', '--whitespace=nowarn', '-'], patch, { signal });
  return { ok: true, applied: true, files };
}

export async function recoverWorktree(folder, saved, signal) {
  const repoRoot = await findGitRoot(folder, {signal});
  const id = basename(saved.worktreePath);
  if (!repoRoot || !/^chat-[a-f0-9]{8}$/.test(id) || saved.branch !== 'gemma/wt-' + id ||
      resolve(saved.worktreePath) !== join(repoRoot, WORKTREE_DIR, id)) throw Error('Interrupted worktree does not match this folder.');
  const {stdout} = await runGit(repoRoot, ['worktree','list','--porcelain'], {signal});
  const registered = stdout.split(/\r?\n\r?\n/).some(entry => {
    const lines = entry.split(/\r?\n/);
    return lines[0].startsWith('worktree ') && resolve(lines[0].slice(9)) === resolve(saved.worktreePath) &&
      lines.includes('branch refs/heads/' + saved.branch);
  });
  if (!registered || await findGitRoot(saved.worktreePath, {signal}) !== resolve(saved.worktreePath))
    throw Error('Interrupted worktree is no longer available.');
  return {repoRoot, branch:saved.branch, worktreePath:saved.worktreePath, workFolder:join(saved.worktreePath, relative(repoRoot,folder))};
}

export async function removeWorktree(repoRoot, worktreePath, { branch = '', deleteBranch = true, signal } = {}) {
  const root = resolve(repoRoot);
  const wt = resolve(worktreePath);
  await unlinkWorktreeLinks(wt);
  try {
    await runGit(root, ['worktree', 'remove', '--force', wt], { signal, timeoutMs: 20000 });
  } catch {
    await rm(wt, { recursive: true, force: true }).catch(() => {});
    await runGit(root, ['worktree', 'prune'], { signal, timeoutMs: 10000 }).catch(() => {});
  }
  if (deleteBranch && branch) {
    await runGit(root, ['branch', '-D', branch], { signal, timeoutMs: 10000 }).catch(() => {});
  }
}

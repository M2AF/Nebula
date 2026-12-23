import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

const checkpointScope = new AsyncLocalStorage();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
  return value;
}

export const effectArgsHash = args => sha256(JSON.stringify(ordered(args ?? {})));
export const withEffectCheckpoint = (checkpoint, run) => checkpointScope.run(checkpoint, run);

// Resolve the nearest existing parent so a new file under a directory that is
// also about to be created retains the same identity across a restart.
async function canonicalTarget(path) {
  const parent = dirname(path);
  if (parent === path) return realpath(path);
  const base = await realpath(parent).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return canonicalTarget(parent);
  });
  return join(base, basename(path));
}

const sameStat = (a, b) => a.ino === b.ino && a.dev === b.dev && a.size === b.size &&
  a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

export async function fingerprint(path) {
  const prior = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!prior) return { exists: false, size: null, mtime: null, sha256: null };
  if (!prior.isFile()) throw Error('The target is not a regular file.');
  const file = await open(path, 'r');
  try {
    if (!sameStat(prior, await file.stat())) throw Error('The target changed while being checked.');
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    if (!sameStat(prior, await lstat(path))) throw Error('The target changed while being checked.');
    return { exists: true, size: prior.size, mtime: prior.mtimeMs, sha256: hash.digest('hex') };
  } finally { await file.close(); }
}

// Called by the host at the point where it has both the final filename and
// the exact bytes. Returning false lets a create-only writer try its next name.
export async function checkpointFileEffect(path, bytes, { newFile = false, previous } = {}) {
  const checkpoint = checkpointScope.getStore();
  if (!checkpoint) return true;
  const target = await canonicalTarget(resolve(path));
  const before = await fingerprint(target);
  if (newFile && before.exists) return false;
  if (previous !== undefined && (previous === null ? before.exists : before.sha256 !== sha256(previous)))
    throw Error('The file changed while preparing the write. Read it again before making changes.');
  await checkpoint({ path: target, before, expected: { size: Buffer.byteLength(bytes), sha256: sha256(bytes) } });
  return true;
}

export async function inspectConnectorEffect(intent, tools, signal) {
  const connector = intent?.connector;
  if (!connector) return null;
  const tool = tools.find(entry => entry.definition?.function?.name === intent.tool &&
    entry.connector?.identity === connector.identity && entry.risk !== 'read');
  if (tool && intent.readBack && await tool.recoverEffect?.(intent.readBack, signal))
    return { status: 'connector-reconciled' };
  if (tool && connector.idempotent && !connector.destructive && tool.connector.idempotent && !tool.connector.destructive)
    return { status: 'unchanged' }; // A reviewed retry is safe even when the prior response was lost.
  return { status: 'blocked', observations: [{ path: intent.tool,
    detail: 'The connector did not prove the interrupted effect. Review its state before starting a new action.' }] };
}

export async function inspectEffectIntent(intent) {
  if (!intent?.targets?.length) return { status: 'unknown' };
  const observations = [];
  for (const target of intent.targets) {
    try {
      if (!isAbsolute(target.path) || await canonicalTarget(target.path) !== target.path)
        throw Error('The target now resolves to a different location.');
      const found = await fingerprint(target.path);
      const unchanged = ['exists', 'size', 'mtime', 'sha256'].every(key => found[key] === target.before[key]);
      const expected = found.exists && found.size === target.expected.size && found.sha256 === target.expected.sha256;
      observations.push({ path: target.path, unchanged, expected,
        detail: !found.exists ? 'file missing' : `${found.size} bytes (expected ${target.expected.size}), SHA-256 ${found.sha256.slice(0, 12)} (expected ${target.expected.sha256.slice(0, 12)})` });
    } catch (error) {
      observations.push({ path: target.path, unchanged: false, expected: false, detail: error.message });
    }
  }
  if (observations.every(item => item.unchanged)) return { status: 'unchanged', observations };
  if (observations.every(item => item.expected)) return { status: 'reconciled', observations };
  return { status: 'blocked', observations };
}

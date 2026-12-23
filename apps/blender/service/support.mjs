// Blender executable validation, artifact registry and a small JSON Schema validator.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { BridgeError } from './bridge-link.mjs';

export const TESTED_VERSIONS = ['5.0.1'];
export const MIN_VERSION = [4, 2, 0];

/** Run `blender --version` on the host-approved executable (never a renderer-supplied path). */
export function validateBlender(exe) {
  return new Promise((ok, fail) => {
    if (typeof exe !== 'string' || !exe) return fail(new BridgeError('NO_BLENDER', 'No Blender executable was configured.'));
    const full = resolve(exe);
    let st; try { st = statSync(full); } catch { return fail(new BridgeError('NO_BLENDER', `Blender was not found at ${full}.`)); }
    if (!st.isFile() || !/^blender(\.exe)?$/i.test(basename(full))) return fail(new BridgeError('NO_BLENDER', `${full} is not a Blender executable.`));
    execFile(full, ['--factory-startup', '--version'], { timeout: 60000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => {
      const m = /Blender (\d+)\.(\d+)\.(\d+)/.exec(String(stdout));
      if (err && !m) return fail(new BridgeError('NO_BLENDER', `Blender --version failed: ${err.message}`));
      if (!m) return fail(new BridgeError('NO_BLENDER', 'Could not read the Blender version.'));
      const v = m.slice(1, 4).map(Number);
      const supported = v[0] > MIN_VERSION[0] || (v[0] === MIN_VERSION[0] && v[1] >= MIN_VERSION[1]);
      const version = v.join('.');
      ok({ exe: full, version, supported, tested: TESTED_VERSIONS.includes(version),
        build: (/build hash: (\w+)/.exec(stdout) || [])[1] || null });
    });
  });
}

export const sha256File = file => createHash('sha256').update(readFileSync(file)).digest('hex');

export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1));
  renameSync(tmp, file);
}

export function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** Opaque, service-scoped handles for files the service produced under its data folder. */
export class Artifacts {
  constructor(dataDir, limit = 500) {
    this.dataDir = resolve(dataDir); this.limit = limit;
    this.indexFile = join(this.dataDir, 'artifacts', 'index.json');
    this.items = readJson(this.indexFile, []);
  }
  register(file, { kind, mime, jobId = null, sessionId = null, sceneEpoch = null, revision = null, meta = {} }) {
    const full = resolve(file);
    const rel = relative(this.dataDir, full);
    if (!rel || isAbsolute(rel) || rel.split(sep)[0] === '..') throw new BridgeError('PATH_DENIED', 'Artifacts must live in the service data folder.');
    const item = { handle: `a-${randomBytes(12).toString('hex')}`, kind, mime, bytes: statSync(full).size, sha256: sha256File(full),
      relPath: rel.split(sep).join('/'), path: full, jobId, sessionId, sceneEpoch, revision, createdAt: new Date().toISOString(), meta };
    this.items.push(item);
    if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
    writeJsonAtomic(this.indexFile, this.items);
    return item;
  }
  get(handle) {
    const item = this.items.find(a => a.handle === handle);
    if (!item || !existsSync(item.path)) return null;
    return item;
  }
  /** Read bytes after re-checking size and hash (files can change underneath the index). */
  read(handle, maxBytes = 8 * 1024 * 1024) {
    const item = this.get(handle);
    if (!item) throw new BridgeError('NOT_FOUND', 'Unknown artifact handle.');
    if (item.bytes > maxBytes) throw new BridgeError('TOO_LARGE', 'Artifact exceeds the inline size limit.');
    const data = readFileSync(item.path);
    if (createHash('sha256').update(data).digest('hex') !== item.sha256) throw new BridgeError('ARTIFACT_CHANGED', 'Artifact changed on disk since it was produced.');
    return data;
  }
}

/** Public shape of an artifact in tool results (no absolute path: the host maps handles). */
export const artifactView = a => a && ({ handle: a.handle, kind: a.kind, mime: a.mime, bytes: a.bytes, sha256: a.sha256, relPath: a.relPath,
  jobId: a.jobId, sessionId: a.sessionId, sceneEpoch: a.sceneEpoch, revision: a.revision, createdAt: a.createdAt, meta: a.meta });

/** Validate a value against the subset of JSON Schema used in tools.mjs. Returns an error string or null. */
export function validate(schema, value, at = 'arguments') {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.anyOf) return schema.anyOf.some(s => !validate(s, value, at)) ? null : `${at} does not match any allowed form.`;
  if (schema.enum && !schema.enum.includes(value)) return `${at} must be one of ${schema.enum.join(', ')}.`;
  const t = schema.type;
  if (t === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return `${at} must be an object.`;
    for (const key of schema.required || []) if (value[key] === undefined) return `${at}.${key} is required.`;
    for (const [key, v] of Object.entries(value)) {
      const sub = schema.properties?.[key];
      if (!sub) { if (schema.additionalProperties === false) return `${at}.${key} is not a known argument.`; continue; }
      const e = validate(sub, v, `${at}.${key}`); if (e) return e;
    }
    return null;
  }
  if (t === 'array') {
    if (!Array.isArray(value)) return `${at} must be an array.`;
    if (schema.minItems !== undefined && value.length < schema.minItems) return `${at} needs at least ${schema.minItems} items.`;
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${at} allows at most ${schema.maxItems} items.`;
    if (schema.items) for (let i = 0; i < value.length; i++) { const e = validate(schema.items, value[i], `${at}[${i}]`); if (e) return e; }
    return null;
  }
  if (t === 'string') {
    if (typeof value !== 'string') return `${at} must be a string.`;
    if (schema.minLength !== undefined && value.length < schema.minLength) return `${at} is too short.`;
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${at} is too long.`;
    return null;
  }
  if (t === 'number' || t === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value) || (t === 'integer' && !Number.isInteger(value))) return `${at} must be ${t === 'integer' ? 'an integer' : 'a number'}.`;
    if (schema.minimum !== undefined && value < schema.minimum) return `${at} must be >= ${schema.minimum}.`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${at} must be <= ${schema.maximum}.`;
    return null;
  }
  if (t === 'boolean' && typeof value !== 'boolean') return `${at} must be true or false.`;
  return null;
}

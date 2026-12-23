// Which Ollama models Nebula itself loaded. Ollama's /api/ps lists resident models by tag only, so a model that
// matches a configured Nebula tag may still belong to the user or another app. The ledger keeps the evidence
// Nebula has: whether the tag was already resident before Nebula's first request, and the expiry Ollama should
// report if Nebula made the last request (Ollama sets expires_at = end of the last request + its keep_alive).
// A resident model counts as Nebula's only when both agree. Everything else that matches a configured tag is
// ambiguous, and GPU handoffs treat ambiguous models as not Nebula's.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

export const ollamaTag = name => String(name ?? '').trim().replace(/:latest$/i, '');
const FOREVER = 2 ** 52;

/** keep_alive as milliseconds: 0 unloads, a negative value keeps the model forever, undefined is unknown. */
export function keepAliveMs(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') return value < 0 ? FOREVER : value * 1000;
  const text = String(value).trim();
  if (/^-/.test(text)) return FOREVER;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text) * 1000;
  let total = 0, matched = '';
  for (const [part, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)) {
    total += Number(amount) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[unit];
    matched += part;
  }
  return matched === text ? total : null;
}

export class OllamaLedger {
  /** `ps(host, signal)` resolves the resident models ({ name, digest, expiresAt }) or null when unknown. */
  constructor({ ps = null, now = Date.now, toleranceMs = 5000, file = null } = {}) {
    Object.assign(this, { ps, now, toleranceMs, file });
    this.entries = new Map();
    if (file) this.load();
  }

  key(host, name) { return String(host).replace(/\/+$/, '') + '\n' + ollamaTag(name); }
  entry(host, name) { return this.entries.get(this.key(host, name)) ?? null; }

  /**
   * Call before a Nebula request that may load `name`. Records 'owned' when the tag was not resident, 'shared' when
   * it was already loaded (by the user, another app, or an earlier Nebula session the ledger did not see).
   */
  async claim(host, name, signal = null) {
    if (!this.ps || !name) return;
    const current = this.entry(host, name);
    if (current && !(Number.isFinite(current.expires) && current.expires < this.now())) return;
    const resident = await this.ps(host, signal).catch(() => null);
    if (!resident) return;
    const model = resident.find(item => ollamaTag(item.name) === ollamaTag(name));
    this.entries.set(this.key(host, name), { host: String(host).replace(/\/+$/, ''), name: ollamaTag(name),
      state: model ? 'shared' : 'owned', digest: model?.digest ?? null, expires: null });
    this.save();
  }

  /** Call when a Nebula request for `name` finished: Ollama's expiry for the model now follows `keepAlive`. */
  used(host, name, keepAlive, { digest = null } = {}) {
    const entry = this.entry(host, name);
    if (!entry) return;
    const ms = keepAliveMs(keepAlive);
    if (ms === 0) return this.unloaded(host, name);
    entry.expires = ms === null ? null : ms >= FOREVER ? FOREVER : this.now() + ms;
    if (digest) entry.digest = digest;
    this.save();
  }

  unloaded(host, name) { if (this.entries.delete(this.key(host, name))) this.save(); }

  /** Ollama stopped or restarted: every model it had is gone, and so is Nebula's claim to it. */
  forget(host) {
    const prefix = String(host).replace(/\/+$/, '') + '\n';
    let changed = false;
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) { this.entries.delete(key); changed = true; }
    if (changed) this.save();
  }

  /**
   * Classify resident models: 'mine' (Nebula loaded it and made the last request), 'ambiguous' (matches a
   * configured tag, or Nebula's tag that something else has used or reloaded since) or 'foreign'.
   * Entries for models no longer resident are dropped. Returns a function name -> class, plus `why`.
   */
  classify(host, resident, configured = []) {
    const names = new Set(resident.map(model => ollamaTag(model.name)));
    const prefix = String(host).replace(/\/+$/, '') + '\n';
    let changed = false;
    for (const [key, entry] of this.entries)
      if (key.startsWith(prefix) && !names.has(entry.name)) { this.entries.delete(key); changed = true; }
    if (changed) this.save();
    const wanted = new Set([...configured].map(ollamaTag));
    const verdicts = new Map();
    for (const model of resident) {
      const name = ollamaTag(model.name), entry = this.entry(host, name);
      let verdict = wanted.has(name) ? 'ambiguous' : 'foreign', why = verdict === 'foreign' ? 'not a Nebula model' : 'no record that Nebula loaded it';
      if (entry?.state === 'shared') why = 'it was already loaded before Nebula used it';
      else if (entry?.state === 'owned') {
        const reported = Date.parse(model.expiresAt ?? '');
        if (entry.digest && model.digest && entry.digest !== model.digest) why = 'a different build of the tag was loaded since';
        else if (entry.expires === FOREVER) verdict = Number.isFinite(reported) && reported - this.now() < 100 * 365 * 864e5 ? 'ambiguous' : 'mine',
          why = verdict === 'mine' ? 'Nebula loaded it' : 'its expiry changed since Nebula\'s last request';
        else if (entry.expires !== null && Number.isFinite(reported) && Math.abs(reported - entry.expires) > this.toleranceMs)
          why = 'another program used it after Nebula';
        else verdict = 'mine', why = 'Nebula loaded it';
      }
      verdicts.set(name, { verdict, why });
    }
    const lookup = name => verdicts.get(ollamaTag(name))?.verdict ?? 'foreign';
    lookup.why = name => verdicts.get(ollamaTag(name))?.why ?? '';
    return lookup;
  }

  load() {
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'));
      for (const entry of Array.isArray(saved?.entries) ? saved.entries : [])
        if (entry?.host && entry?.name && (entry.state === 'owned' || entry.state === 'shared'))
          this.entries.set(this.key(entry.host, entry.name), { host: entry.host, name: ollamaTag(entry.name), state: entry.state,
            digest: entry.digest ?? null, expires: Number.isFinite(entry.expires) ? entry.expires : null });
    } catch { /* no ledger yet, or unreadable: start empty (everything configured is ambiguous) */ }
  }

  save() {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = this.file + '.tmp';
      writeFileSync(temp, JSON.stringify({ version: 1, entries: [...this.entries.values()] }));
      renameSync(temp, this.file);
    } catch { /* best effort: an unsaved ledger only makes the next session more conservative */ }
  }

  /** Persist to `file` (desktop): loads what an earlier session recorded. */
  attach(file) { this.file = file; this.entries.clear(); this.load(); return this; }
}

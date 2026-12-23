// Long-term memory: facts Gemma or the user saves, plus episodic summaries of finished tasks.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { bm25Scores, cosine, decodeVector, embed, embeddingModel, embeddingProfile, keywordScore, legacyEmbeddingModel, rrfCombine } from './embeddings.mjs';
import { isSecretContent, redact } from './pc-files.mjs';

const maxEntries = { fact: 1000, run: 1500, lesson: 500 };

/** A project folder as memory compares it: Windows paths are the same whatever their case or slashes. */
export function sameFolder(folder) {
  return String(folder ?? '').replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
}

/** Older task summaries matter less: up to 0.05 off the score after 90 days. Facts and lessons don't fade. */
function ageCost(entry, now = Date.now()) {
  if (entry.kind !== 'run') return 0;
  const days = (now - Date.parse(entry.created)) / 86400000;
  return Number.isFinite(days) ? 0.05 * Math.min(1, Math.max(0, days) / 90) : 0;
}

export class MemoryStore {
  constructor(file) {
    this.file = file;
    this.entries = [];
    this.writing = Promise.resolve();
  }

  async load() {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      // Each vector records the model that made it; older entries were made by nomic-embed-text.
      this.entries = data.map(entry => ({ ...entry, vector: entry.vector ? decodeVector(entry.vector) : null,
        vectorModel: entry.vector ? (entry.vectorModel || legacyEmbeddingModel) : null }));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Memory file unreadable:', error.message);
    }
    return this;
  }

  save() {
    const text = JSON.stringify(this.entries.map(entry => ({ ...entry, vector: entry.vector ? Buffer.from(entry.vector.buffer).toString('base64') : null })));
    this.writing = this.writing.catch(() => {}).then(async () => {
      await writeFile(this.file + '.tmp', text);
      await rename(this.file + '.tmp', this.file);
    });
    return this.writing;
  }

  list(kind) {
    return this.entries.filter(entry => !kind || entry.kind === kind)
      .map(({ id, kind: type, text, created, source, folder, model, verified }) => ({ id, kind: type, text, created, source, folder: folder || '', ...(model ? { model, verified } : {}) }))
      .sort((a, b) => b.created.localeCompare(a.created));
  }

  /**
   * folder ties the memory to one project; '' means it applies everywhere (preferences about the user, lessons).
   */
  async add(text, { kind = 'fact', source = '', folder = '', model = '', verified = false } = {}) {
    const clean = String(text).replace(/\s+/g, ' ').trim().slice(0, kind === 'run' ? 1500 : 600);
    if (!clean) throw new Error('Memory text is empty.');
    let vector = null;
    try { [vector] = await embed([clean], { kind: 'document' }); } catch { /* keyword fallback on search */ }
    if (vector && kind !== 'run') {
      const duplicate = this.entries.find(entry => entry.kind === kind && (entry.model || '') === model && sameFolder(entry.folder) === sameFolder(folder) && this.comparable(entry) && cosine(entry.vector, vector) > embeddingProfile.duplicate[kind === 'lesson' ? 'lesson' : 'fact']);
      if (duplicate) return { id: duplicate.id, duplicate: true };
    }
    const entry = { id: randomUUID(), kind, text: clean, created: new Date().toISOString(), source, ...(folder ? { folder } : {}), ...(model ? { model, verified: verified === true } : {}), vector, vectorModel: vector ? embeddingModel : null };
    this.entries.push(entry);
    const ofKind = this.entries.filter(item => item.kind === kind);
    if (ofKind.length > maxEntries[kind]) {
      const drop = new Set(ofKind.sort((a, b) => a.created.localeCompare(b.created)).slice(0, ofKind.length - maxEntries[kind]).map(item => item.id));
      this.entries = this.entries.filter(item => !drop.has(item.id));
    }
    await this.save();
    return { id: entry.id, duplicate: false };
  }

  /** Replace a memory's text (the user's correction), keeping its kind, project and date. */
  async update(id, text) {
    const entry = this.entries.find(item => item.id === id);
    if (!entry) throw new Error('That memory no longer exists.');
    const clean = String(text).replace(/\s+/g, ' ').trim().slice(0, entry.kind === 'run' ? 1500 : 600);
    if (!clean) throw new Error('Memory text is empty.');
    let vector = null;
    try { [vector] = await embed([clean], { kind: 'document' }); } catch { /* re-embedded later */ }
    Object.assign(entry, { text: clean, vector, vectorModel: vector ? embeddingModel : null });
    await this.save();
  }

  async remove(id) {
    const before = this.entries.length;
    this.entries = this.entries.filter(entry => entry.id !== id);
    if (this.entries.length !== before) await this.save();
  }

  /** True when the entry's vector was made by the current model and can be compared with new ones. */
  comparable(entry) {
    return Boolean(entry.vector) && entry.vectorModel === embeddingModel;
  }

  /**
   * Re-embed entries whose vector is missing or was made by another model, in the background after a model
   * change. Texts are not touched. Resolves with how many were updated; stops quietly if the model is not
   * available yet (search keeps using keyword scores for those entries meanwhile).
   */
  async reembed({ signal, batch = 32 } = {}) {
    const stale = this.entries.filter(entry => !this.comparable(entry));
    let updated = 0;
    for (let start = 0; start < stale.length; start += batch) {
      signal?.throwIfAborted();
      const group = stale.slice(start, start + batch);
      let vectors;
      try { vectors = await embed(group.map(entry => entry.text), { kind: 'document', signal }); } catch (error) { if (signal?.aborted) throw error; break; }
      group.forEach((entry, index) => { entry.vector = vectors[index]; entry.vectorModel = embeddingModel; });
      updated += group.length;
    }
    if (updated) await this.save();
    return updated;
  }

  /**
   * Best matches for a query: [{ id, kind, text, created, score }]. With a folder, memories of other projects are left
   * out and this project's own rank a little higher; without one, only memories that apply everywhere are used.
   */
  async search(query, { limit = 6, minScore = embeddingProfile.search, kind, folder = '', model = '' } = {}) {
    const here = sameFolder(folder);
    const pool = this.entries.filter(entry => (!kind || entry.kind === kind) && (!entry.folder || (here && sameFolder(entry.folder) === here)) &&
      !(entry.kind === 'lesson' && model && entry.model && entry.model !== model));
    if (!pool.length) return [];
    let queryVector = null;
    try { [queryVector] = await embed([query], { kind: 'query' }); } catch { /* fallback */ }

    const bm25 = bm25Scores(query, pool.map(entry => entry.text));
    const bm25Ranked = pool.map((_, i) => i).filter(i => bm25[i] > 0).sort((a, b) => bm25[b] - bm25[a]);
    const vecRanked = queryVector
      ? pool.map((entry, i) => ({ i, s: this.comparable(entry) ? cosine(queryVector, entry.vector) : -1 }))
          .filter(x => x.s > 0).sort((a, b) => b.s - a.s).map(x => x.i)
      : [];
    const fused = rrfCombine([
      ...(vecRanked.length ? [{ indices: vecRanked, weight: 1.0 }] : []),
      ...(bm25Ranked.length ? [{ indices: bm25Ranked, weight: 0.85 }] : [])
    ]);
    const maxRrf = Math.max(0, ...fused.values()) || 1;

    return pool.map((entry, i) => {
      const kw = keywordScore(query, entry.text);
      const normBm25 = bm25[i] > 0 ? bm25[i] / (bm25[i] + 1.5) : 0;
      const rrfBoost = fused.has(i) ? 0.06 * (fused.get(i) / maxRrf) : 0;
      const base = queryVector && this.comparable(entry)
        ? cosine(queryVector, entry.vector) + 0.12 * normBm25 + 0.06 * kw + rrfBoost
        : embeddingProfile.keywordBase + 0.35 * kw + 0.25 * normBm25;
      return { entry, score: base + (entry.folder ? 0.03 : 0) - ageCost(entry) };
    }).filter(item => item.score >= minScore).sort((a, b) => b.score - a.score).slice(0, limit)
      .map(({ entry, score }) => ({ id: entry.id, kind: entry.kind, text: entry.text, created: entry.created.slice(0, 10), score: Math.round(score * 1000) / 1000 }));
  }

  agentTools(source = '', folder = '', model = '') {
    return [{
      risk: 'read',
      definition: { type: 'function', function: {
        name: 'memory_save',
        description: 'Save a durable fact for future chats: a user preference, a project detail, or a lesson learned (for example a fix that worked). One self-contained sentence. Do not save secrets or passwords.' +
          (folder ? ' It is kept for this project unless everywhere is true: set everywhere for facts about the user (preferences, habits), not about this project.' : ''),
        parameters: { type: 'object', properties: { fact: { type: 'string', minLength: 3, maxLength: 600 }, everywhere: { type: 'boolean' } }, required: ['fact'], additionalProperties: false }
      } },
      run: async ({ fact, everywhere }) => {
        if (/\b(?:password|passwd|secret|api[_ -]?key|private key|seed phrase|token)\b\s*[:=]/i.test(fact) || isSecretContent(fact) || redact(fact) !== fact) throw new Error('Refusing to store something that looks like a secret.');
        const result = await this.add(fact, { kind: 'fact', source, folder: everywhere === true ? '' : folder });
        return { data: { saved: !result.duplicate, note: result.duplicate ? 'A matching memory already exists.' : 'Saved.' } };
      }
    }, {
      risk: 'read',
      definition: { type: 'function', function: {
        name: 'memory_search',
        description: 'Search long-term memory (saved facts and summaries of past tasks) for anything relevant.',
        parameters: { type: 'object', properties: { query: { type: 'string', minLength: 2, maxLength: 300 } }, required: ['query'], additionalProperties: false }
      } },
      run: async ({ query }) => ({ data: { results: await this.search(query, { limit: 8, minScore: embeddingProfile.searchTool, folder, model }) } })
    }, {
      // Removing a memory asks the user first: it may be something they added themselves.
      risk: 'write',
      describe: ({ id }) => ({ title: 'Forget a memory', detail: this.entries.find(item => item.id === id)?.text ?? 'Unknown memory ' + id, undoable: false }),
      definition: { type: 'function', function: {
        name: 'memory_forget',
        description: 'Forget a saved memory that is wrong or out of date, by its id from memory_search, for example after the user corrects a preference. Save the corrected fact with memory_save afterwards.',
        parameters: { type: 'object', properties: { id: { type: 'string', minLength: 8, maxLength: 64 } }, required: ['id'], additionalProperties: false }
      } },
      run: async ({ id }) => {
        const entry = this.entries.find(item => item.id === id);
        if (!entry) throw new Error('No memory has that id. Use memory_search to find it.');
        await this.remove(id);
        return { data: { forgotten: entry.text } };
      }
    }];
  }
}

/** Episodic summary of a finished task, stored for future recall. */
export function runSummary(task, answer, toolNames) {
  const tools = [...new Set(toolNames)].slice(0, 12).join(', ');
  return 'Past task: ' + task.replace(/\s+/g, ' ').slice(0, 400) + ' | Tools: ' + (tools || 'none') + ' | Outcome: ' + answer.replace(/\s+/g, ' ').slice(0, 800);
}

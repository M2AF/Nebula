// Local embeddings through Ollama plus a small persistent vector cache and keyword fallback.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ollamaHost } from './ollama-host.mjs';
import { unslothRuntime } from './unsloth-runtime.mjs';
import { ollamaLedger } from './ollama.mjs';

/**
 * Each embedding model needs its own task wording, and scores on its own scale, so the cut-offs that decide
 * "close enough" belong to the model. The embeddinggemma values were measured on this app's skills, code and
 * memory-style questions against the nomic-embed-text values they replace, letting through as many right
 * answers with fewer wrong ones:
 *  autoSkill - a skill loads into the prompt on its own; recall - a memory is added to a chat;
 *  search / searchTool - memory search from the app and from Gemma's memory_search tool;
 *  duplicate - a new memory this close to an old one is not saved again;
 *  keywordBase, skillKeywordScale - keyword-only scores when the model is unavailable, on the same scale.
 */
export const embeddingProfiles = Object.freeze({
  'embeddinggemma': Object.freeze({
    prompts: { query: 'task: search result | query: ', document: 'title: none | text: ' },
    autoSkill: 0.45, recall: 0.35, search: 0.3, searchTool: 0.25, duplicate: { fact: 0.92, lesson: 0.88 },
    keywordBase: 0.15, skillKeywordScale: 0.5
  }),
  'nomic-embed-text': Object.freeze({
    prompts: { query: 'search_query: ', document: 'search_document: ' },
    autoSkill: 0.72, recall: 0.62, search: 0.55, searchTool: 0.5, duplicate: { fact: 0.96, lesson: 0.92 },
    keywordBase: 0.4, skillKeywordScale: 0.8
  })
});
export let embeddingModel = 'embeddinggemma';
export let embeddingProfile = embeddingProfiles.embeddinggemma;
let embeddingBackend = { backend: 'ollama', model: 'google/embeddinggemma-300m' };
let embeddingRevision = 0;
export function setEmbeddingBackend({ backend = 'ollama', model = 'google/embeddinggemma-300m' } = {}) {
  if (embeddingBackend.backend !== backend || embeddingBackend.model !== model) embeddingRevision++;
  embeddingBackend = { backend, model };
  // Provider/model identity prevents comparing vectors made by different embedding models.
  embeddingModel = backend === 'unsloth' ? 'unsloth:' + model : 'embeddinggemma';
  embeddingProfile = backend === 'unsloth' && /^(?:ollama\/)?nomic-embed-text(?::latest)?$/.test(model)
    ? embeddingProfiles['nomic-embed-text'] : embeddingProfiles.embeddinggemma;
}
/** The model that made vectors saved before files recorded one. */
export const legacyEmbeddingModel = 'nomic-embed-text';
let cpuOnly = false;
export function setEmbeddingCpuOnly(value) { cpuOnly = value === true; }

function normalize(vector) {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum) || 1;
  return Float32Array.from(vector, value => value / length);
}

/**
 * A saved base64 vector back as numbers. Node can decode small buffers into a slice of a shared pool, so the
 * bytes are copied from the buffer's own offset rather than from the start of its backing memory.
 */
export function decodeVector(base64) {
  const bytes = Buffer.from(base64, 'base64');
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
}

export function cosine(a, b) {
  let dot = 0;
  for (let index = 0; index < a.length; index++) dot += a[index] * b[index];
  return dot;
}

export function hashText(text) {
  return createHash('sha256').update(text).digest('base64url').slice(0, 22);
}

/** Embed texts with the model's own task wording. Returns unit-length vectors. */
export async function embed(texts, { kind = 'document', model = embeddingModel, host = ollamaHost(), signal } = {}) {
  const revision = embeddingRevision, backend = { ...embeddingBackend };
  const prompt = (embeddingProfiles[model] ?? embeddingProfile).prompts[kind];
  const vectors = [];
  for (let start = 0; start < texts.length; start += 32) {
    const batch = texts.slice(start, start + 32).map(text => prompt + text.slice(0, 1800));
    if (backend.backend === 'unsloth') {
      const identity = model.startsWith('unsloth:') ? model.slice('unsloth:'.length) : backend.model;
      const fresh = await unslothRuntime.embeddings({ model: identity, input: batch, signal });
      if (revision !== embeddingRevision) throw new Error('Embedding backend changed; retry the search.');
      vectors.push(...fresh.map(normalize));
      continue;
    }
    const timeout = AbortSignal.timeout(120000);
    await ollamaLedger.claim(host, model, signal);
    const response = await fetch(host + '/api/embed', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: batch, keep_alive: '30m', ...(cpuOnly ? { options: { num_gpu: 0 } } : {}) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    const result = await response.json().catch(() => ({}));
    ollamaLedger.used(host, model, '30m');
    if (revision !== embeddingRevision) throw new Error('Embedding backend changed; retry the search.');
    if (!response.ok || !Array.isArray(result.embeddings)) throw new Error('Embedding failed: ' + (result.error || response.status));
    vectors.push(...result.embeddings.map(normalize));
  }
  return vectors;
}

const stopWords = new Set('a an and are as at be by can do for from has have how i in is it me my of on or our so that the this to use using was we what when where which with you your'.split(' '));
export function tokens(text) {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9+#.-]*/g) || []).filter(word => word.length > 1 && !stopWords.has(word));
}

/**
 * Code- and error-aware tokenizer for BM25: keeps full identifiers (e.g. `af_nicole`, `package-windows.mjs`, `EINVAL`)
 * AND splits camelCase / snake_case / kebab-case sub-tokens so both exact symbols and prose queries match.
 */
export function codeTokens(text) {
  const raw = String(text || '').match(/[A-Za-z0-9][A-Za-z0-9_+#./:-]*/g) || [];
  const out = [];
  for (const part of raw) {
    const lower = part.toLowerCase();
    if (lower.length > 1 && !stopWords.has(lower)) out.push(lower);
    // Split camelCase and separators into sub-terms when compound
    const subs = part
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(/[^A-Za-z0-9+#]+/)
      .map(s => s.toLowerCase())
      .filter(s => s.length > 1 && s !== lower && !stopWords.has(s));
    for (const sub of subs) out.push(sub);
  }
  return out;
}

/**
 * Okapi BM25 scores for a query across an array of document strings (zero dependencies).
 * Rare technical terms (error codes, flags, filenames) receive strong IDF weight.
 */
export function bm25Scores(query, documents, { k1 = 1.5, b = 0.75, tokenize = codeTokens } = {}) {
  const qTerms = [...new Set(tokenize(query))];
  const N = documents.length;
  if (!qTerms.length || !N) return new Array(N).fill(0);

  const docTermFreqs = new Array(N);
  const docLengths = new Array(N);
  const df = new Map();
  let totalLen = 0;

  for (let i = 0; i < N; i++) {
    const terms = tokenize(documents[i]);
    docLengths[i] = terms.length;
    totalLen += terms.length;
    const tf = new Map();
    for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
    docTermFreqs[i] = tf;
    for (const q of qTerms) {
      if (tf.has(q)) df.set(q, (df.get(q) || 0) + 1);
    }
  }

  const avgdl = totalLen / N || 1;
  const idf = new Map();
  for (const q of qTerms) {
    const n = df.get(q) || 0;
    if (n > 0) idf.set(q, Math.log(1 + (N - n + 0.5) / (n + 0.5)));
  }

  const scores = new Array(N).fill(0);
  for (let i = 0; i < N; i++) {
    const tf = docTermFreqs[i];
    const dl = docLengths[i];
    let sum = 0;
    for (const q of qTerms) {
      const f = tf.get(q);
      if (!f) continue;
      const w = idf.get(q) || 0;
      sum += w * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (dl / avgdl))));
    }
    scores[i] = sum;
  }
  return scores;
}

/**
 * Reciprocal Rank Fusion (RRF): combines multiple ranked index lists without needing score calibration.
 * Each entry in `rankedLists` is `{ indices: number[], weight?: number }`. Returns a Map<index, score>.
 */
export function rrfCombine(rankedLists, { k = 60 } = {}) {
  const totals = new Map();
  for (const list of rankedLists) {
    const weight = list.weight ?? 1;
    const items = list.indices || [];
    for (let rank = 0; rank < items.length; rank++) {
      const idx = items[rank];
      totals.set(idx, (totals.get(idx) || 0) + weight / (k + rank + 1));
    }
  }
  return totals;
}

/** Keyword overlap score in [0, 1], used when embeddings are unavailable. */
export function keywordScore(query, text) {
  const wanted = new Set(tokens(query));
  if (!wanted.size) return 0;
  const have = new Set(tokens(text));
  let hits = 0;
  for (const word of wanted) if (have.has(word) || [...have].some(other => other.length > 4 && (other.startsWith(word) || word.startsWith(other)))) hits++;
  return hits / wanted.size;
}

/** Score texts against a query (embeddings with keyword fallback). Returns scores in input order. */
export async function relevance(query, texts, cache, signal) {
  try {
    const [queryVector] = await embed([query], { kind: 'query', signal });
    const vectors = await cache.vectors(texts, { signal });
    await cache.save();
    return vectors.map((vector, index) => cosine(queryVector, vector) + 0.15 * keywordScore(query, texts[index]));
  } catch (error) {
    if (signal?.aborted) throw error;
    return texts.map(text => keywordScore(query, text));
  }
}

/**
 * Persistent map of content hash -> vector, made by one embedding model. The file records the model
 * ({ model, vectors }); a file from another model (or the older flat format, which was nomic-embed-text) is
 * dropped on load, because vectors from two models cannot be compared, and is rebuilt as texts are used.
 */
export class VectorCache {
  constructor(file, { model } = {}) {
    this.file = file;
    this.explicitModel = model;
    this.loadedModel = this.model;
    this.entries = new Map();
    this.dirty = false;
    this.writing = Promise.resolve();
  }
  get model() { return this.explicitModel ?? embeddingModel; }

  async load() {
    if (!this.file) return this;
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      const model = typeof data?.model === 'string' && data.vectors ? data.model : legacyEmbeddingModel;
      if (model !== this.model) { this.dirty = true; return this; }
      for (const [key, value] of Object.entries(data.vectors)) this.entries.set(key, decodeVector(value));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Vector cache unreadable, rebuilding:', error.message);
    }
    return this;
  }

  /** Return vectors for texts, embedding only those missing from the cache. */
  async vectors(texts, options) {
    if (this.loadedModel !== this.model) { this.entries.clear(); this.loadedModel = this.model; this.dirty = true; }
    const keys = texts.map(hashText);
    const missing = [...new Set(keys.map((key, index) => this.entries.has(key) ? -1 : index).filter(index => index >= 0))];
    if (missing.length) {
      const fresh = await embed(missing.map(index => texts[index]), { ...options, model: this.model, kind: 'document' });
      missing.forEach((index, position) => this.entries.set(keys[index], fresh[position]));
      this.dirty = true;
    }
    return keys.map(key => this.entries.get(key));
  }

  async save() {
    if (this.loadedModel !== this.model) { this.entries.clear(); this.loadedModel = this.model; this.dirty = true; }
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    const data = { model: this.model, vectors: Object.fromEntries([...this.entries].map(([key, vector]) => [key, Buffer.from(vector.buffer).toString('base64')])) };
    this.writing = this.writing.catch(() => {}).then(async () => {
      await writeFile(this.file + '.tmp', JSON.stringify(data));
      await rename(this.file + '.tmp', this.file);
    });
    return this.writing;
  }
}

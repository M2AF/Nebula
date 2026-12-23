// Local full coding-transcript memory inspired by Hugging Face Funes & recall-eval:
// Deterministically indexes TranscriptStore runs into compact exchange-level chunks (tool calls,
// errors, commands, file edits, and resolutions) with hybrid Okapi BM25 + embeddinggemma RRF search
// and two-stage retrieval (transcript_recall -> transcript_get) to keep context windows lean.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  bm25Scores, cosine, decodeVector, embed, embeddingModel, legacyEmbeddingModel, rrfCombine
} from './embeddings.mjs';
import { sameFolder } from './memory.mjs';
import { redact } from './pc-files.mjs';

const INDEX_VERSION = 1;
const MAX_CHUNKS = 8000;
const TARGET_EXCHANGE_CHARS = 2200;
const MAX_CHUNK_TEXT = 4500;
const SNIPPET_CHARS = 280;

const cleanText = text => redact(String(text || '')).replace(/\r\n?/g, '\n').trim();

function compactSnippet(text, max = SNIPPET_CHARS) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat;
}

function summarizeArgs(raw) {
  if (raw === undefined || raw === null) return '';
  const str = typeof raw === 'string' ? raw : JSON.stringify(raw);
  return cleanText(str).slice(0, 320);
}

/**
 * Deterministically split one TranscriptStore run record into searchable exchange chunks.
 * Chunk 0 holds the task + tools + final answer overview; subsequent chunks hold tool-call/result
 * exchanges (commands, error messages, file edits, diagnoses) so exact fixes remain findable.
 */
export function extractExchanges(record) {
  if (!record || typeof record.id !== 'string' || record.rating === 'down') return [];
  const task = cleanText(record.task || '').slice(0, 1200);
  const answer = cleanText(record.answer || '').slice(0, 2000);
  const folder = typeof record.folder === 'string' ? record.folder : '';
  const created = typeof record.created === 'string' ? record.created : new Date().toISOString();
  const tools = Array.isArray(record.tools) ? record.tools.slice(0, 24) : [];
  const failed = Number(record.failures) || 0;
  const rating = record.rating || null;

  const chunks = [];
  const pushChunk = (body, label) => {
    const text = cleanText(body).slice(0, MAX_CHUNK_TEXT);
    if (!text) return;
    const idx = chunks.length;
    chunks.push({
      id: `${record.id}#${idx}`,
      runId: record.id,
      idx,
      label,
      created,
      folder,
      task: task.slice(0, 200),
      tools,
      failed,
      rating,
      snippet: compactSnippet(label === 'overview' ? `${task} — ${answer || text}` : text),
      text,
      vector: null,
      vectorModel: null
    });
  };

  // Chunk 0: Task & outcome overview
  const overviewParts = [];
  if (task) overviewParts.push('Task: ' + task);
  if (folder) overviewParts.push('Folder: ' + folder);
  if (tools.length) overviewParts.push('Tools: ' + tools.join(', '));
  if (failed > 0) overviewParts.push(`Tool failures: ${failed}`);
  if (answer) overviewParts.push('Outcome: ' + answer);
  pushChunk(overviewParts.join('\n'), 'overview');

  // Subsequent chunks: tool-call + tool-output exchanges grouped to TARGET_EXCHANGE_CHARS
  const messages = Array.isArray(record.messages) ? record.messages : [];
  const turns = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'assistant') {
      const lines = [];
      const content = cleanText(msg.content || '').slice(0, 600);
      if (content) lines.push('Assistant: ' + content);
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const name = tc?.function?.name || 'tool';
          const args = summarizeArgs(tc?.function?.arguments);
          lines.push(`Call ${name}(${args})`);
        }
      }
      if (lines.length) turns.push(lines.join('\n'));
    } else if (msg.role === 'tool') {
      const name = msg.tool_name || 'tool';
      const out = cleanText(msg.content || '').slice(0, 1400);
      if (out) turns.push(`Result [${name}]: ${out}`);
    }
  }

  let bucket = [];
  let bucketLen = 0;
  const flushBucket = () => {
    if (!bucket.length) return;
    const header = task ? `Task: ${task.slice(0, 160)}\n` : '';
    pushChunk(header + bucket.join('\n'), 'exchange');
    bucket = [];
    bucketLen = 0;
  };
  for (const line of turns) {
    if (bucket.length && bucketLen + line.length + 1 > TARGET_EXCHANGE_CHARS) {
      flushBucket();
    }
    bucket.push(line);
    bucketLen += line.length + 1;
  }
  flushBucket();

  return chunks;
}

function recencyBonus(created, now = Date.now()) {
  const days = (now - Date.parse(created)) / 86400000;
  if (!Number.isFinite(days) || days < 0) return 0;
  // Gentle recency preference: up to +0.04 for sessions from today, fading smoothly over 90 days.
  return 0.04 * (1 - Math.min(1, days / 90));
}

export class TranscriptMemory {
  constructor({ indexFile, transcriptStore }) {
    this.indexFile = indexFile;
    this.transcriptStore = transcriptStore;
    this.chunks = [];
    this.indexedRuns = new Set();
    this.writing = Promise.resolve();
    this.syncedOnce = false;
    this.loaded = false;
    this.loading = null;
  }

  async load() {
    if (this.loaded) return this;
    this.loading ??= (async () => {
      try {
        const raw = JSON.parse(await readFile(this.indexFile, 'utf8'));
        if (raw && raw.version === INDEX_VERSION && Array.isArray(raw.chunks)) {
          this.chunks = raw.chunks.map(c => ({
            ...c,
            vector: c.vector ? decodeVector(c.vector) : null,
            vectorModel: c.vector ? (c.vectorModel || legacyEmbeddingModel) : null
          }));
          this.indexedRuns = new Set(Array.isArray(raw.indexedRuns) ? raw.indexedRuns : this.chunks.map(c => c.runId));
        }
      } catch (error) {
        if (error.code !== 'ENOENT') console.error('Transcript index unreadable:', error.message);
      }
      this.loaded = true;
      return this;
    })();
    return this.loading;
  }

  save() {
    if (!this.indexFile) return Promise.resolve();
    const payload = JSON.stringify({
      version: INDEX_VERSION,
      indexedRuns: [...this.indexedRuns],
      chunks: this.chunks.map(c => ({
        ...c,
        vector: c.vector ? Buffer.from(c.vector.buffer).toString('base64') : null
      }))
    });
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(dirname(this.indexFile), { recursive: true });
      const tmp = this.indexFile + '.tmp';
      await writeFile(tmp, payload);
      await rename(tmp, this.indexFile);
    });
    return this.writing;
  }

  comparable(chunk) {
    return Boolean(chunk.vector) && chunk.vectorModel === embeddingModel;
  }

  prune() {
    if (this.chunks.length <= MAX_CHUNKS) return;
    // Keep newest chunks; preserve thumbs-up chunks preferentially.
    const sorted = [...this.chunks].sort((a, b) => {
      const aUp = a.rating === 'up' ? 1 : 0;
      const bUp = b.rating === 'up' ? 1 : 0;
      if (aUp !== bUp) return bUp - aUp;
      return b.created.localeCompare(a.created);
    });
    this.chunks = sorted.slice(0, MAX_CHUNKS);
    const alive = new Set(this.chunks.map(c => c.runId));
    for (const runId of [...this.indexedRuns]) if (!alive.has(runId)) this.indexedRuns.delete(runId);
  }

  /** Deterministically index a single freshly saved run record right away. */
  async indexRecord(record, { embedNow = false, signal } = {}) {
    await this.load();
    if (!record?.id) return 0;
    this.chunks = this.chunks.filter(c => c.runId !== record.id);
    if (record.rating === 'down') {
      this.indexedRuns.delete(record.id);
      await this.save();
      return 0;
    }
    const fresh = extractExchanges(record);
    if (embedNow && fresh.length) {
      try {
        const vectors = await embed(fresh.map(c => c.text), { kind: 'document', signal });
        fresh.forEach((c, i) => { c.vector = vectors[i]; c.vectorModel = embeddingModel; });
      } catch { /* BM25 works immediately; background reembed fills vectors later */ }
    }
    this.chunks.push(...fresh);
    this.indexedRuns.add(record.id);
    this.prune();
    await this.save();
    return fresh.length;
  }

  async removeRun(runId) {
    await this.load();
    const before = this.chunks.length;
    this.chunks = this.chunks.filter(c => c.runId !== runId);
    this.indexedRuns.delete(runId);
    if (this.chunks.length !== before) await this.save();
  }

  /** Catch up with all runs currently stored in TranscriptStore (O(1) incremental via filename scan; zero LLM calls). */
  async sync({ force = false, embedNew = false, signal } = {}) {
    await this.load();
    if (!this.transcriptStore) return { addedRuns: 0, addedChunks: 0 };
    if (this.syncedOnce && !force) return { addedRuns: 0, addedChunks: 0 };

    const idsOnDisk = typeof this.transcriptStore.listIds === 'function'
      ? await this.transcriptStore.listIds()
      : (await this.transcriptStore.list()).map(r => r?.id).filter(Boolean);
    const validIds = new Set(idsOnDisk);
    let addedRuns = 0;
    let addedChunks = 0;
    let dirty = false;

    for (const id of idsOnDisk) {
      if (!force && this.indexedRuns.has(id)) continue;
      let record;
      try { record = await this.transcriptStore.get(id); } catch { continue; }
      if (!record?.id) continue;
      if (record.rating === 'down') {
        validIds.delete(id);
        continue;
      }
      this.chunks = this.chunks.filter(c => c.runId !== record.id);
      const fresh = extractExchanges(record);
      this.chunks.push(...fresh);
      this.indexedRuns.add(record.id);
      addedRuns++;
      addedChunks += fresh.length;
      dirty = true;
      // Yield briefly so large catch-ups never block the Electron UI thread.
      if (addedRuns % 8 === 0) await new Promise(r => setImmediate(r));
    }

    // Remove stale chunks for pruned or thumbs-down runs.
    const before = this.chunks.length;
    this.chunks = this.chunks.filter(c => validIds.has(c.runId));
    for (const id of [...this.indexedRuns]) if (!validIds.has(id)) { this.indexedRuns.delete(id); dirty = true; }
    if (this.chunks.length !== before) dirty = true;

    this.syncedOnce = true;
    if (dirty) {
      this.prune();
      await this.save();
    }
    if (embedNew) await this.reembed({ signal });
    return { addedRuns, addedChunks };
  }

  /** Background vector catch-up with embeddinggemma; small yielded batches so UI dragging stays smooth. */
  async reembed({ signal, batch = 8, maxItems = 48 } = {}) {
    await this.load();
    const stale = this.chunks.filter(c => !this.comparable(c)).slice(-maxItems);
    let updated = 0;
    for (let i = 0; i < stale.length; i += batch) {
      signal?.throwIfAborted();
      const group = stale.slice(i, i + batch);
      let vectors;
      try {
        vectors = await embed(group.map(c => c.text), { kind: 'document', signal });
      } catch (error) {
        if (signal?.aborted) throw error;
        break;
      }
      group.forEach((c, idx) => { c.vector = vectors[idx]; c.vectorModel = embeddingModel; });
      updated += group.length;
      await new Promise(r => setImmediate(r));
    }
    if (updated) await this.save();
    return updated;
  }

  stats() {
    const runs = new Set(this.chunks.map(c => c.runId)).size;
    const embedded = this.chunks.filter(c => this.comparable(c)).length;
    return { runs, exchanges: this.chunks.length, embedded };
  }

  /**
   * Stage 1 retrieval: hybrid BM25 + embeddinggemma Reciprocal Rank Fusion (RRF).
   * Returns compact snippets + chunk IDs so the agent can inspect exact matches via get().
   */
  async recall(query, { folder = '', projectOnly = false, limit = 6, useEmbeddings = true } = {}) {
    await this.sync();
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery || !this.chunks.length) return [];

    const here = sameFolder(folder);
    const pool = projectOnly && here
      ? this.chunks.filter(c => c.folder && sameFolder(c.folder) === here)
      : this.chunks;
    if (!pool.length) return [];

    const bm25 = bm25Scores(cleanQuery, pool.map(c => c.text));
    const bm25Ranked = pool.map((_, i) => i).filter(i => bm25[i] > 0).sort((a, b) => bm25[b] - bm25[a]);

    let queryVector = null;
    const hasComparable = useEmbeddings && pool.some(c => this.comparable(c));
    if (hasComparable) {
      try { [queryVector] = await embed([cleanQuery], { kind: 'query' }); } catch { /* BM25 fallback */ }
    }

    const vecSims = new Array(pool.length).fill(0);
    const vecRanked = [];
    if (queryVector) {
      for (let i = 0; i < pool.length; i++) {
        if (!this.comparable(pool[i])) continue;
        const sim = cosine(queryVector, pool[i].vector);
        vecSims[i] = sim;
        if (sim >= 0.22) vecRanked.push(i);
      }
      vecRanked.sort((a, b) => vecSims[b] - vecSims[a]);
    }

    const candidates = new Set([...bm25Ranked.slice(0, 40), ...vecRanked.slice(0, 40)]);
    if (!candidates.size) return [];

    const fused = rrfCombine([
      ...(bm25Ranked.length ? [{ indices: bm25Ranked.slice(0, 40), weight: 1.0 }] : []),
      ...(vecRanked.length ? [{ indices: vecRanked.slice(0, 40), weight: 1.0 }] : [])
    ]);
    const maxRrf = Math.max(0, ...fused.values()) || 1;

    const scored = [...candidates].map(i => {
      const c = pool[i];
      const sameProj = here && c.folder && sameFolder(c.folder) === here;
      const rrfNorm = (fused.get(i) || 0) / maxRrf;
      const normBm25 = bm25[i] > 0 ? bm25[i] / (bm25[i] + 2.0) : 0;
      const score = 0.55 * rrfNorm + 0.25 * normBm25 + 0.20 * Math.max(0, vecSims[i])
        + (sameProj ? 0.08 : 0)
        + (c.rating === 'up' ? 0.03 : 0)
        + recencyBonus(c.created);
      return { chunk: c, score };
    });

    // Deduplicate: at most 2 chunks from the same run so results span multiple past sessions.
    scored.sort((a, b) => b.score - a.score);
    const perRun = new Map();
    const out = [];
    const cap = Math.max(1, Math.min(12, Number(limit) || 6));
    for (const item of scored) {
      const count = perRun.get(item.chunk.runId) || 0;
      if (count >= 2) continue;
      perRun.set(item.chunk.runId, count + 1);
      out.push({
        id: item.chunk.id,
        runId: item.chunk.runId,
        created: item.chunk.created.slice(0, 10),
        folder: item.chunk.folder || '',
        task: item.chunk.task,
        label: item.chunk.label,
        tools: item.chunk.tools,
        failed: item.chunk.failed,
        score: Math.round(item.score * 1000) / 1000,
        snippet: item.chunk.snippet
      });
      if (out.length >= cap) break;
    }
    return out;
  }

  /**
   * Stage 2 retrieval: return the exact full exchange text for a chunk ID returned by recall().
   */
  async get(chunkId, { offset = 0, limit = 4000 } = {}) {
    await this.sync();
    const chunk = this.chunks.find(c => c.id === chunkId);
    if (!chunk) throw new Error('Transcript exchange not found: ' + chunkId);
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    const size = Math.max(200, Math.min(MAX_CHUNK_TEXT, Math.floor(Number(limit) || 4000)));
    const runChunks = this.chunks.filter(c => c.runId === chunk.runId).sort((a, b) => a.idx - b.idx);
    const pos = runChunks.findIndex(c => c.id === chunk.id);
    return {
      id: chunk.id,
      runId: chunk.runId,
      created: chunk.created.slice(0, 10),
      folder: chunk.folder || '',
      task: chunk.task,
      label: chunk.label,
      tools: chunk.tools,
      failed: chunk.failed,
      totalChars: chunk.text.length,
      offset: start,
      more: start + size < chunk.text.length,
      prevId: pos > 0 ? runChunks[pos - 1].id : null,
      nextId: pos >= 0 && pos + 1 < runChunks.length ? runChunks[pos + 1].id : null,
      text: chunk.text.slice(start, start + size)
    };
  }

  agentTools(folder = '') {
    return [{
      risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'transcript_recall',
          description: 'Search past Nebula coding sessions (full transcripts: commands, stack traces, errors, file edits, and fixes) using hybrid BM25 + semantic search. Returns compact snippets and chunk IDs — call transcript_get on a chunk ID only when you need the exact details.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', minLength: 2, maxLength: 300, description: 'What to look up (error message, symbol, decision, file, or past fix).' },
              projectOnly: { type: 'boolean', description: 'Only search sessions from the current workspace folder.' },
              limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Number of snippets to return (default 6).' }
            },
            required: ['query'],
            additionalProperties: false
          }
        }
      },
      run: async ({ query, projectOnly = false, limit = 6 }) => ({
        data: {
          results: await this.recall(query, { folder, projectOnly: projectOnly === true, limit }),
          stats: this.stats()
        }
      })
    }, {
      risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'transcript_get',
          description: 'Fetch the exact full exchange (commands, error output, file edits, resolution) for a chunk ID returned by transcript_recall.',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 3, maxLength: 80, description: 'Chunk ID from transcript_recall (e.g. "<run-uuid>#1").' },
              offset: { type: 'integer', minimum: 0, description: 'Optional character offset for long exchanges.' }
            },
            required: ['id'],
            additionalProperties: false
          }
        }
      },
      run: async ({ id, offset = 0 }) => ({ data: await this.get(id, { offset }) })
    }];
  }
}

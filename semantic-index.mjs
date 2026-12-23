// Lazy semantic index over a workspace folder's text files, refreshed incrementally by mtime and size.
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { cosine, embed, embeddingModel, hashText, keywordScore, VectorCache } from './embeddings.mjs';
import { gitignore, isProtected, isSecretContent, redact } from './pc-files.mjs';

const textExtensions = new Set(('.md .mdx .txt .rst .js .mjs .cjs .jsx .ts .tsx .json .jsonc .yml .yaml .toml .ini .cfg .env.example ' +
  '.py .rb .go .rs .java .kt .kts .swift .c .h .cc .cpp .hpp .cs .fs .php .lua .sh .ps1 .bat .sql .graphql .gql .proto ' +
  '.html .htm .css .scss .sass .less .vue .svelte .astro .xml .svg .csv .tex .r .dart .scala .ex .exs .erl .hs .ml .zig .sol .move .aiken .gd').split(' '));
const skipped = new Set(['.git', 'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', 'target', 'coverage', '__pycache__', '.venv', 'venv', '.cache', '.turbo']);
const maxFiles = 2500;
const maxChunks = 4000;
const maxFileBytes = 400000;

function chunkText(text, size = 1400, overlap = 200) {
  const lines = text.split(/\r?\n/);
  const chunks = [];
  let start = 0;
  while (start < lines.length) {
    let length = 0;
    let end = start;
    while (end < lines.length && (length < size || end === start)) length += lines[end++].length + 1;
    chunks.push({ line: start + 1, text: lines.slice(start, end).join('\n') });
    if (end >= lines.length) break;
    let back = end;
    let kept = 0;
    while (back > start + 1 && kept < overlap) kept += lines[--back].length + 1;
    start = back;
  }
  return chunks;
}

export class SemanticIndex {
  constructor(cacheFile) {
    this.cache = new VectorCache(cacheFile);
    this.loaded = false;
    this.roots = new Map();
  }

  async files(root) {
    const found = [];
    // What the project's .gitignore ignores (build output, vendored code) is left out, so it can't crowd out real files.
    const ignored = await gitignore(root);
    const walk = async (directory, depth) => {
      if (depth > 10 || found.length >= maxFiles) return;
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        if (found.length >= maxFiles) return;
        if (skipped.has(entry.name) || (entry.name.startsWith('.') && entry.name !== '.github')) continue;
        const full = join(directory, entry.name);
        // Credentials (credentials.json, *.pem, secrets.yaml, ...) are never read into the index.
        if (isProtected(full)) continue;
        if (ignored(relative(root, full).split(sep).join('/'), entry.isDirectory())) continue;
        if (entry.isDirectory()) await walk(full, depth + 1);
        else if (entry.isFile() && (textExtensions.has(extname(entry.name).toLowerCase()) || /^(readme|license|makefile|dockerfile)$/i.test(entry.name))) found.push(full);
      }
    };
    await walk(root, 0);
    return found;
  }

  /** Build or refresh the index for root. onProgress(done, total) for UI. */
  async refresh(root, { signal, onProgress } = {}) {
    if (this.vectorModel !== embeddingModel) { this.roots.clear(); this.vectorModel = embeddingModel; }
    if (!this.loaded) { await this.cache.load(); this.loaded = true; }
    const previous = this.roots.get(root) || new Map();
    const next = new Map();
    for (const file of await this.files(root)) {
      signal?.throwIfAborted();
      const info = await stat(file).catch(() => null);
      if (!info || info.size > maxFileBytes || !info.size) continue;
      const key = info.mtimeMs + ':' + info.size;
      const known = previous.get(file);
      if (known?.key === key) { next.set(file, known); continue; }
      const text = await readFile(file, 'utf8').catch(() => '');
      if (!text || text.includes('\0') || isSecretContent(text)) continue;
      const path = relative(root, file).split(sep).join('/');
      next.set(file, { key, chunks: chunkText(redact(text)).map(chunk => ({ ...chunk, path, embedText: path + '\n' + chunk.text })) });
    }
    const chunks = [...next.values()].flatMap(entry => entry.chunks).slice(0, maxChunks);
    const pending = chunks.filter(chunk => !chunk.vector);
    for (let start = 0; start < pending.length; start += 64) {
      signal?.throwIfAborted();
      const batch = pending.slice(start, start + 64);
      const vectors = await this.cache.vectors(batch.map(chunk => chunk.embedText), { signal });
      batch.forEach((chunk, index) => { chunk.vector = vectors[index]; });
      onProgress?.(Math.min(start + 64, pending.length), pending.length);
    }
    if (this.cache.entries.size > 20000) {
      const keep = new Set([...this.roots.values(), next].flatMap(files => [...files.values()]).flatMap(entry => entry.chunks).map(chunk => hashText(chunk.embedText)));
      for (const key of this.cache.entries.keys()) if (!keep.has(key)) this.cache.entries.delete(key);
      this.cache.dirty = true;
    }
    await this.cache.save();
    this.roots.set(root, next);
    return { files: next.size, chunks: chunks.length, embedded: pending.length, capped: chunks.length >= maxChunks };
  }

  async search(root, query, { limit = 8, signal, onProgress } = {}) {
    const stats = await this.refresh(root, { signal, onProgress });
    const [queryVector] = await embed([query], { kind: 'query', signal });
    const chunks = [...this.roots.get(root).values()].flatMap(entry => entry.chunks).filter(chunk => chunk.vector);
    const results = chunks.map(chunk => ({ chunk, score: cosine(queryVector, chunk.vector) + 0.1 * keywordScore(query, chunk.embedText) }))
      .sort((a, b) => b.score - a.score).slice(0, limit)
      .map(({ chunk, score }) => ({ path: chunk.path, line: chunk.line, score: Math.round(score * 1000) / 1000, excerpt: chunk.text.slice(0, 900) }));
    return { ...stats, results };
  }

  agentTool(root, hooks = {}) {
    return {
      risk: 'read',
      definition: { type: 'function', function: {
        name: 'workspace_semantic_search',
        description: 'Find code or text in the workspace by meaning (for example "where is authentication handled"). Returns file paths, line numbers, and excerpts. Use workspace_search for exact names or strings.',
        parameters: { type: 'object', properties: { query: { type: 'string', minLength: 3, maxLength: 300 } }, required: ['query'], additionalProperties: false }
      } },
      run: async ({ query }, signal) => ({ data: await this.search(root, query, { signal, onProgress: hooks.onProgress }) })
    };
  }
}

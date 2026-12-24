// Lazy-loaded offline catalog for Margin Photoshoot Elements.
// Loads manifest.json first and imports category chunks on demand with caching.

import {validateVector} from './vector.js';

const ASSETS_BASE = new URL('../../assets/elements/', import.meta.url);

let manifestPromise = null;
const categoryCache = new Map();
const itemIndex = new Map();

async function loadJsonAsset(relativePath) {
  const url = new URL(relativePath, ASSETS_BASE);
  // In Node.js test environments, fetch() does not support file:// URLs.
  if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
    const [{readFile}, {fileURLToPath}] = await Promise.all([
      import('node:fs/promises'),
      import('node:url'),
    ]);
    const text = await readFile(fileURLToPath(url), 'utf8');
    return JSON.parse(text);
  }
  // Both hosts serve the bundled JSON as a data module, without network access.
  return (await import(url.href + '.js')).default;
}

export function clearCatalogCache() {
  manifestPromise = null;
  categoryCache.clear();
  itemIndex.clear();
}

export async function getCatalogManifest() {
  if (!manifestPromise) {
    manifestPromise = loadJsonAsset('manifest.json').catch(err => {
      manifestPromise = null;
      throw err;
    });
  }
  return manifestPromise;
}

export async function loadCategory(categoryId) {
  if (categoryCache.has(categoryId)) return categoryCache.get(categoryId);
  const manifest = await getCatalogManifest();
  const meta = manifest.categories.find(c => c.id === categoryId);
  if (!meta) throw new Error(`Unknown element category: ${categoryId}`);

  const promise = loadJsonAsset(meta.file)
    .then(chunk => {
      const validItems = [];
      for (const item of chunk.items || []) {
        if (!item || !item.id || !item.spec) continue;
        if (item.spec.kind === 'vector' && !validateVector(item.spec)) continue;
        validItems.push(item);
        itemIndex.set(item.id, item);
      }
      return {...chunk, items: validItems};
    })
    .catch(err => {
      categoryCache.delete(categoryId);
      throw err;
    });

  categoryCache.set(categoryId, promise);
  return promise;
}

export async function loadAllCategories() {
  const manifest = await getCatalogManifest();
  return Promise.all(manifest.categories.map(c => loadCategory(c.id)));
}

export async function getElementById(id, customItems = []) {
  const custom = customItems.find(item => item.id === id);
  if (custom) return custom;
  if (itemIndex.has(id)) return itemIndex.get(id);
  await loadAllCategories();
  return itemIndex.get(id) || null;
}

export async function getElementsByIds(ids, customItems = []) {
  if (!ids || ids.length === 0) return [];
  const customMap = new Map(customItems.map(item => [item.id, item]));
  const missingFromCache = ids.some(id => !customMap.has(id) && !itemIndex.has(id));
  if (missingFromCache) {
    await loadAllCategories();
  }
  const results = [];
  for (const id of ids) {
    const item = customMap.get(id) || itemIndex.get(id);
    if (item) results.push(item);
  }
  return results;
}

function scoreItem(item, tokens, fullQuery) {
  const name = (item.name || '').toLowerCase();
  const cat = (item.category || '').toLowerCase();
  const keywords = (item.keywords || []).map(k => String(k).toLowerCase());

  let score = 0;
  if (name === fullQuery) score += 100;
  else if (name.startsWith(fullQuery)) score += 60;
  else if (name.includes(fullQuery)) score += 35;

  for (const token of tokens) {
    let matched = false;
    if (name.includes(token)) {
      score += name.startsWith(token) ? 30 : 20;
      matched = true;
    }
    for (const kw of keywords) {
      if (kw === token) {
        score += 25;
        matched = true;
        break;
      }
      if (kw.startsWith(token)) {
        score += 14;
        matched = true;
        break;
      }
      if (kw.includes(token)) {
        score += 8;
        matched = true;
        break;
      }
    }
    if (!matched && cat.includes(token)) {
      score += 6;
      matched = true;
    }
    if (!matched) return 0; // All tokens must match
  }
  return score;
}

/**
 * Search across a single category or the entire library + uploaded custom SVGs.
 */
export async function searchElements(query, {categoryId = null, customItems = [], limit = 120} = {}) {
  const q = String(query || '').trim().toLowerCase();
  const pool = [];

  if (categoryId) {
    if (categoryId === 'uploads') {
      pool.push(...customItems);
    } else {
      const chunk = await loadCategory(categoryId);
      pool.push(...chunk.items);
    }
  } else {
    const chunks = await loadAllCategories();
    for (const chunk of chunks) pool.push(...chunk.items);
    pool.push(...customItems);
  }

  if (!q) return pool.slice(0, limit);

  const tokens = q.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const item of pool) {
    const s = scoreItem(item, tokens, q);
    if (s > 0) scored.push({item, score: s});
  }
  scored.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
  return scored.slice(0, limit).map(entry => entry.item);
}

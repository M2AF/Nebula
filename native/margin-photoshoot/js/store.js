// Recovery: open documents and the bitmaps they use are kept in this frame's IndexedDB, so closing the panel or
// Nebula never loses work. Only the current state of each document is kept (not its undo history).
const DB = 'margin-photoshoot', VERSION = 1;
let opening;
function db() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, VERSION);
    request.onupgradeneeded = () => { const d = request.result; if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs'); if (!d.objectStoreNames.contains('assets')) d.createObjectStore('assets'); };
    request.onsuccess = () => resolve(request.result); request.onerror = () => { opening = null; reject(request.error); };
  });
  return opening;
}
const done = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error || Error('Recovery storage failed.')); });
const all = store => new Promise((resolve, reject) => { const keys = store.getAllKeys(), values = store.getAll(); values.onsuccess = () => resolve(keys.result.map((key, i) => [key, values.result[i]])); values.onerror = () => reject(values.error); });
const keys = store => new Promise((resolve, reject) => { const request = store.getAllKeys(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

/** Load every recovered document (in tab order) and its asset blobs. */
export async function loadSession() {
  const d = await db(), tx = d.transaction(['docs', 'assets'], 'readonly');
  const [docs, assets] = await Promise.all([all(tx.objectStore('docs')), all(tx.objectStore('assets'))]);
  return {docs: docs.map(([, value]) => value).sort((a, b) => a.order - b.order), assets: new Map(assets)};
}

/**
 * Save the open documents. records: [{doc, dirty, order}]. blobFor(id) returns a Promise<Blob> for an asset not stored yet.
 * Stale documents and unreferenced assets are removed in the same pass.
 */
export async function saveSession(records, blobFor) {
  const d = await db();
  const needed = new Set(records.flatMap(record => record.doc.layers.filter(layer => layer.asset).map(layer => layer.asset)));
  const read = d.transaction(['docs', 'assets'], 'readonly');
  const [assetKeys, docKeys] = await Promise.all([keys(read.objectStore('assets')), keys(read.objectStore('docs'))]);
  const stored = new Set(assetKeys);
  // Encode new assets before opening the write transaction: IndexedDB transactions close across awaits.
  const fresh = [];
  for (const id of needed) if (!stored.has(id)) { const blob = await blobFor(id); if (blob) fresh.push([id, blob]); }
  const tx = d.transaction(['docs', 'assets'], 'readwrite'), docsStore = tx.objectStore('docs'), assetStore = tx.objectStore('assets');
  for (const [id, blob] of fresh) assetStore.put(blob, id);
  for (const id of stored) if (!needed.has(id)) assetStore.delete(id);
  const live = new Set(records.map(record => record.doc.id));
  for (const id of docKeys) if (!live.has(id)) docsStore.delete(id);
  for (const record of records) docsStore.put({doc: record.doc, dirty: record.dirty, order: record.order, savedAt: Date.now()}, record.doc.id);
  await done(tx);
}

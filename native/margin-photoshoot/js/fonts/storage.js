// The font library's own IndexedDB database: downloaded and uploaded font files, plus favourites, recents and upload details.
// It is separate from the document recovery database, so clearing or upgrading one never affects the other.
const DB = 'margin-photoshoot-fonts', STORES = ['files', 'meta'];
const settle = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

export function openStore(factory = globalThis.indexedDB) {
  let opening;
  const db = () => (opening ??= new Promise((resolve, reject) => {
    const request = factory.open(DB, 1);
    request.onupgradeneeded = () => { for (const name of STORES) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name); };
    request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); opening = null; }; resolve(request.result); };
    request.onerror = () => { opening = null; reject(request.error); };
  }));
  return {
    get: async (store, key) => settle((await db()).transaction(store).objectStore(store).get(key)),
    keys: async store => settle((await db()).transaction(store).objectStore(store).getAllKeys()),
    /** Apply [[store, key, value]] in one transaction: all of it is saved or none of it. undefined deletes. */
    async write(changes) {
      const tx = (await db()).transaction(STORES, 'readwrite');
      const done = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = tx.onerror = () => reject(tx.error?.name === 'QuotaExceededError' ? Error('There is no room left to store this font.') : Error('This font could not be stored.')); });
      for (const [store, key, value] of changes) { const target = tx.objectStore(store); if (value === undefined) target.delete(key); else target.put(value, key); }
      return done;
    },
  };
}

/** Same interface in memory: used by tests, and when the browser refuses storage (fonts then last until the editor closes). */
export function memoryStore(data = {files: new Map(), meta: new Map()}) {
  return {data, get: async (store, key) => structuredClone(data[store].get(key)), keys: async store => [...data[store].keys()],
    write: async changes => { for (const [store, key, value] of changes) value === undefined ? data[store].delete(key) : data[store].set(key, structuredClone(value)); }};
}

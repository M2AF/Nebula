// Offline persistence store for Margin Photoshoot Elements:
// Recently used, favourites, personal collections, and user-uploaded local SVGs.

import {validateVector} from './vector.js';

export const STORAGE_KEY = 'margin.photoshoot.elements.v1';
export const MAX_RECENTS = 32;
export const MAX_UPLOADS = 60;
export const MAX_COLLECTIONS = 40;

function defaultStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      const testKey = '__ps_el_test__';
      globalThis.localStorage.setItem(testKey, '1');
      globalThis.localStorage.removeItem(testKey);
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to in-memory storage when localStorage is unavailable or blocked.
  }
  const mem = new Map();
  return {
    getItem: key => (mem.has(key) ? mem.get(key) : null),
    setItem: (key, value) => { mem.set(key, String(value)); },
    removeItem: key => { mem.delete(key); },
  };
}

function makeId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function emptyState() {
  return {
    version: 1,
    recents: [],
    favourites: [],
    collections: [],
    uploads: [],
  };
}

function sanitizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object') return base;

  if (Array.isArray(raw.recents)) {
    base.recents = [...new Set(raw.recents.filter(id => typeof id === 'string' && id.length > 0))].slice(0, MAX_RECENTS);
  }
  if (Array.isArray(raw.favourites)) {
    base.favourites = [...new Set(raw.favourites.filter(id => typeof id === 'string' && id.length > 0))];
  }
  if (Array.isArray(raw.collections)) {
    for (const col of raw.collections.slice(0, MAX_COLLECTIONS)) {
      if (!col || typeof col !== 'object') continue;
      const name = String(col.name || '').trim().slice(0, 60);
      const id = typeof col.id === 'string' && col.id ? col.id : makeId('col');
      if (!name) continue;
      const itemIds = Array.isArray(col.itemIds)
        ? [...new Set(col.itemIds.filter(x => typeof x === 'string' && x.length > 0))]
        : [];
      base.collections.push({id, name, itemIds});
    }
  }
  if (Array.isArray(raw.uploads)) {
    for (const up of raw.uploads.slice(0, MAX_UPLOADS)) {
      if (!up || typeof up !== 'object' || !up.id || !validateVector(up.spec)) continue;
      const name = String(up.name || up.spec.name || 'Uploaded SVG').trim().slice(0, 80);
      base.uploads.push({
        id: String(up.id),
        name,
        category: 'uploads',
        keywords: Array.isArray(up.keywords)
          ? up.keywords.filter(k => typeof k === 'string')
          : ['upload', 'custom', 'svg', ...name.toLowerCase().split(/\s+/).filter(Boolean)],
        license: 'User Upload',
        source: 'Local SVG upload',
        uploadedAt: typeof up.uploadedAt === 'number' ? up.uploadedAt : Date.now(),
        spec: up.spec,
      });
    }
  }
  return base;
}

export function createElementsStore(storage = defaultStorage()) {
  let state = emptyState();
  const listeners = new Set();

  const load = () => {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw) state = sanitizeState(JSON.parse(raw));
    } catch {
      state = emptyState();
    }
  };

  const persist = () => {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore quota errors gracefully; in-memory state stays consistent.
    }
    for (const fn of listeners) {
      try { fn(state); } catch { /* listener error isolated */ }
    }
  };

  load();

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    getRecents() {
      return [...state.recents];
    },

    recordRecent(itemId) {
      if (typeof itemId !== 'string' || !itemId) return;
      state.recents = [itemId, ...state.recents.filter(id => id !== itemId)].slice(0, MAX_RECENTS);
      persist();
    },

    getFavourites() {
      return [...state.favourites];
    },

    isFavourite(itemId) {
      return state.favourites.includes(itemId);
    },

    toggleFavourite(itemId) {
      if (typeof itemId !== 'string' || !itemId) return false;
      const exists = state.favourites.includes(itemId);
      if (exists) {
        state.favourites = state.favourites.filter(id => id !== itemId);
      } else {
        state.favourites = [itemId, ...state.favourites];
      }
      persist();
      return !exists;
    },

    getCollections() {
      return state.collections.map(c => ({...c, itemIds: [...c.itemIds]}));
    },

    createCollection(name) {
      const clean = String(name || '').trim().slice(0, 60);
      if (!clean) return null;
      if (state.collections.length >= MAX_COLLECTIONS) return null;
      const col = {id: makeId('col'), name: clean, itemIds: []};
      state.collections.push(col);
      persist();
      return {...col, itemIds: []};
    },

    renameCollection(collectionId, name) {
      const clean = String(name || '').trim().slice(0, 60);
      if (!clean) return false;
      const col = state.collections.find(c => c.id === collectionId);
      if (!col) return false;
      col.name = clean;
      persist();
      return true;
    },

    deleteCollection(collectionId) {
      const before = state.collections.length;
      state.collections = state.collections.filter(c => c.id !== collectionId);
      if (state.collections.length === before) return false;
      persist();
      return true;
    },

    addToCollection(collectionId, itemId) {
      const col = state.collections.find(c => c.id === collectionId);
      if (!col || typeof itemId !== 'string' || !itemId) return false;
      if (!col.itemIds.includes(itemId)) {
        col.itemIds.unshift(itemId);
        persist();
      }
      return true;
    },

    removeFromCollection(collectionId, itemId) {
      const col = state.collections.find(c => c.id === collectionId);
      if (!col) return false;
      const before = col.itemIds.length;
      col.itemIds = col.itemIds.filter(id => id !== itemId);
      if (col.itemIds.length === before) return false;
      persist();
      return true;
    },

    collectionsForItem(itemId) {
      return state.collections.filter(c => c.itemIds.includes(itemId)).map(c => c.id);
    },

    getUploads() {
      return state.uploads.map(u => ({...u, spec: structuredClone(u.spec)}));
    },

    addUpload(spec, customName) {
      if (!validateVector(spec)) return null;
      const name = String(customName || spec.name || 'Uploaded SVG').trim().slice(0, 80) || 'Uploaded SVG';
      const normalizedSpec = {...structuredClone(spec), kind: 'vector', name};
      const item = {
        id: makeId('svg'),
        name,
        category: 'uploads',
        keywords: ['upload', 'custom', 'svg', ...name.toLowerCase().split(/[\s_-]+/).filter(Boolean)],
        license: 'User Upload',
        source: 'Local SVG upload',
        uploadedAt: Date.now(),
        spec: normalizedSpec,
      };
      state.uploads = [item, ...state.uploads].slice(0, MAX_UPLOADS);
      persist();
      return {...item, spec: structuredClone(item.spec)};
    },

    removeUpload(uploadId) {
      const before = state.uploads.length;
      state.uploads = state.uploads.filter(u => u.id !== uploadId);
      if (state.uploads.length === before) return false;
      state.recents = state.recents.filter(id => id !== uploadId);
      state.favourites = state.favourites.filter(id => id !== uploadId);
      for (const col of state.collections) {
        col.itemIds = col.itemIds.filter(id => id !== uploadId);
      }
      persist();
      return true;
    },
  };
}

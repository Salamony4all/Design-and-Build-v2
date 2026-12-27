// apps/design-build-editor/src/features/sculta/sculta-glb-cache.ts
// Lightweight browser-side content-addressed IndexedDB cache for mesh-backed
// Sculta assemblies (`hybrid-1to1`, `1to1` Hunyuan3D UV meshes, and decal-skinned
// `clean-cad` GLBs). Ensures reload rehydration and `.GLB` export recover the
// exact binary mesh without attempting asset-less server recompilation.
// Gracefully no-ops in SSR, private browsing, and Node/Vitest environments.

import { hashGlbOverrideBase64 } from './geometry-revision';
import { uint8ToBase64 } from './glb-box-builder';

/** A valid GLB can still belong to a different part edit or a previous booth. */
export function matchesScultaGlb(bytes: Uint8Array, expectedHash?: string): boolean {
  if (bytes.length < 20) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return header.getUint32(0, true) === 0x46546c67 &&
    header.getUint32(4, true) === 2 && header.getUint32(8, true) === bytes.byteLength &&
    (!expectedHash || hashGlbOverrideBase64(uint8ToBase64(bytes)) === expectedHash);
}

const DB_NAME = 'db-sculta-glb-cache';
const DB_VERSION = 2;
const STORE_NAME = 'glbs';
const UPDATED_AT_INDEX = 'by_updatedAt';
const MAX_ENTRIES = 32;

interface CacheRecord {
  revision: string;
  bytes: ArrayBuffer;
  updatedAt: number;
}

export interface ScultaGlbCacheAdapter {
  save(revision: string, bytes: Uint8Array): Promise<boolean>;
  load(revision: string): Promise<Uint8Array | null>;
}

let testAdapter: ScultaGlbCacheAdapter | null = null;

/** Replaces the IndexedDB backend during unit tests. Always reset to `null` in `afterEach`. */
export function setScultaGlbCacheAdapterForTest(adapter: ScultaGlbCacheAdapter | null): void {
  testAdapter = adapter;
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        const store = db.objectStoreNames.contains(STORE_NAME)
          ? req.transaction!.objectStore(STORE_NAME)
          : db.createObjectStore(STORE_NAME, { keyPath: 'revision' });
        if (!store.indexNames.contains(UPDATED_AT_INDEX)) {
          store.createIndex(UPDATED_AT_INDEX, 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function pruneOldEntries(store: IDBObjectStore): void {
  try {
    const countReq = store.count();
    countReq.onsuccess = () => {
      let excess = countReq.result - MAX_ENTRIES;
      if (excess <= 0) return;
      const cursorReq = store.index(UPDATED_AT_INDEX).openKeyCursor(null, 'next');
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || excess <= 0) return;
        store.delete(cursor.primaryKey);
        excess--;
        cursor.continue();
      };
    };
  } catch {
    // Non-fatal pruning error.
  }
}

export async function saveCachedScultaGlb(revision: string, bytes: Uint8Array): Promise<boolean> {
  if (!revision || bytes.byteLength === 0) return false;
  if (testAdapter) {
    return testAdapter.save(revision, new Uint8Array(bytes));
  }
  const db = await openCacheDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const record: CacheRecord = {
        revision,
        bytes: copy.buffer,
        updatedAt: Date.now(),
      };
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      pruneOldEntries(store);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      try {
        db.close();
      } catch {
        // ignore
      }
      resolve(false);
    }
  });
}

export async function loadCachedScultaGlb(revision: string): Promise<Uint8Array | null> {
  if (!revision) return null;
  if (testAdapter) {
    const res = await testAdapter.load(revision);
    return res ? new Uint8Array(res) : null;
  }
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(revision);
      req.onsuccess = () => {
        const rec = req.result as CacheRecord | undefined;
        db.close();
        if (rec?.bytes instanceof ArrayBuffer && rec.bytes.byteLength > 0) {
          resolve(new Uint8Array(rec.bytes));
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
      tx.onabort = () => {
        db.close();
        resolve(null);
      };
    } catch {
      try {
        db.close();
      } catch {
        // ignore
      }
      resolve(null);
    }
  });
}

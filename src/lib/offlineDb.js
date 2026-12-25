import { STARTER_CURATED_FOODS, HIDDEN_MODIFIERS } from './constants.js';

const DB_NAME = 'calorias_diarias_mvp_v1';
const DB_VERSION = 1;
const STORES = [
  'kv',
  'meals',
  'waterLogs',
  'weightLogs',
  'customFoods',
  'recipes',
  'catalogCache',
  'outbox',
];

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const keyPath = name === 'kv' ? 'key' : name === 'weightLogs' ? 'local_date' : 'id';
          db.createObjectStore(name, { keyPath });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const request = fn(store);
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getKv(key, fallback = null) {
  try {
    const row = await withStore('kv', 'readonly', (s) => s.get(key));
    return row ? row.value : fallback;
  } catch {
    try {
      const raw = window.localStorage.getItem(`cd_kv_${key}`);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }
}

export async function setKv(key, value) {
  try {
    await withStore('kv', 'readwrite', (s) => s.put({ key, value }));
  } catch {
    window.localStorage.setItem(`cd_kv_${key}`, JSON.stringify(value));
  }
}

export async function getAll(storeName) {
  try {
    const rows = await withStore(storeName, 'readonly', (s) => s.getAll());
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export async function putItem(storeName, item) {
  return withStore(storeName, 'readwrite', (s) => s.put(item));
}

export async function deleteItem(storeName, id) {
  return withStore(storeName, 'readwrite', (s) => s.delete(id));
}

export async function seedOfflineCacheIfEmpty() {
  const existing = await getAll('catalogCache');
  if (existing.length === 0) {
    for (const food of STARTER_CURATED_FOODS) {
      await putItem('catalogCache', { id: food.food_id, ...food });
    }
  }
  const mods = await getKv('hiddenModifiers');
  if (!mods) {
    await setKv('hiddenModifiers', HIDDEN_MODIFIERS);
  }
}

export async function getOrCreateDeviceId() {
  let id = await getKv('deviceId');
  if (!id) {
    id = typeof crypto !== 'undefined' && crypto.randomUUID
      ? `dev_${crypto.randomUUID()}`
      : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await setKv('deviceId', id);
  }
  return id;
}

export async function clearAllLocalData() {
  const db = await openDb();
  await Promise.all(
    STORES.map(
      (name) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(name, 'readwrite');
          tx.objectStore(name).clear();
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        })
    )
  );
  for (const k of Object.keys(window.localStorage)) {
    if (k.startsWith('cd_') || k.startsWith('calorias_')) {
      window.localStorage.removeItem(k);
    }
  }
}

// IndexedDB persistence. Two stores: "meta" holds the single project record,
// "assets" holds imported video blobs keyed by assetId. Pure (no app imports),
// so it sits at the base layer. Every call rejects rather than throwing inline,
// and callers treat failures (including quota) as non-fatal.
const DB_NAME = "chalkwave";
const DB_VERSION = 1;
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB unavailable")); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      if (!db.objectStoreNames.contains("assets")) db.createObjectStore("assets");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
  return dbPromise;
}

export function available() {
  return open().then(() => true).catch(() => false);
}

function writeTx(stores, work) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(stores, "readwrite");
    work(t);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Transaction aborted"));
  }));
}

export function saveProject(project) {
  return writeTx("meta", t => t.objectStore("meta").put(project, "project"));
}

export function loadProject() {
  return open().then(db => new Promise((resolve, reject) => {
    const req = db.transaction("meta", "readonly").objectStore("meta").get("project");
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  }));
}

export function putAsset(id, record) {
  return writeTx("assets", t => t.objectStore("assets").put(record, id));
}

export function loadAssets() {
  return open().then(db => new Promise((resolve, reject) => {
    const out = new Map();
    const req = db.transaction("assets", "readonly").objectStore("assets").openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (cur) { out.set(cur.key, cur.value); cur.continue(); }
      else resolve(out);
    };
    req.onerror = () => reject(req.error);
  }));
}

export function deleteAssets(ids) {
  return writeTx("assets", t => { const s = t.objectStore("assets"); for (const id of ids) s.delete(id); });
}

export function clearAll() {
  return writeTx(["meta", "assets"], t => { t.objectStore("meta").clear(); t.objectStore("assets").clear(); });
}

// Best-effort storage estimate from the browser; null if not exposed.
export async function usage() {
  if (navigator.storage && navigator.storage.estimate) {
    try { return await navigator.storage.estimate(); } catch { return null; }
  }
  return null;
}

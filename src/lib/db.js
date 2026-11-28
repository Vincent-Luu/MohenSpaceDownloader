// IndexedDB 封装：files / dirs / meta / downloads 四个 store。
// 只在扩展环境（管理页、popup、service worker）中使用。

const DB_NAME = 'mohen-space';
const DB_VERSION = 1;

const STORE = {
  files: 'files',
  dirs: 'dirs',
  meta: 'meta',
  downloads: 'downloads',
};

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE.files)) {
        const files = db.createObjectStore(STORE.files, { keyPath: 'id' });
        files.createIndex('byPid', 'pid', { unique: false });
        files.createIndex('byExt', 'ext', { unique: false });
        files.createIndex('byGrade', 'grade', { unique: false });
        files.createIndex('bySubject', 'subject', { unique: false });
        files.createIndex('byMd5', 'md5', { unique: false });
        files.createIndex('bySize', 'size', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.dirs)) {
        const dirs = db.createObjectStore(STORE.dirs, { keyPath: 'id' });
        dirs.createIndex('byPid', 'pid', { unique: false });
        dirs.createIndex('byGrade', 'grade', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.meta)) {
        db.createObjectStore(STORE.meta, { keyPath: 'k' });
      }
      if (!db.objectStoreNames.contains(STORE.downloads)) {
        const dl = db.createObjectStore(STORE.downloads, { keyPath: 'id' });
        dl.createIndex('byAt', 'at', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

/**
 * 事务封装。fn 可以直接返回 IDBRequest（读操作），事务提交后取其 result；
 * 也可以返回普通值（写操作）。
 */
function tx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const os = t.objectStore(store);
    let direct;
    try {
      direct = fn(os);
    } catch (e) {
      reject(e);
      return;
    }
    t.oncomplete = () =>
      resolve(direct && typeof direct === 'object' && 'result' in direct ? direct.result : direct);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('事务被中止'));
  });
}

export async function putFiles(records) {
  if (!records.length) return 0;
  const db = await openDb();
  return tx(db, STORE.files, 'readwrite', (os) => {
    for (const r of records) os.put(r);
    return records.length;
  });
}

export async function putDirs(records) {
  if (!records.length) return 0;
  const db = await openDb();
  return tx(db, STORE.dirs, 'readwrite', (os) => {
    for (const r of records) os.put(r);
    return records.length;
  });
}

export async function getAllFiles() {
  const db = await openDb();
  return tx(db, STORE.files, 'readonly', (os) => os.getAll());
}

export async function getAllDirs() {
  const db = await openDb();
  return tx(db, STORE.dirs, 'readonly', (os) => os.getAll());
}

export async function getDir(id) {
  const db = await openDb();
  return tx(db, STORE.dirs, 'readonly', (os) => os.get(id));
}

export async function clearLibrary() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORE.files, STORE.dirs], 'readwrite');
    t.objectStore(STORE.files).clear();
    t.objectStore(STORE.dirs).clear();
    t.oncomplete = () => resolve(true);
    t.onerror = () => reject(t.error);
  });
}

export async function getMeta(k = 'index') {
  const db = await openDb();
  return tx(db, STORE.meta, 'readonly', (os) => os.get(k));
}

export async function setMeta(value) {
  const db = await openDb();
  return tx(db, STORE.meta, 'readwrite', (os) => {
    os.put(value);
    return true;
  });
}

export async function putDownload(record) {
  const db = await openDb();
  return tx(db, STORE.downloads, 'readwrite', (os) => {
    os.put(record);
    return true;
  });
}

export async function getDownloads() {
  const db = await openDb();
  return tx(db, STORE.downloads, 'readonly', (os) => os.getAll());
}

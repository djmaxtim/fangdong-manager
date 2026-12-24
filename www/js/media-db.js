(function (global) {
  'use strict';

  const DB_NAME = 'FangdongMediaDB';
  const DB_VERSION = 1;
  const STORE_NAME = 'images';
  const memFallback = new Map();

  function hasIDB() {
    return typeof indexedDB !== 'undefined';
  }

  function openDB() {
    return new Promise((resolve, reject) => {
      if (!hasIDB()) {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('无法打开本地图片库'));
    });
  }

  async function saveImage(id, dataUrl, meta) {
    const record = {
      id,
      dataUrl,
      updatedAt: Date.now(),
      meta: meta || {}
    };
    memFallback.set(id, record);
    const db = await openDB();
    if (!db) return record;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error || new Error('保存图片失败'));
    });
  }

  async function getImage(id) {
    if (!id) return null;
    const db = await openDB();
    if (!db) {
      const rec = memFallback.get(id);
      return rec ? rec.dataUrl : null;
    }
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => {
        const rec = req.result;
        resolve(rec ? rec.dataUrl : null);
      };
      req.onerror = () => resolve(null);
    });
  }

  async function deleteImage(id) {
    if (!id) return;
    memFallback.delete(id);
    const db = await openDB();
    if (!db) return;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async function exportAllImages() {
    const db = await openDB();
    if (!db) {
      const obj = {};
      memFallback.forEach((v, k) => {
        obj[k] = v.dataUrl;
      });
      return obj;
    }
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const obj = {};
        (req.result || []).forEach((item) => {
          if (item && item.id && item.dataUrl) {
            obj[item.id] = item.dataUrl;
          }
        });
        resolve(obj);
      };
      req.onerror = () => resolve({});
    });
  }

  async function importImages(mapObj) {
    if (!mapObj || typeof mapObj !== 'object') return 0;
    const entries = Object.entries(mapObj);
    let count = 0;
    for (const [id, dataUrl] of entries) {
      if (id && typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        await saveImage(id, dataUrl);
        count++;
      }
    }
    return count;
  }

  const api = {
    saveImage,
    getImage,
    deleteImage,
    exportAllImages,
    importImages
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.FangdongMediaDB = api;
})(typeof window !== 'undefined' ? window : globalThis);

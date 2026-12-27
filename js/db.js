/* IndexedDB wrapper. All synced collections share the record shape used by merge.js. */
(function () {
  'use strict';
  var DB_NAME = 'food-storage';
  var DB_VERSION = 1;
  var STORES = ['items', 'locations', 'options', 'shopping', 'photos'];
  var dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        STORES.forEach(function (s) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
        });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
      req.onblocked = function () { reject(new Error('Database is open in another tab with an older version. Close other tabs and reload.')); };
    });
    return dbPromise;
  }

  function reqP(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function txDone(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error || new Error('Transaction aborted')); };
    });
  }

  function getAll(store) {
    return open().then(function (db) {
      return reqP(db.transaction(store).objectStore(store).getAll());
    });
  }

  function get(store, id) {
    return open().then(function (db) {
      return reqP(db.transaction(store).objectStore(store).get(id));
    });
  }

  function putMany(store, records) {
    return open().then(function (db) {
      var tx = db.transaction(store, 'readwrite');
      var os = tx.objectStore(store);
      records.forEach(function (r) { os.put(r); });
      return txDone(tx);
    });
  }

  function put(store, record) { return putMany(store, [record]); }

  /**
   * Write remote records only where they still beat the local copy. The
   * comparison happens inside the transaction so a local edit made while a
   * sync was in flight is never overwritten by an older remote version.
   * Resolves with the records that were actually written.
   */
  function applyRemote(store, records) {
    if (!records || !records.length) return Promise.resolve([]);
    return open().then(function (db) {
      var tx = db.transaction(store, 'readwrite');
      var os = tx.objectStore(store);
      var written = [];
      records.forEach(function (r) {
        var g = os.get(r.id);
        g.onsuccess = function () {
          var cur = g.result;
          if (!cur || FSMerge.compareRecords(r, cur) > 0) { os.put(r); written.push(r); }
        };
      });
      return txDone(tx).then(function () { return written; });
    });
  }

  function replaceAll(data) {
    return open().then(function (db) {
      var tx = db.transaction(STORES, 'readwrite');
      STORES.forEach(function (s) {
        var os = tx.objectStore(s);
        os.clear();
        (data[s] || []).forEach(function (r) { os.put(r); });
      });
      return txDone(tx);
    });
  }

  function exportAll(collections) {
    var names = collections || STORES;
    return Promise.all(names.map(getAll)).then(function (lists) {
      var out = FSMerge.emptyData();
      names.forEach(function (n, i) { out[n] = lists[i]; });
      return out;
    });
  }

  /** Remove expired tombstones from a store. */
  function purge(store) {
    return getAll(store).then(function (all) {
      var keep = new Set(FSMerge.purgeTombstones(all).map(function (r) { return r.id; }));
      var drop = all.filter(function (r) { return !keep.has(r.id); });
      if (!drop.length) return 0;
      return open().then(function (db) {
        var tx = db.transaction(store, 'readwrite');
        drop.forEach(function (r) { tx.objectStore(store).delete(r.id); });
        return txDone(tx).then(function () { return drop.length; });
      });
    });
  }

  function getMeta(key, fallback) {
    return open().then(function (db) {
      return reqP(db.transaction('meta').objectStore('meta').get(key));
    }).then(function (r) { return r === undefined ? fallback : r.value; });
  }

  function setMeta(key, value) {
    return open().then(function (db) {
      var tx = db.transaction('meta', 'readwrite');
      if (value === undefined) tx.objectStore('meta').delete(key);
      else tx.objectStore('meta').put({ key: key, value: value });
      return txDone(tx);
    });
  }

  self.FSDB = {
    STORES: STORES,
    open: open,
    getAll: getAll,
    get: get,
    put: put,
    putMany: putMany,
    applyRemote: applyRemote,
    replaceAll: replaceAll,
    exportAll: exportAll,
    purge: purge,
    getMeta: getMeta,
    setMeta: setMeta
  };
})();

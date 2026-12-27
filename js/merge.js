/*
 * Pure merge/sync logic. No DOM or storage access so it can be unit tested
 * in Node (`node tests/merge.test.js`) or in a browser (tests/index.html).
 *
 * Every synced record has: { id, updatedAt (ms epoch), deleted? }.
 * Deletes are kept as tombstones ({ id, deleted: true, updatedAt }) so a
 * delete on one device is not undone by an older copy on another device.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FSMerge = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FORMAT = 'food-storage-inventory';
  var VERSION = 1;
  var COLLECTIONS = ['items', 'locations', 'options', 'shopping', 'photos'];

  function ts(rec) {
    var t = rec && rec.updatedAt;
    if (typeof t === 'string') t = Date.parse(t);
    return typeof t === 'number' && isFinite(t) ? t : 0;
  }

  function stableStringify(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; })
      .map(function (k) { return JSON.stringify(k) + ':' + stableStringify(v[k]); }).join(',') + '}';
  }

  /**
   * >0 if a wins, <0 if b wins, 0 if identical.
   * Newer updatedAt wins; on a tie a tombstone wins; otherwise a deterministic
   * content comparison so every device picks the same winner.
   */
  function compareRecords(a, b) {
    var d = ts(a) - ts(b);
    if (d !== 0) return d;
    if (!!a.deleted !== !!b.deleted) return a.deleted ? 1 : -1;
    var sa = stableStringify(a), sb = stableStringify(b);
    if (sa === sb) return 0;
    return sa > sb ? 1 : -1;
  }

  function bestById(records) {
    var map = new Map();
    (records || []).forEach(function (r) {
      if (!r || typeof r.id !== 'string') return;
      var cur = map.get(r.id);
      if (!cur || compareRecords(r, cur) > 0) map.set(r.id, r);
    });
    return map;
  }

  /**
   * Merge two arrays of records by id.
   * Returns { merged, toLocal, remoteChanged }:
   *  - merged: the winning record for every id
   *  - toLocal: remote records that must be written to local storage
   *  - remoteChanged: true if the remote copy lacks records or has older versions
   */
  function mergeCollection(local, remote) {
    var map = bestById(local);
    var remoteBest = bestById(remote);
    var toLocal = [];
    var remoteChanged = remoteBest.size !== (remote || []).length;
    remoteBest.forEach(function (r, id) {
      var l = map.get(id);
      if (!l) { map.set(id, r); toLocal.push(r); return; }
      var c = compareRecords(l, r);
      if (c < 0) { map.set(id, r); toLocal.push(r); }
      else if (c > 0) remoteChanged = true;
    });
    map.forEach(function (_r, id) { if (!remoteBest.has(id)) remoteChanged = true; });
    return { merged: Array.from(map.values()), toLocal: toLocal, remoteChanged: remoteChanged };
  }

  /**
   * Merge full data sets ({ items: [], locations: [], ... }).
   * opts.collections limits which collections are merged; the others are
   * copied from remote untouched, so a device that skips photos does not
   * delete them for everyone else.
   */
  function mergeData(local, remote, opts) {
    opts = opts || {};
    local = local || {};
    remote = remote || {};
    var collections = opts.collections || COLLECTIONS;
    var out = emptyData();
    var toLocal = {};
    var remoteChanged = false;
    var localChanges = 0;
    COLLECTIONS.forEach(function (name) {
      if (collections.indexOf(name) === -1) {
        out[name] = (remote[name] || []).slice();
        toLocal[name] = [];
        return;
      }
      var r = mergeCollection(local[name], remote[name]);
      out[name] = r.merged;
      toLocal[name] = r.toLocal;
      localChanges += r.toLocal.length;
      if (r.remoteChanged) remoteChanged = true;
    });
    return { data: out, toLocal: toLocal, remoteChanged: remoteChanged, localChanges: localChanges };
  }

  function emptyData() {
    var d = {};
    COLLECTIONS.forEach(function (n) { d[n] = []; });
    return d;
  }

  function makeTombstone(id, now) {
    return { id: id, deleted: true, updatedAt: now || Date.now() };
  }

  /** Drop tombstones older than maxAgeMs (default 1 year). */
  function purgeTombstones(records, now, maxAgeMs) {
    now = now || Date.now();
    maxAgeMs = maxAgeMs || 365 * 24 * 3600 * 1000;
    return (records || []).filter(function (r) { return !(r.deleted && now - ts(r) > maxAgeMs); });
  }

  /** updatedAt for an edit: always strictly newer than the previous value. */
  function nextTimestamp(prev, now) {
    now = now || Date.now();
    var p = ts(prev);
    return now > p ? now : p + 1;
  }

  function serialize(data, meta) {
    var out = { format: FORMAT, version: VERSION, exportedAt: new Date().toISOString() };
    if (meta) Object.keys(meta).forEach(function (k) { out[k] = meta[k]; });
    COLLECTIONS.forEach(function (n) { out[n] = (data && data[n]) || []; });
    return JSON.stringify(out);
  }

  /** Parse and validate a data file. Empty text yields empty data. */
  function parse(text) {
    if (!text || !String(text).trim()) return emptyData();
    var obj = JSON.parse(text);
    if (!obj || typeof obj !== 'object' || obj.format !== FORMAT) {
      throw new Error('Not a Food Storage Inventory data file.');
    }
    if (obj.version > VERSION) {
      throw new Error('This file was made by a newer version of the app. Please update the app first.');
    }
    var d = emptyData();
    COLLECTIONS.forEach(function (n) {
      if (Array.isArray(obj[n])) d[n] = obj[n].filter(function (r) { return r && typeof r.id === 'string'; });
    });
    return d;
  }

  return {
    FORMAT: FORMAT,
    VERSION: VERSION,
    COLLECTIONS: COLLECTIONS,
    compareRecords: compareRecords,
    mergeCollection: mergeCollection,
    mergeData: mergeData,
    emptyData: emptyData,
    makeTombstone: makeTombstone,
    purgeTombstones: purgeTombstones,
    nextTimestamp: nextTimestamp,
    serialize: serialize,
    parse: parse
  };
});

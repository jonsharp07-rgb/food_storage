/*
 * Sync and backup.
 *  - JSON export / import (every platform), share sheet where supported.
 *  - Linked file via the File System Access API (Chromium desktop). Put the
 *    file in a OneDrive / Dropbox / Google Drive desktop folder to sync it.
 *  - Dropbox API (any browser, incl. phones) using OAuth PKCE, no backend.
 * All methods use the same merge (per-record updatedAt + tombstones).
 */
(function () {
  'use strict';
  var listeners = [];
  var running = null;
  var pending = false;
  var debounceTimer = null;
  var pollTimer = null;

  function emit(evt) { listeners.forEach(function (fn) { try { fn(evt); } catch (e) { console.error(e); } }); }
  function on(fn) { listeners.push(fn); }

  function conflictError() { var e = new Error('The sync file changed during sync'); e.conflict = true; return e; }

  async function deviceName() {
    var n = await FSDB.getMeta('deviceName');
    if (!n) {
      var ua = navigator.userAgent;
      n = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Device';
      n += '-' + Math.random().toString(36).slice(2, 6);
      await FSDB.setMeta('deviceName', n);
    }
    return n;
  }

  async function syncCollections() {
    var withPhotos = await FSDB.getMeta('syncPhotos', true);
    return FSMerge.COLLECTIONS.filter(function (c) { return withPhotos || c !== 'photos'; });
  }

  /** Merge `remoteData` into the local database. Returns number of records changed locally. */
  async function applyData(remoteData, collections) {
    collections = collections || FSMerge.COLLECTIONS;
    var local = await FSDB.exportAll(collections);
    var m = FSMerge.mergeData(local, remoteData, { collections: collections });
    var applied = 0;
    for (var i = 0; i < collections.length; i++) {
      var c = collections[i];
      applied += (await FSDB.applyRemote(c, m.toLocal[c])).length;
    }
    return { applied: applied, merge: m };
  }

  /** Core sync loop shared by all adapters (read → merge → write if needed). */
  async function runAdapter(adapter) {
    var collections = await syncCollections();
    for (var attempt = 0; attempt < 4; attempt++) {
      var remote = await adapter.read();
      var remoteData = FSMerge.parse(remote.text);
      var r = await applyData(remoteData, collections);
      var wrote = false;
      if (r.merge.remoteChanged || !remote.text) {
        var out = r.merge.data;
        FSMerge.COLLECTIONS.forEach(function (c) { out[c] = FSMerge.purgeTombstones(out[c]); });
        try {
          await adapter.write(FSMerge.serialize(out, { device: await deviceName() }), remote.version);
          wrote = true;
        } catch (e) {
          if (e.conflict) continue;
          throw e;
        }
      }
      return { applied: r.applied, wrote: wrote };
    }
    throw new Error('The sync file kept changing. Try again in a moment.');
  }

  // ---------- Linked file (File System Access API) ----------
  var fileSupported = typeof self.showOpenFilePicker === 'function' && typeof self.showSaveFilePicker === 'function';
  var JSON_TYPES = [{ description: 'Food storage data', accept: { 'application/json': ['.json'] } }];

  async function filePermission(handle, interactive) {
    var opts = { mode: 'readwrite' };
    if ((await handle.queryPermission(opts)) === 'granted') return true;
    if (!interactive) return false;
    return (await handle.requestPermission(opts)) === 'granted';
  }

  function fileAdapter(handle) {
    function version(f) { return f.lastModified + ':' + f.size; }
    return {
      name: 'file',
      read: async function () {
        var f = await handle.getFile();
        return { text: await f.text(), version: version(f) };
      },
      write: async function (text, expected) {
        var f = await handle.getFile();
        if (expected && version(f) !== expected) throw conflictError();
        var w = await handle.createWritable();
        await w.write(new Blob([text], { type: 'application/json' }));
        await w.close();
      }
    };
  }

  async function linkFile(create) {
    var handle;
    if (create) {
      handle = await self.showSaveFilePicker({ suggestedName: 'food-storage-sync.json', types: JSON_TYPES });
    } else {
      handle = (await self.showOpenFilePicker({ types: JSON_TYPES, multiple: false }))[0];
    }
    if (!(await filePermission(handle, true))) throw new Error('Permission to edit the file was not granted.');
    var f = await handle.getFile();
    var text = await f.text();
    if (text.trim()) FSMerge.parse(text); // throws for a non-app file before we overwrite anything
    await FSDB.setMeta('syncFile', handle);
    await FSDB.setMeta('syncMethod', 'file');
    return sync({ interactive: true });
  }

  // ---------- Dropbox ----------
  function b64url(bytes) {
    var s = '';
    bytes.forEach(function (b) { s += String.fromCharCode(b); });
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function dropboxStartAuth(appKey) {
    appKey = (appKey || '').trim();
    if (!appKey) throw new Error('Enter your Dropbox app key first.');
    if (!self.crypto || !crypto.subtle) throw new Error('Dropbox sign-in needs HTTPS.');
    var verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    var challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    await FSDB.setMeta('dropboxPending', { appKey: appKey, verifier: verifier });
    var url = 'https://www.dropbox.com/oauth2/authorize?' + new URLSearchParams({
      client_id: appKey,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      token_access_type: 'offline'
    }).toString();
    return url;
  }

  async function tokenRequest(params) {
    var res = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString()
    });
    var j = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error('Dropbox sign-in failed: ' + (j.error_description || j.error || res.status));
    return j;
  }

  async function dropboxFinishAuth(code) {
    var p = await FSDB.getMeta('dropboxPending');
    if (!p) throw new Error('Start the Dropbox connection again.');
    var j = await tokenRequest({
      code: code.trim(), grant_type: 'authorization_code', code_verifier: p.verifier, client_id: p.appKey
    });
    await FSDB.setMeta('dropbox', {
      appKey: p.appKey,
      refreshToken: j.refresh_token,
      accessToken: j.access_token,
      expiresAt: Date.now() + (j.expires_in || 14400) * 1000,
      account: j.account_id
    });
    await FSDB.setMeta('dropboxPending', undefined);
    await FSDB.setMeta('syncMethod', 'dropbox');
    return sync({ interactive: true });
  }

  async function dropboxToken(force) {
    var d = await FSDB.getMeta('dropbox');
    if (!d) throw new Error('Dropbox is not connected.');
    if (!force && d.accessToken && d.expiresAt - 60000 > Date.now()) return d.accessToken;
    var j = await tokenRequest({ grant_type: 'refresh_token', refresh_token: d.refreshToken, client_id: d.appKey });
    d.accessToken = j.access_token;
    d.expiresAt = Date.now() + (j.expires_in || 14400) * 1000;
    await FSDB.setMeta('dropbox', d);
    return d.accessToken;
  }

  async function dbxFetch(url, init) {
    for (var i = 0; i < 2; i++) {
      init.headers = init.headers || {};
      init.headers.Authorization = 'Bearer ' + (await dropboxToken(i > 0));
      init.cache = 'no-store';
      var res = await fetch(url, init);
      if (res.status !== 401) return res;
    }
    throw new Error('Dropbox rejected the sign-in. Disconnect and connect again.');
  }

  function dropboxAdapter() {
    var path = (self.FS_CONFIG && FS_CONFIG.dropboxPath) || '/food-storage.json';
    return {
      name: 'dropbox',
      read: async function () {
        var res = await dbxFetch('https://content.dropboxapi.com/2/files/download', {
          method: 'POST', headers: { 'Dropbox-API-Arg': JSON.stringify({ path: path }) }
        });
        if (res.status === 409) {
          var err = await res.text();
          if (/not_found/.test(err)) return { text: '', version: null };
          throw new Error('Dropbox download failed: ' + err);
        }
        if (!res.ok) throw new Error('Dropbox download failed (' + res.status + ')');
        var meta = null;
        try { meta = JSON.parse(res.headers.get('Dropbox-API-Result') || 'null'); } catch (e) { /* ignore */ }
        var text = await res.text();
        var rev = meta && meta.rev;
        if (!rev) {
          var m = await dbxFetch('https://api.dropboxapi.com/2/files/get_metadata', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: path })
          });
          if (m.ok) rev = (await m.json()).rev;
        }
        return { text: text, version: rev || null };
      },
      write: async function (text, rev) {
        var arg = {
          path: path,
          mode: rev ? { '.tag': 'update', update: rev } : { '.tag': 'add' },
          autorename: false,
          mute: true
        };
        var res = await dbxFetch('https://content.dropboxapi.com/2/files/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': JSON.stringify(arg) },
          body: new Blob([text])
        });
        if (res.status === 409) {
          var err = await res.text();
          if (/conflict/.test(err)) throw conflictError();
          throw new Error('Dropbox upload failed: ' + err);
        }
        if (!res.ok) throw new Error('Dropbox upload failed (' + res.status + ')');
      }
    };
  }

  // ---------- Orchestration ----------
  async function currentAdapter(interactive) {
    var method = await FSDB.getMeta('syncMethod');
    if (method === 'file') {
      var handle = await FSDB.getMeta('syncFile');
      if (!handle) return null;
      if (!(await filePermission(handle, interactive))) {
        var e = new Error('Click "Sync now" to allow access to the sync file.');
        e.needsGesture = true;
        throw e;
      }
      return fileAdapter(handle);
    }
    if (method === 'dropbox' && (await FSDB.getMeta('dropbox'))) return dropboxAdapter();
    return null;
  }

  async function sync(opts) {
    opts = opts || {};
    if (running) { pending = true; return running; }
    running = (async function () {
      try {
        var adapter = await currentAdapter(!!opts.interactive);
        if (!adapter) return null;
        if (!navigator.onLine && adapter.name === 'dropbox') throw new Error('Offline. Will sync when back online.');
        emit({ type: 'syncing', method: adapter.name });
        var r = await runAdapter(adapter);
        var info = { at: Date.now(), method: adapter.name, ok: true, applied: r.applied, wrote: r.wrote };
        await FSDB.setMeta('lastSync', info);
        emit({ type: 'synced', info: info });
        return info;
      } catch (e) {
        var fail = { at: Date.now(), ok: false, error: e.message || String(e), needsGesture: !!e.needsGesture };
        emit({ type: 'error', info: fail });
        if (opts.interactive) throw e;
        return fail;
      }
    })();
    try { return await running; } finally {
      running = null;
      if (pending) { pending = false; schedule(500); }
    }
  }

  /** Call after any local change; syncs a few seconds later. */
  function schedule(delay) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () { sync(); }, delay == null ? 4000 : delay);
  }

  async function unlink() {
    await FSDB.setMeta('syncMethod', undefined);
    await FSDB.setMeta('syncFile', undefined);
    await FSDB.setMeta('dropbox', undefined);
    await FSDB.setMeta('lastSync', undefined);
    emit({ type: 'unlinked' });
  }

  async function status() {
    var method = await FSDB.getMeta('syncMethod');
    var out = { method: method || null, last: await FSDB.getMeta('lastSync'), fileSupported: fileSupported };
    if (method === 'file') {
      var h = await FSDB.getMeta('syncFile');
      out.fileName = h && h.name;
      out.permission = h ? await h.queryPermission({ mode: 'readwrite' }) : 'denied';
    }
    return out;
  }

  function startAuto() {
    clearInterval(pollTimer);
    pollTimer = setInterval(function () { if (document.visibilityState === 'visible') sync(); }, 60000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') schedule(300);
      else sync();
    });
    self.addEventListener('online', function () { schedule(300); });
    schedule(300);
  }

  // ---------- Backup files ----------
  function backupName() { return 'food-storage-backup-' + new Date().toISOString().slice(0, 10) + '.json'; }

  async function backupBlob() {
    var data = await FSDB.exportAll();
    return new Blob([FSMerge.serialize(data, { device: await deviceName() })], { type: 'application/json' });
  }

  async function exportDownload() {
    var blob = await backupBlob();
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = backupName();
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function canShareFiles() {
    try {
      return !!(navigator.canShare && navigator.canShare({ files: [new File(['{}'], 'x.json', { type: 'application/json' })] }));
    } catch (e) { return false; }
  }

  async function exportShare() {
    var file = new File([await backupBlob()], backupName(), { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Food storage backup' });
        return true;
      } catch (e) {
        if (e.name === 'AbortError') return false;
        throw e;
      }
    }
    await exportDownload();
    return true;
  }

  /** Import a backup file. mode: 'merge' (default) or 'replace'. */
  async function importText(text, mode) {
    var data = FSMerge.parse(text);
    if (mode === 'replace') {
      await FSDB.replaceAll(data);
      return { replaced: true, count: data.items.filter(function (i) { return !i.deleted; }).length };
    }
    var r = await applyData(data);
    return { applied: r.applied };
  }

  self.FSSync = {
    on: on,
    sync: sync,
    schedule: schedule,
    startAuto: startAuto,
    status: status,
    unlink: unlink,
    fileSupported: fileSupported,
    linkFile: linkFile,
    dropboxStartAuth: dropboxStartAuth,
    dropboxFinishAuth: dropboxFinishAuth,
    exportDownload: exportDownload,
    exportShare: exportShare,
    canShareFiles: canShareFiles,
    importText: importText
  };
})();

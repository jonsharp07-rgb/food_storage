/* Food Storage Inventory: UI, state and domain logic. */
(function () {
  'use strict';

  var APP_VERSION = '1.2.0';

  // ---------- Defaults for the user-extensible lists ----------
  var DEFAULT_OPTIONS = {
    storageType: ['Mylar bag', 'Vacuum sealed', 'Can (commercial)', '#10 can', 'Glass jar', 'Food-grade bucket',
      'PETE bottle', 'Original packaging', 'Freezer bag', 'Plastic container'],
    preservationType: ['Commercially canned', 'Pressure canned', 'Water-bath canned', 'Freeze dried', 'Dehydrated',
      'Dry goods (O2 absorber)', 'Dry goods', 'Frozen', 'Fermented', 'Pickled', 'Smoked / cured', 'Shelf-stable packaged'],
    category: ['Grains', 'Beans & legumes', 'Meat & protein', 'Fruit', 'Vegetables', 'Dairy & eggs', 'Fats & oils',
      'Sugar & honey', 'Baking', 'Spices & condiments', 'Soups & meals', 'Beverages', 'Water', 'Other'],
    unit: ['each', 'can', 'jar', 'bag', 'bucket', 'box', 'bottle', 'lb', 'oz', 'kg', 'g', 'gal', 'qt', 'L']
  };
  var LIST_LABELS = { storageType: 'Storage types', preservationType: 'Preservation types', category: 'Categories', unit: 'Units' };

  // ---------- State ----------
  var S = {
    items: new Map(), locations: new Map(), options: new Map(), shopping: new Map(),
    soonDays: 90
  };
  var derivedCache = new WeakMap();
  var derivedKey = '';
  var placesVersion = 0; // bumped when locations/containers change so derived labels refresh
  var ui = {
    list: { q: '', location: '', category: '', storageType: '', preservationType: '', status: '', sort: 'name' },
    placeGroup: 'category',
    results: [], shown: 0, observer: null, currentView: null, formDirty: false
  };

  // ---------- Helpers ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function uid() {
    if (self.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function num(v, fallback) {
    var n = parseFloat(String(v == null ? '' : v).replace(',', '.'));
    return isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
  }
  function round(n) { return Math.round(n * 1000) / 1000; }
  function fmtQty(n) { return String(round(n)); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dateStr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return dateStr(new Date()); }
  function parseDate(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, n) { var d = parseDate(s); d.setDate(d.getDate() + n); return dateStr(d); }
  function addYears(s, n) { var d = parseDate(s); d.setFullYear(d.getFullYear() + n); return dateStr(d); }
  function daysBetween(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 864e5); }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(s) { if (!s) return ''; var d = parseDate(s); return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear(); }
  function fmtMonth(s) { var d = parseDate(s); return MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }
  function fmtAgo(ms) {
    var s = Math.round((Date.now() - ms) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return new Date(ms).toLocaleString();
  }
  function live(map) { return Array.from(map.values()).filter(function (r) { return !r.deleted; }); }
  function byName(a, b) { return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }); }
  function normCode(c) { return self.FSScanner ? FSScanner.normalize(c) : String(c || '').trim(); }

  // ---------- Options (user-extensible lists) ----------
  function optionId(list, value) { return list + ':' + value.trim().toLowerCase(); }
  function optionValues(list) {
    var seen = new Map();
    DEFAULT_OPTIONS[list].forEach(function (v) { seen.set(optionId(list, v), v); });
    S.options.forEach(function (o) {
      if (o.list && o.list !== list) return;
      if (o.id.indexOf(list + ':') !== 0) return;
      if (o.deleted) seen.delete(o.id); else seen.set(o.id, o.value);
    });
    var vals = Array.from(seen.values());
    if (list !== 'unit') vals.sort(function (a, b) { return a.localeCompare(b); });
    return vals;
  }
  async function addOption(list, value) {
    value = (value || '').trim();
    if (!value) return;
    var id = optionId(list, value);
    var rec = { id: id, list: list, value: value, updatedAt: FSMerge.nextTimestamp(S.options.get(id)) };
    await saveRecord('options', rec);
  }
  async function removeOption(list, value) {
    var id = optionId(list, value);
    await saveRecord('options', FSMerge.makeTombstone(id, FSMerge.nextTimestamp(S.options.get(id))));
  }

  // ---------- Derived item data ----------
  function fifo(batches) {
    return (batches || []).slice().sort(function (a, b) {
      var ea = a.expires || '9999-99-99', eb = b.expires || '9999-99-99';
      if (ea !== eb) return ea < eb ? -1 : 1;
      var pa = a.purchased || '9999-99-99', pb = b.purchased || '9999-99-99';
      if (pa !== pb) return pa < pb ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
  }

  function derive(item) {
    var key = today() + '|' + S.soonDays + '|' + placesVersion;
    if (key !== derivedKey) { derivedCache = new WeakMap(); derivedKey = key; }
    var d = derivedCache.get(item);
    if (d) return d;
    var t = today(), soon = addDays(t, S.soonDays);
    var batches = fifo(item.batches).filter(function (b) { return b.qty > 0; });
    var total = 0, expiredQty = 0, soonQty = 0, nextExp = null, oldestPurchased = null;
    var placeIds = new Set(), containerIds = [], placeHay = [];
    if (item.locationId) placeIds.add(item.locationId);
    batches.forEach(function (b) {
      total += b.qty;
      if (b.expires) {
        if (!nextExp) nextExp = b.expires;
        if (b.expires < t) expiredQty += b.qty;
        else if (b.expires <= soon) soonQty += b.qty;
      }
      if (b.purchased && (!oldestPurchased || b.purchased < oldestPurchased)) oldestPurchased = b.purchased;
      var p = batchPlace(item, b);
      if (p.locId) placeIds.add(p.locId);
      if (p.container) {
        placeIds.add(p.container.id);
        if (containerIds.indexOf(p.container.id) === -1) {
          containerIds.push(p.container.id);
          placeHay.push(p.container.name, p.container.code, placeName(p.locId));
        }
      }
    });
    total = round(total);
    var locName = placeName(item.locationId);
    var where;
    if (containerIds.length === 1) {
      var c = S.locations.get(containerIds[0]);
      where = [placeName(c.parentId || item.locationId), containerLabel(c)].filter(Boolean).join(' › ');
    } else if (containerIds.length > 1) {
      where = [locName, containerIds.length + ' containers'].filter(Boolean).join(' · ');
    } else {
      where = [locName, item.shelf].filter(Boolean).join(' / ');
    }
    var minQty = num(item.minQty, 0);
    d = {
      batches: batches,
      total: total,
      expiredQty: round(expiredQty),
      soonQty: round(soonQty),
      nextExp: nextExp,
      oldestPurchased: oldestPurchased,
      locName: locName,
      where: where,
      placeIds: placeIds,
      low: minQty > 0 && total <= minQty,
      out: total <= 0,
      hay: [item.name, item.brand, item.barcode, item.notes, item.shelf, locName, item.category,
        item.storageType, item.preservationType].concat(placeHay).join(' ').toLowerCase()
    };
    derivedCache.set(item, d);
    return d;
  }

  // ---------- Locations and containers (bins, buckets, totes…) ----------
  // Both live in the "locations" collection. Containers have type 'container',
  // an optional parentId (the location they sit in), a short code and a kind.
  var CONTAINER_KINDS = ['Bin', 'Bucket', 'Tote', 'Box', 'Crate', 'Shelf', 'Drawer', 'Cabinet', 'Freezer', 'Barrel'];

  function getPlace(id) { var p = id && S.locations.get(id); return p && !p.deleted ? p : null; }
  function isContainer(p) { return !!p && p.type === 'container'; }
  function placeName(id) { var p = getPlace(id); return p ? p.name : ''; }
  function containerLabel(c) { return c.name + (c.code && c.code !== c.name ? ' (' + c.code + ')' : ''); }
  function topLocations() { return live(S.locations).filter(function (p) { return !isContainer(p); }).sort(byName); }
  function containersIn(parentId) {
    return live(S.locations).filter(function (p) {
      if (!isContainer(p)) return false;
      return parentId === null ? !getPlace(p.parentId) : p.parentId === parentId;
    }).sort(function (a, b) { return (a.code || a.name).localeCompare(b.code || b.name, undefined, { numeric: true }); });
  }

  /** Where a batch physically is: its container (if any) and the location that holds it. */
  function batchPlace(item, b) {
    var c = getPlace(b.containerId);
    if (isContainer(c)) return { container: c, locId: getPlace(c.parentId) ? c.parentId : (getPlace(item.locationId) ? item.locationId : '') };
    return { container: null, locId: getPlace(item.locationId) ? item.locationId : '' };
  }

  function nextContainerCode(kind) {
    var max = 0;
    live(S.locations).forEach(function (p) {
      var m = isContainer(p) && /(\d+)\s*$/.exec(p.code || '');
      if (m) max = Math.max(max, parseInt(m[1], 10));
    });
    var prefix = (kind || 'C').replace(/[^A-Za-z]/g, '').slice(0, 1).toUpperCase() || 'C';
    var n = String(max + 1);
    while (n.length < 3) n = '0' + n;
    return prefix + '-' + n;
  }

  function findPlaceByCode(code) {
    var c = String(code || '').trim().toLowerCase();
    if (!c) return null;
    return live(S.locations).find(function (p) { return p.code && p.code.toLowerCase() === c; }) || null;
  }

  /** Create a container from a single typed name, e.g. "Bucket 12". */
  async function quickCreateContainer(name, parentId) {
    var first = name.split(/\s+/)[0].toLowerCase();
    var kind = CONTAINER_KINDS.find(function (k) { return k.toLowerCase() === first || k.toLowerCase() + 's' === first; }) || '';
    var rec = { id: uid(), type: 'container', name: name, kind: kind, code: nextContainerCode(kind || name), parentId: getPlace(parentId) && !isContainer(getPlace(parentId)) ? parentId : '', notes: '', updatedAt: Date.now() };
    await saveRecord('locations', rec);
    return rec;
  }

  function expiryInfo(exp) {
    if (!exp) return { label: 'No date', cls: 'exp-none' };
    var d = daysBetween(today(), exp);
    if (d < 0) return { label: 'Expired ' + (d > -60 ? (-d) + 'd ago' : fmtMonth(exp)), cls: 'exp-expired' };
    if (d === 0) return { label: 'Expires today', cls: 'exp-expired' };
    if (d <= S.soonDays) return { label: d <= 60 ? d + ' days left' : Math.round(d / 30.4) + ' months left', cls: 'exp-soon' };
    return { label: fmtMonth(exp), cls: 'exp-ok' };
  }

  function stats() {
    var items = live(S.items);
    var out = { total: items.length, expired: [], soon: [], low: [], batches: [] };
    items.forEach(function (it) {
      var d = derive(it);
      if (d.expiredQty > 0) out.expired.push(it);
      if (d.soonQty > 0) out.soon.push(it);
      if (d.low) out.low.push(it);
      d.batches.forEach(function (b) { out.batches.push({ item: it, batch: b }); });
    });
    var byExp = function (a, b) { return (derive(a).nextExp || '9') < (derive(b).nextExp || '9') ? -1 : 1; };
    out.expired.sort(byExp);
    out.soon.sort(byExp);
    out.low.sort(byName);
    out.batches = out.batches.filter(function (x) { return x.batch.expires; })
      .sort(function (a, b) { return a.batch.expires < b.batch.expires ? -1 : a.batch.expires > b.batch.expires ? 1 : 0; });
    out.shoppingOpen = live(S.shopping).filter(function (s) { return !s.done; }).length;
    return out;
  }

  // ---------- Persistence ----------
  var persistRequested = false;
  async function saveRecord(store, rec) {
    await FSDB.put(store, rec);
    if (S[store] instanceof Map) S[store].set(rec.id, rec);
    if (store === 'locations') placesVersion++;
    if (!persistRequested && navigator.storage && navigator.storage.persist) {
      persistRequested = true;
      navigator.storage.persist().catch(function () {});
    }
    dataChanged();
  }

  async function saveItem(item, prev) {
    item.updatedAt = FSMerge.nextTimestamp(prev || S.items.get(item.id));
    await saveRecord('items', item);
    return item;
  }

  async function deleteItem(item) {
    var stamp = FSMerge.nextTimestamp(item);
    if (item.photoId) await FSDB.put('photos', FSMerge.makeTombstone(item.photoId, stamp));
    await saveRecord('items', FSMerge.makeTombstone(item.id, stamp));
  }

  var renderTimer = null;
  function dataChanged(fromSync) {
    updateBadges();
    if (!fromSync) FSSync.schedule();
    clearTimeout(renderTimer);
    renderTimer = setTimeout(function () {
      if (ui.currentView === 'edit') return; // never clobber an open form
      route(true);
    }, 0);
  }

  async function loadAll() {
    var lists = await Promise.all(['items', 'locations', 'options', 'shopping'].map(FSDB.getAll));
    ['items', 'locations', 'options', 'shopping'].forEach(function (name, i) {
      S[name] = new Map(lists[i].map(function (r) { return [r.id, r]; }));
    });
    placesVersion++;
    S.soonDays = await FSDB.getMeta('soonDays', 90);
  }

  // ---------- Item actions ----------
  /** Use stock oldest-first. batchIds (optional Set) limits it to batches in one place, e.g. a bucket. */
  async function useQty(item, amount, batchIds) {
    var d = derive(item);
    if (!(amount > 0)) return;
    var pool = batchIds ? d.batches.filter(function (b) { return batchIds.has(b.id); }) : d.batches;
    var avail = round(pool.reduce(function (s, b) { return s + b.qty; }, 0));
    if (avail <= 0) { toast('None left of ' + item.name + (batchIds ? ' here' : '')); return; }
    amount = Math.min(amount, avail);
    var before = clone(item);
    var next = clone(item);
    var left = amount;
    fifo(next.batches).forEach(function (b) {
      if (left <= 0 || b.qty <= 0 || (batchIds && !batchIds.has(b.id))) return;
      var take = Math.min(b.qty, left);
      var target = next.batches.find(function (x) { return x.id === b.id; });
      target.qty = round(target.qty - take);
      left = round(left - take);
    });
    next.batches = next.batches.filter(function (b) { return b.qty > 0; });
    await saveItem(next, item);
    toast('Used ' + fmtQty(amount) + ' ' + (item.unit || '') + ' of ' + item.name, {
      action: 'Undo',
      onAction: async function () {
        var cur = S.items.get(item.id);
        if (!cur || cur.deleted) return;
        var restored = clone(cur);
        restored.batches = before.batches;
        await saveItem(restored, cur);
      }
    });
  }

  async function addBatch(item, batch) {
    var next = clone(item);
    next.batches = (next.batches || []).concat([batch]);
    await saveItem(next, item);
  }

  /** Container of the most recently added batch, used as the default for new stock. */
  function lastContainerId(item) {
    var bs = (item.batches || []).filter(function (b) { return isContainer(getPlace(b.containerId)); });
    return bs.length ? bs[bs.length - 1].containerId : '';
  }

  function findByBarcode(code) {
    var n = normCode(code);
    if (!n) return [];
    return live(S.items).filter(function (it) { return it.barcode && normCode(it.barcode) === n; });
  }

  /** If a scanned/typed value is a location label (QR URL or code), return that place. */
  function placeFromCode(code) {
    var m = /#\/place\/([^?&#\s]+)/.exec(code || '');
    if (m) return getPlace(decodeURIComponent(m[1])) || { missing: true };
    return findPlaceByCode(code);
  }

  async function scanFlow() {
    var code = await FSScanner.scan({ title: 'Scan an item or a bin label' });
    if (!code) return;
    var place = placeFromCode(code);
    if (place) {
      if (place.missing) toast('That label belongs to a location that was deleted or has not synced to this device yet.', { error: true });
      else location.hash = '#/place/' + encodeURIComponent(place.id);
      return;
    }
    var matches = findByBarcode(code);
    if (matches.length === 1) {
      location.hash = '#/item/' + encodeURIComponent(matches[0].id) + '?scanned=1';
    } else if (matches.length > 1) {
      ui.list.q = code;
      location.hash = '#/items';
      toast(matches.length + ' items share this barcode');
    } else {
      location.hash = '#/new?barcode=' + encodeURIComponent(code);
    }
  }

  async function lookupBarcode(code) {
    var res = await fetch('https://world.openfoodfacts.org/api/v2/product/' + encodeURIComponent(code) +
      '.json?fields=product_name,brands,quantity');
    if (!res.ok) throw new Error('Not found');
    var j = await res.json();
    if (!j || j.status !== 1 || !j.product) throw new Error('Not found');
    return j.product;
  }

  // ---------- Photos ----------
  function resizeImage(file, maxSize, quality) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', quality));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Could not read that image')); };
      img.src = url;
    });
  }

  // ---------- UI primitives ----------
  function toast(msg, opts) {
    opts = opts || {};
    var box = $('#toasts');
    var t = document.createElement('div');
    t.className = 'toast' + (opts.error ? ' toast-error' : '');
    t.setAttribute('role', opts.error ? 'alert' : 'status');
    t.innerHTML = '<span>' + esc(msg) + '</span>';
    if (opts.action) {
      var b = document.createElement('button');
      b.className = 'btn btn-small';
      b.textContent = opts.action;
      b.onclick = function () { t.remove(); opts.onAction(); };
      t.appendChild(b);
    }
    box.appendChild(t);
    setTimeout(function () { t.remove(); }, opts.duration || (opts.action ? 7000 : 3500));
  }

  /** Simple modal form. fields: HTML for the form body. Resolves FormData or null. */
  function modal(title, fields, submitLabel) {
    return new Promise(function (resolve) {
      var wrap = document.createElement('div');
      wrap.className = 'modal-backdrop';
      wrap.innerHTML = '<form class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
        '<h2 id="modal-title">' + esc(title) + '</h2>' + fields +
        '<div class="form-actions"><button type="button" class="btn" data-cancel>Cancel</button>' +
        '<button type="submit" class="btn btn-primary">' + esc(submitLabel || 'Save') + '</button></div></form>';
      document.body.appendChild(wrap);
      var form = $('form', wrap);
      function done(v) { wrap.remove(); document.removeEventListener('keydown', key); resolve(v); }
      function key(e) { if (e.key === 'Escape') done(null); }
      document.addEventListener('keydown', key);
      $('[data-cancel]', wrap).onclick = function () { done(null); };
      wrap.addEventListener('click', function (e) { if (e.target === wrap) done(null); });
      bindDateHelpers(form);
      bindContainerSelects(form);
      form.onsubmit = function (e) { e.preventDefault(); done(new FormData(form)); };
      var first = $('input:not([type=hidden]),select,textarea', form);
      if (first) setTimeout(function () { first.focus(); if (first.select) first.select(); }, 30);
    });
  }

  function batchFields(b, unit, opts) {
    b = b || {};
    opts = opts || {};
    return '<div class="grid2">' +
      field('Quantity' + (unit ? ' (' + esc(unit) + ')' : ''), '<input name="qty" type="number" inputmode="decimal" step="any" min="0" required value="' + esc(b.qty != null ? b.qty : 1) + '">') +
      field('Purchased / packed', '<input name="purchased" type="date" value="' + esc(b.purchased || today()) + '">') +
      '</div>' +
      field('Best by / expires', '<input name="expires" type="date" value="' + esc(b.expires || '') + '">' + dateHelpers()) +
      field('Container (bin, bucket…)', containerSelect(b.containerId || '', opts.parentId), 'Optional. Leave empty if it sits loose in the item\'s location.');
  }

  function containerSelect(current, parentId) {
    var html = '<select name="containerId" data-parent="' + esc(parentId || '') + '"><option value="">— Not in a container —</option>';
    var groups = topLocations().map(function (l) { return { label: l.name, list: containersIn(l.id) }; });
    groups.push({ label: 'No location', list: containersIn(null) });
    groups.forEach(function (g) {
      if (!g.list.length) return;
      html += '<optgroup label="' + esc(g.label) + '">' + g.list.map(function (c) {
        return '<option value="' + esc(c.id) + '"' + (c.id === current ? ' selected' : '') + '>' + esc(containerLabel(c)) + '</option>';
      }).join('') + '</optgroup>';
    });
    return html + '<option value="__new">+ New container…</option></select>';
  }

  function bindContainerSelects(root, getParent) {
    $$('select[name=containerId]', root).forEach(function (sel) {
      sel.addEventListener('change', async function () {
        if (sel.value !== '__new') return;
        var name = (prompt('Name of the new bin, bucket or other container (e.g. "Bucket 12"):') || '').trim();
        if (!name) { sel.value = ''; return; }
        var parent = (getParent && getParent()) || sel.getAttribute('data-parent') || '';
        var c = await quickCreateContainer(name, parent);
        var opt = document.createElement('option');
        opt.value = c.id; opt.textContent = containerLabel(c);
        sel.insertBefore(opt, sel.lastElementChild);
        sel.value = c.id;
        toast('Created ' + containerLabel(c) + '. Print its label from Locations.');
      });
    });
  }

  function dateHelpers() {
    return '<div class="chips date-helpers" aria-label="Quick shelf life">' +
      [['+6 mo', 0.5], ['+1 yr', 1], ['+2 yr', 2], ['+5 yr', 5], ['+10 yr', 10], ['+25 yr', 25]].map(function (x) {
        return '<button type="button" class="chip" data-years="' + x[1] + '">' + x[0] + '</button>';
      }).join('') + '</div>';
  }

  function bindDateHelpers(root) {
    $$('[data-years]', root).forEach(function (btn) {
      btn.onclick = function () {
        var form = btn.closest('form');
        var base = (form.elements.purchased && form.elements.purchased.value) || today();
        var y = parseFloat(btn.getAttribute('data-years'));
        var v = y < 1 ? dateStr(new Date(parseDate(base).setMonth(parseDate(base).getMonth() + Math.round(y * 12)))) : addYears(base, y);
        form.elements.expires.value = v;
      };
    });
  }

  function field(label, control, hint) {
    return '<label class="field"><span class="field-label">' + label + '</span>' + control +
      (hint ? '<span class="field-hint">' + hint + '</span>' : '') + '</label>';
  }

  function readBatch(fd, id) {
    var cid = fd.get('containerId') || '';
    var b = {
      id: id || uid(),
      qty: round(Math.max(0, num(fd.get('qty'), 0))),
      purchased: fd.get('purchased') || '',
      expires: fd.get('expires') || ''
    };
    if (cid && cid !== '__new') b.containerId = cid;
    return b;
  }

  function locationValues() {
    return topLocations().map(function (l) { return { value: l.id, label: l.name }; });
  }

  function selectOptions(values, current, placeholder) {
    var html = '<option value="">' + esc(placeholder || '—') + '</option>';
    var has = false;
    values.forEach(function (v) {
      var val = typeof v === 'string' ? v : v.value, label = typeof v === 'string' ? v : v.label;
      if (val === current) has = true;
      html += '<option value="' + esc(val) + '"' + (val === current ? ' selected' : '') + '>' + esc(label) + '</option>';
    });
    if (current && !has) html += '<option value="' + esc(current) + '" selected>' + esc(current) + '</option>';
    return html;
  }

  function thumbHTML(item, cls) {
    if (item.thumb) return '<img class="' + (cls || 'thumb') + '" src="' + esc(item.thumb) + '" alt="">';
    var letter = (item.name || '?').trim().charAt(0).toUpperCase();
    return '<span class="' + (cls || 'thumb') + ' thumb-placeholder" aria-hidden="true">' + esc(letter) + '</span>';
  }

  // ---------- Views ----------
  var views = {};

  views.dashboard = {
    title: 'Home',
    render: async function () {
      var st = stats();
      var sync = await FSSync.status();
      var syncLine = '';
      if (sync.method) {
        var last = sync.last;
        syncLine = '<p class="muted sync-line">Sync (' + (sync.method === 'file' ? 'linked file' : 'Dropbox') + '): ' +
          (last ? (last.ok ? 'last synced ' + fmtAgo(last.at) : '<span class="text-danger">' + esc(last.error) + '</span>') : 'not yet synced') +
          ' · <button class="link" data-action="sync">Sync now</button></p>';
      }
      if (!st.total) {
        return '<section class="empty-state"><h1>Welcome</h1>' +
          '<p>Track your long-term food storage: what you have, where it is, and what to use first.</p>' +
          '<div class="btn-row"><button class="btn btn-primary btn-large" data-action="scan">Scan a barcode</button>' +
          '<a class="btn btn-large" href="#/new">Add an item</a></div>' +
          '<p class="muted">Already using this app on another device? Go to <a href="#/settings">Settings</a> to sync or import a backup.</p>' +
          syncLine + '</section>';
      }
      function tile(n, label, href, cls) {
        return '<a class="tile ' + (cls || '') + '" href="' + href + '"><span class="tile-num">' + n + '</span><span class="tile-label">' + label + '</span></a>';
      }
      function itemList(items, kind) {
        if (!items.length) return '<p class="muted">Nothing here.</p>';
        return '<ul class="mini-list">' + items.slice(0, 8).map(function (it) {
          var d = derive(it);
          var right = kind === 'low'
            ? '<span class="badge badge-warn">' + fmtQty(d.total) + ' / ' + fmtQty(num(it.minQty)) + ' ' + esc(it.unit || '') + '</span>'
            : '<span class="badge ' + expiryInfo(d.nextExp).cls + '">' + esc(expiryInfo(d.nextExp).label) + '</span>';
          var qty = kind === 'expired' ? d.expiredQty : kind === 'soon' ? d.soonQty : null;
          return '<li><a href="#/item/' + encodeURIComponent(it.id) + '">' + thumbHTML(it, 'thumb thumb-sm') +
            '<span class="mini-name">' + esc(it.name) + (qty != null ? ' <span class="muted">× ' + fmtQty(qty) + '</span>' : '') + '</span>' + right + '</a></li>';
        }).join('') + '</ul>';
      }
      var useFirst = st.batches.slice(0, 6).map(function (x) {
        var e = expiryInfo(x.batch.expires);
        return '<li><a href="#/item/' + encodeURIComponent(x.item.id) + '">' + thumbHTML(x.item, 'thumb thumb-sm') +
          '<span class="mini-name">' + esc(x.item.name) + ' <span class="muted">× ' + fmtQty(x.batch.qty) + ' ' + esc(x.item.unit || '') +
          (x.item.shelf || derive(x.item).locName ? ' · ' + esc([derive(x.item).locName, x.item.shelf].filter(Boolean).join(' / ')) : '') +
          '</span></span><span class="badge ' + e.cls + '">' + esc(e.label) + '</span></a></li>';
      }).join('');
      return '<h1 class="page-title">Home</h1>' +
        '<div class="tiles">' +
        tile(st.total, 'Items', '#/items') +
        tile(st.expired.length, 'Expired', '#/items?status=expired', st.expired.length ? 'tile-danger' : '') +
        tile(st.soon.length, 'Expiring in ' + S.soonDays + ' days', '#/items?status=soon', st.soon.length ? 'tile-warn' : '') +
        tile(st.low.length, 'Low stock', '#/items?status=low', st.low.length ? 'tile-warn' : '') +
        tile(st.shoppingOpen + st.low.length, 'On shopping list', '#/shopping') +
        '</div>' +
        '<div class="btn-row"><button class="btn btn-primary" data-action="scan">Scan</button><a class="btn" href="#/new">Add item</a><a class="btn" href="#/places">Locations &amp; bins</a></div>' +
        syncLine +
        '<div class="cards">' +
        (st.expired.length ? '<section class="card card-danger"><h2>Expired</h2>' + itemList(st.expired, 'expired') +
          (st.expired.length > 8 ? '<a href="#/items?status=expired">See all ' + st.expired.length + '</a>' : '') + '</section>' : '') +
        '<section class="card"><h2>Expiring soon</h2>' + itemList(st.soon, 'soon') +
          (st.soon.length > 8 ? '<a href="#/items?status=soon">See all ' + st.soon.length + '</a>' : '') + '</section>' +
        '<section class="card"><h2>Use first (oldest first)</h2>' + (useFirst ? '<ul class="mini-list">' + useFirst + '</ul>' : '<p class="muted">Add best-by dates to see what to rotate next.</p>') +
          '<a href="#/items?sort=expiry">See rotation order</a></section>' +
        '<section class="card"><h2>Low stock</h2>' + itemList(st.low, 'low') +
          (st.low.length ? '<a href="#/shopping">Open shopping list</a>' : '') + '</section>' +
        '</div>';
    }
  };

  // ----- Items list -----
  var SORTS = {
    name: { label: 'Name', fn: byName },
    expiry: {
      label: 'Expires soonest (rotation)', fn: function (a, b) {
        var ea = derive(a).nextExp || '9999', eb = derive(b).nextExp || '9999';
        return ea < eb ? -1 : ea > eb ? 1 : byName(a, b);
      }
    },
    purchased: {
      label: 'Oldest purchase first', fn: function (a, b) {
        var ea = derive(a).oldestPurchased || '9999', eb = derive(b).oldestPurchased || '9999';
        return ea < eb ? -1 : ea > eb ? 1 : byName(a, b);
      }
    },
    qty: { label: 'Quantity (low first)', fn: function (a, b) { return derive(a).total - derive(b).total || byName(a, b); } },
    location: {
      label: 'Location', fn: function (a, b) {
        var la = derive(a).where || '~', lb = derive(b).where || '~';
        return la.localeCompare(lb, undefined, { numeric: true }) || byName(a, b);
      }
    },
    updated: { label: 'Recently updated', fn: function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); } }
  };
  var STATUSES = { '': 'Any status', instock: 'In stock', expired: 'Expired', soon: 'Expiring soon', low: 'Low stock', out: 'Out of stock' };

  function filterItems() {
    var f = ui.list;
    var tokens = f.q.toLowerCase().split(/\s+/).filter(Boolean);
    var codeQ = normCode(f.q);
    var res = live(S.items).filter(function (it) {
      var d = derive(it);
      if (f.location && (f.location === '__none' ? d.placeIds.size : !d.placeIds.has(f.location))) return false;
      if (f.category && it.category !== f.category) return false;
      if (f.storageType && it.storageType !== f.storageType) return false;
      if (f.preservationType && it.preservationType !== f.preservationType) return false;
      switch (f.status) {
        case 'instock': if (d.out) return false; break;
        case 'expired': if (!d.expiredQty) return false; break;
        case 'soon': if (!d.soonQty) return false; break;
        case 'low': if (!d.low) return false; break;
        case 'out': if (!d.out) return false; break;
      }
      if (tokens.length) {
        if (codeQ && it.barcode && normCode(it.barcode) === codeQ) return true;
        for (var i = 0; i < tokens.length; i++) if (d.hay.indexOf(tokens[i]) === -1) return false;
      }
      return true;
    });
    res.sort((SORTS[f.sort] || SORTS.name).fn);
    return res;
  }

  function placeFilterValues() {
    var out = [];
    topLocations().forEach(function (l) {
      out.push({ value: l.id, label: l.name });
      containersIn(l.id).forEach(function (c) { out.push({ value: c.id, label: '\u00a0\u00a0\u00a0' + containerLabel(c) }); });
    });
    containersIn(null).forEach(function (c) { out.push({ value: c.id, label: containerLabel(c) }); });
    return out;
  }

  function rowHTML(it) {
    var d = derive(it);
    var e = expiryInfo(d.nextExp);
    var meta = [d.where, it.storageType, it.preservationType].filter(Boolean).map(esc).join(' · ');
    return '<li class="row' + (d.out ? ' row-out' : '') + '">' +
      '<a class="row-main" href="#/item/' + encodeURIComponent(it.id) + '">' + thumbHTML(it) +
      '<span class="row-text"><span class="row-name">' + esc(it.name) + (it.brand ? ' <span class="muted">' + esc(it.brand) + '</span>' : '') + '</span>' +
      '<span class="row-meta">' + (meta || '&nbsp;') + '</span></span>' +
      '<span class="row-side"><span class="row-qty' + (d.low ? ' text-warn' : '') + '">' + fmtQty(d.total) + ' ' + esc(it.unit || '') + '</span>' +
      (d.total > 0 ? '<span class="badge ' + e.cls + '">' + esc(e.label) + '</span>' : '<span class="badge badge-muted">Out</span>') + '</span></a>' +
      '<button class="row-use" data-use="' + esc(it.id) + '" aria-label="Use one ' + esc(it.name) + '"' + (d.total > 0 ? '' : ' disabled') + ' title="Use 1 (oldest first)">−1</button></li>';
  }

  function renderResults(reset) {
    var list = $('#item-list');
    if (!list) return;
    if (reset !== false) {
      ui.results = filterItems();
      ui.shown = 0;
      list.innerHTML = '';
    }
    var chunk = ui.results.slice(ui.shown, ui.shown + 80);
    list.insertAdjacentHTML('beforeend', chunk.map(rowHTML).join(''));
    ui.shown += chunk.length;
    var total = live(S.items).length;
    $('#result-count').textContent = ui.results.length === total
      ? total + ' item' + (total === 1 ? '' : 's')
      : ui.results.length + ' of ' + total + ' items';
    $('#list-empty').hidden = ui.results.length > 0;
    $('#list-more').hidden = ui.shown >= ui.results.length;
  }

  views.items = {
    title: 'Items',
    render: function (args) {
      var p = args.params;
      ['status', 'sort', 'location', 'category'].forEach(function (k) { if (p.has(k)) ui.list[k] = p.get(k); });
      if (p.has('status') && !p.has('sort') && (p.get('status') === 'expired' || p.get('status') === 'soon')) ui.list.sort = 'expiry';
      var f = ui.list;
      var locs = [{ value: '__none', label: '(No location)' }].concat(placeFilterValues());
      function sel(name, label, html) {
        return '<label class="filter"><span class="sr-only">' + label + '</span><select name="' + name + '" aria-label="' + label + '">' + html + '</select></label>';
      }
      var activeFilters = ['location', 'category', 'storageType', 'preservationType', 'status'].filter(function (k) { return f[k]; }).length;
      return '<div class="page-head"><h1 class="page-title">Items</h1><div class="btn-row"><a class="btn" href="#/places">Locations</a><a class="btn btn-primary" href="#/new">Add</a></div></div>' +
        '<form class="toolbar" id="list-form" role="search" onsubmit="return false">' +
        '<div class="search-wrap"><input type="search" name="q" id="search" placeholder="Search name, brand, barcode, shelf…" value="' + esc(f.q) + '" autocomplete="off" aria-label="Search">' +
        '<button type="button" class="btn icon-btn" data-action="scan-search" title="Scan to search" aria-label="Scan to search">' + ICON_SCAN + '</button></div>' +
        '<details class="filters"' + (activeFilters ? ' open' : '') + '><summary>Filter &amp; sort' + (activeFilters ? ' (' + activeFilters + ')' : '') + '</summary><div class="filter-grid">' +
        sel('sort', 'Sort', Object.keys(SORTS).map(function (k) { return '<option value="' + k + '"' + (f.sort === k ? ' selected' : '') + '>Sort: ' + SORTS[k].label + '</option>'; }).join('')) +
        sel('status', 'Status', Object.keys(STATUSES).map(function (k) { return '<option value="' + k + '"' + (f.status === k ? ' selected' : '') + '>' + STATUSES[k] + '</option>'; }).join('')) +
        sel('location', 'Location', selectOptions(locs, f.location, 'Any location')) +
        sel('category', 'Category', selectOptions(optionValues('category'), f.category, 'Any category')) +
        sel('storageType', 'Storage type', selectOptions(optionValues('storageType'), f.storageType, 'Any storage type')) +
        sel('preservationType', 'Preservation type', selectOptions(optionValues('preservationType'), f.preservationType, 'Any preservation')) +
        '<button type="button" class="btn" data-action="clear-filters">Clear</button>' +
        '</div></details></form>' +
        '<p class="muted" id="result-count" aria-live="polite"></p>' +
        '<ul class="item-list" id="item-list"></ul>' +
        '<p class="empty-state muted" id="list-empty" hidden>No items match. <a href="#/new">Add one</a>?</p>' +
        '<div id="list-more" class="list-more" hidden><button class="btn" data-action="more">Show more</button></div>';
    },
    bind: function () {
      var form = $('#list-form');
      var t = null;
      form.addEventListener('input', function (e) {
        var el = e.target;
        ui.list[el.name] = el.value;
        clearTimeout(t);
        t = setTimeout(renderResults, el.name === 'q' ? 120 : 0);
      });
      renderResults();
      if (ui.observer) ui.observer.disconnect();
      if ('IntersectionObserver' in self) {
        ui.observer = new IntersectionObserver(function (entries) {
          if (entries[0].isIntersecting && ui.shown < ui.results.length) renderResults(false);
        }, { rootMargin: '600px' });
        ui.observer.observe($('#list-more'));
      }
    },
    refresh: function () {
      var keep = ui.shown;
      var y = window.scrollY;
      renderResults();
      while (ui.shown < keep && ui.shown < ui.results.length) renderResults(false);
      window.scrollTo(0, y);
    }
  };

  // ----- Item detail -----
  views.item = {
    title: 'Item',
    render: function (args) {
      var it = S.items.get(args.id);
      if (!it || it.deleted) return '<p>Item not found. <a href="#/items">Back to items</a></p>';
      var d = derive(it);
      var where = [d.locName, it.shelf].filter(Boolean).join(' / ');
      var props = [
        ['Location', where], ['Category', it.category], ['Storage type', it.storageType],
        ['Preservation', it.preservationType], ['Barcode', it.barcode],
        ['Restock at', num(it.minQty) > 0 ? fmtQty(num(it.minQty)) + ' ' + (it.unit || '') : ''],
        ['Target stock', num(it.targetQty) > 0 ? fmtQty(num(it.targetQty)) + ' ' + (it.unit || '') : '']
      ].filter(function (p) { return p[1]; });
      var batches = d.batches.map(function (b, i) {
        var e = expiryInfo(b.expires);
        var bp = batchPlace(it, b);
        var placeLink = bp.container
          ? ' · <a href="#/place/' + encodeURIComponent(bp.container.id) + '">' + esc(containerLabel(bp.container)) + '</a>' +
            (bp.locId && bp.locId !== it.locationId ? ' in ' + esc(placeName(bp.locId)) : '')
          : '';
        return '<li class="batch' + (i === 0 ? ' batch-first' : '') + '">' +
          '<div class="batch-main"><strong>' + fmtQty(b.qty) + ' ' + esc(it.unit || '') + '</strong>' +
          (i === 0 && d.batches.length > 1 ? ' <span class="badge badge-info">Use first</span>' : '') +
          '<div class="muted small">' + (b.purchased ? 'Purchased ' + fmtDate(b.purchased) : 'No purchase date') +
          (b.expires ? ' · Best by ' + fmtDate(b.expires) : '') + placeLink + '</div></div>' +
          '<span class="badge ' + e.cls + '">' + esc(e.label) + '</span>' +
          '<button class="btn btn-small" data-edit-batch="' + esc(b.id) + '">Edit</button></li>';
      }).join('');
      return '<div class="page-head"><a href="#/items" class="back" aria-label="Back to items">‹ Items</a></div>' +
        (args.params.get('scanned') ? '<p class="notice">Scanned: ' + esc(it.name) + '. Add stock or use some below.</p>' : '') +
        '<article class="detail">' +
        '<div class="detail-head">' +
        (it.photoId || it.thumb ? '<img class="detail-photo" id="detail-photo" src="' + esc(it.thumb || '') + '" alt="Photo of ' + esc(it.name) + '">' : '') +
        '<div><h1 class="page-title">' + esc(it.name) + '</h1>' + (it.brand ? '<p class="muted">' + esc(it.brand) + '</p>' : '') +
        '<p class="big-qty' + (d.low ? ' text-warn' : '') + '">' + fmtQty(d.total) + ' <span>' + esc(it.unit || '') + '</span></p>' +
        (d.low ? '<p class="text-warn">Low stock</p>' : '') + '</div></div>' +
        '<div class="btn-row">' +
        '<button class="btn btn-primary" data-action="use1"' + (d.total > 0 ? '' : ' disabled') + '>Use 1</button>' +
        '<button class="btn" data-action="use"' + (d.total > 0 ? '' : ' disabled') + '>Use…</button>' +
        '<button class="btn" data-action="add-stock">Add stock</button>' +
        '<button class="btn" data-action="to-shopping">Add to shopping list</button>' +
        '</div>' +
        '<section class="card"><h2>Stock (oldest first)</h2>' +
        (batches ? '<ul class="batches">' + batches + '</ul>' : '<p class="muted">Out of stock.</p>') + '</section>' +
        (props.length ? '<section class="card"><dl class="props">' + props.map(function (p) { return '<dt>' + p[0] + '</dt><dd>' + esc(p[1]) + '</dd>'; }).join('') + '</dl></section>' : '') +
        (it.notes ? '<section class="card"><h2>Notes</h2><p class="notes">' + esc(it.notes) + '</p></section>' : '') +
        '<div class="btn-row"><a class="btn" href="#/edit/' + encodeURIComponent(it.id) + '">Edit item</a>' +
        '<button class="btn btn-danger" data-action="delete">Delete</button></div>' +
        '</article>';
    },
    bind: function (args) {
      var it = S.items.get(args.id);
      if (!it || it.deleted) return;
      if (it.photoId) {
        FSDB.get('photos', it.photoId).then(function (p) {
          var img = $('#detail-photo');
          if (p && !p.deleted && p.data && img) img.src = p.data;
        });
      }
      var view = $('#view');
      view.onclick = async function (e) {
        var cur = S.items.get(args.id);
        var btn = e.target.closest('[data-action],[data-edit-batch]');
        if (!btn || !cur) return;
        var action = btn.getAttribute('data-action');
        if (action === 'use1') return useQty(cur, 1);
        if (action === 'use') {
          var fd = await modal('Use ' + cur.name, field('Amount (' + esc(cur.unit || 'units') + ')',
            '<input name="qty" type="number" inputmode="decimal" step="any" min="0" value="1" required>',
            'Taken from the oldest stock first.'), 'Use');
          if (fd) await useQty(cur, num(fd.get('qty'), 0));
          return;
        }
        if (action === 'add-stock') {
          var f2 = await modal('Add stock: ' + cur.name, batchFields({ qty: 1, containerId: lastContainerId(cur) }, cur.unit, { parentId: cur.locationId }), 'Add');
          if (f2) { var b = readBatch(f2); if (b.qty > 0) { await addBatch(cur, b); toast('Added ' + fmtQty(b.qty) + ' ' + (cur.unit || '')); } }
          return;
        }
        if (action === 'to-shopping') {
          await saveRecord('shopping', { id: uid(), name: cur.name, qty: '', itemId: cur.id, done: false, updatedAt: Date.now() });
          toast('Added to shopping list');
          return;
        }
        if (action === 'delete') {
          if (!confirm('Delete "' + cur.name + '" and all its stock?')) return;
          await deleteItem(cur);
          location.hash = '#/items';
          toast('Deleted ' + cur.name);
          return;
        }
        var bid = btn.getAttribute('data-edit-batch');
        if (bid) {
          var batch = (cur.batches || []).find(function (x) { return x.id === bid; });
          if (!batch) return;
          var f3 = await modal('Edit stock', batchFields(batch, cur.unit, { parentId: cur.locationId }) +
            '<label class="check"><input type="checkbox" name="remove"> Remove this batch</label>', 'Save');
          if (!f3) return;
          var next = clone(cur);
          if (f3.get('remove')) next.batches = next.batches.filter(function (x) { return x.id !== bid; });
          else next.batches = next.batches.map(function (x) { return x.id === bid ? readBatch(f3, bid) : x; }).filter(function (x) { return x.qty > 0; });
          await saveItem(next, cur);
        }
      };
    }
  };

  // ----- Add / edit item -----
  views.edit = {
    title: 'Edit item',
    render: function (args) {
      var isNew = !args.id;
      var it = isNew ? { name: '', barcode: args.params.get('barcode') || '', unit: 'each' } : S.items.get(args.id);
      if (!it || it.deleted) return '<p>Item not found.</p>';
      var curLoc = it.locationId && S.locations.get(it.locationId);
      var locId = curLoc && !curLoc.deleted ? it.locationId : '';
      var startContainer = '';
      var prePlace = isNew && getPlace(args.params.get('place'));
      if (prePlace) {
        if (isContainer(prePlace)) { startContainer = prePlace.id; locId = getPlace(prePlace.parentId) ? prePlace.parentId : ''; }
        else locId = prePlace.id;
      }
      function optSel(list, name, current) {
        return '<select name="' + name + '" data-list="' + list + '">' + selectOptions(optionValues(list), current) +
          '<option value="__new">+ Add new…</option></select>';
      }
      return '<div class="page-head"><a href="' + (isNew ? '#/items' : '#/item/' + encodeURIComponent(it.id)) + '" class="back">‹ Cancel</a></div>' +
        '<h1 class="page-title">' + (isNew ? 'Add item' : 'Edit item') + '</h1>' +
        '<form id="item-form" class="item-form" autocomplete="off">' +
        field('Name *', '<input name="name" required value="' + esc(it.name) + '" placeholder="e.g. Long grain white rice">') +
        '<div class="grid2">' +
        field('Barcode', '<div class="input-group"><input name="barcode" inputmode="numeric" value="' + esc(it.barcode || '') + '">' +
          '<button type="button" class="btn icon-btn" data-action="scan-code" aria-label="Scan barcode" title="Scan barcode">' + ICON_SCAN + '</button>' +
          '<button type="button" class="btn" data-action="lookup" title="Look up product name online (Open Food Facts)">Look up</button></div>') +
        field('Brand', '<input name="brand" value="' + esc(it.brand || '') + '">') +
        '</div><div class="grid2">' +
        field('Location', '<select name="locationId">' + selectOptions(locationValues(), locId, '— None —') + '<option value="__new">+ Add new…</option></select>') +
        field('Shelf / spot', '<input name="shelf" value="' + esc(it.shelf || '') + '" placeholder="e.g. Shelf 2, left">') +
        field('Storage type', optSel('storageType', 'storageType', it.storageType || '')) +
        field('Preservation type', optSel('preservationType', 'preservationType', it.preservationType || '')) +
        field('Category', optSel('category', 'category', it.category || '')) +
        field('Unit', optSel('unit', 'unit', it.unit || '')) +
        field('Restock when at or below', '<input name="minQty" type="number" inputmode="decimal" step="any" min="0" value="' + esc(it.minQty || '') + '" placeholder="0 = no alert">') +
        field('Target stock', '<input name="targetQty" type="number" inputmode="decimal" step="any" min="0" value="' + esc(it.targetQty || '') + '" placeholder="Optional">', 'Used to suggest how much to buy.') +
        '</div>' +
        (isNew ? '<fieldset><legend>Initial stock</legend>' + batchFields({ qty: 1, containerId: startContainer }, '') + '</fieldset>' : '') +
        '<fieldset><legend>Photo</legend><div class="photo-edit">' +
        '<img id="photo-preview" class="detail-photo"' + (it.thumb ? ' src="' + esc(it.thumb) + '"' : ' hidden') + ' alt="">' +
        '<label class="btn">Take / choose photo<input type="file" name="photo" accept="image/*" hidden></label>' +
        '<button type="button" class="btn" data-action="remove-photo"' + (it.thumb ? '' : ' hidden') + '>Remove photo</button>' +
        '</div></fieldset>' +
        field('Notes', '<textarea name="notes" rows="3">' + esc(it.notes || '') + '</textarea>') +
        '<div class="form-actions sticky-actions"><a class="btn" href="' + (isNew ? '#/items' : '#/item/' + encodeURIComponent(it.id)) + '">Cancel</a>' +
        (isNew ? '<button type="submit" class="btn" name="again" value="1">Save &amp; add another</button>' : '') +
        '<button type="submit" class="btn btn-primary">Save</button></div>' +
        '</form>';
    },
    bind: function (args) {
      var isNew = !args.id;
      var form = $('#item-form');
      if (!form) return;
      var photo = { data: null, thumb: null, removed: false };
      bindDateHelpers(form);
      bindContainerSelects(form, function () { var v = form.elements.locationId.value; return v === '__new' ? '' : v; });
      if (isNew) setTimeout(function () { form.elements.name.focus(); }, 50);

      form.addEventListener('change', async function (e) {
        var el = e.target;
        if (el.tagName === 'SELECT' && el.value === '__new' && el.name !== 'containerId') {
          var isLoc = el.name === 'locationId';
          var v = prompt(isLoc ? 'New location name (e.g. Basement pantry):' : 'New ' + (LIST_LABELS[el.getAttribute('data-list')] || 'value').replace(/s$/, '').toLowerCase() + ':');
          v = (v || '').trim();
          if (!v) { el.value = ''; return; }
          var value = v;
          if (isLoc) {
            var existing = topLocations().find(function (l) { return l.name.toLowerCase() === v.toLowerCase(); });
            if (existing) value = existing.id;
            else { var loc = { id: uid(), name: v, updatedAt: Date.now() }; await saveRecord('locations', loc); value = loc.id; }
          } else {
            await addOption(el.getAttribute('data-list'), v);
          }
          var opt = document.createElement('option');
          opt.value = value; opt.textContent = v; opt.selected = true;
          el.insertBefore(opt, el.lastElementChild);
          el.value = value;
        }
        if (el.name === 'photo' && el.files && el.files[0]) {
          try {
            photo.data = await resizeImage(el.files[0], 800, 0.72);
            photo.thumb = await resizeImage(el.files[0], 160, 0.65);
            photo.removed = false;
            var prev = $('#photo-preview');
            prev.src = photo.thumb; prev.hidden = false;
            $('[data-action=remove-photo]', form).hidden = false;
          } catch (err) { toast(err.message, { error: true }); }
        }
      });

      form.addEventListener('click', async function (e) {
        var btn = e.target.closest('[data-action]');
        if (!btn) return;
        var a = btn.getAttribute('data-action');
        if (a === 'scan-code') {
          var code = await FSScanner.scan({ title: 'Scan barcode' });
          if (code) {
            form.elements.barcode.value = code;
            var dup = findByBarcode(code).filter(function (x) { return x.id !== args.id; });
            if (dup.length) toast('Note: "' + dup[0].name + '" already has this barcode');
          }
        } else if (a === 'lookup') {
          lookupInto(form, btn);
        } else if (a === 'remove-photo') {
          photo = { data: null, thumb: null, removed: true };
          $('#photo-preview').hidden = true;
          btn.hidden = true;
        }
      });

      if (isNew && form.elements.barcode.value && navigator.onLine) lookupInto(form, null, true);

      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        var again = e.submitter && e.submitter.name === 'again';
        var el = form.elements;
        var prev = isNew ? null : S.items.get(args.id);
        var it = prev ? clone(prev) : { id: uid(), batches: [], createdAt: Date.now() };
        it.name = el.name.value.trim();
        if (!it.name) { el.name.focus(); return; }
        it.barcode = normCode(el.barcode.value);
        it.brand = el.brand.value.trim();
        it.locationId = el.locationId.value === '__new' ? '' : el.locationId.value;
        it.shelf = el.shelf.value.trim();
        ['storageType', 'preservationType', 'category', 'unit'].forEach(function (k) { it[k] = el[k].value === '__new' ? '' : el[k].value; });
        it.minQty = el.minQty.value === '' ? 0 : Math.max(0, num(el.minQty.value));
        it.targetQty = el.targetQty.value === '' ? 0 : Math.max(0, num(el.targetQty.value));
        it.notes = el.notes.value.trim();
        if (isNew) {
          var b = readBatch(new FormData(form));
          if (b.qty > 0) it.batches.push(b);
        }
        var stamp = FSMerge.nextTimestamp(prev);
        if (photo.data) {
          it.photoId = it.photoId || uid();
          it.thumb = photo.thumb;
          await FSDB.put('photos', { id: it.photoId, itemId: it.id, data: photo.data, updatedAt: stamp });
        } else if (photo.removed && it.photoId) {
          await FSDB.put('photos', FSMerge.makeTombstone(it.photoId, stamp));
          it.photoId = '';
          it.thumb = '';
        }
        ui.currentView = null;
        await saveItem(it, prev);
        toast('Saved ' + it.name);
        if (again) {
          var nextHash = '#/new' + (args.params.get('place') ? '?place=' + encodeURIComponent(args.params.get('place')) : '');
          if (location.hash === nextHash) route();
          else location.hash = nextHash;
        } else {
          location.hash = '#/item/' + encodeURIComponent(it.id);
        }
      });
    }
  };

  async function lookupInto(form, btn, quiet) {
    var code = form.elements.barcode.value.trim();
    if (!code) { if (!quiet) toast('Enter or scan a barcode first'); return; }
    if (btn) { btn.disabled = true; btn.textContent = '…'; }
    try {
      var p = await lookupBarcode(code);
      var el = form.elements;
      if (p.product_name && !el.name.value.trim()) el.name.value = p.product_name + (p.quantity ? ' (' + p.quantity + ')' : '');
      if (p.brands && !el.brand.value.trim()) el.brand.value = p.brands.split(',')[0].trim();
      if (!quiet || p.product_name) toast(p.product_name ? 'Found: ' + p.product_name : 'Found, but no name listed');
    } catch (e) {
      if (!quiet) toast(navigator.onLine ? 'Product not found online. Enter the name manually.' : 'Offline: enter the name manually.');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Look up'; }
    }
  }

  // ----- Shopping list -----
  function suggestedBuy(it) {
    var d = derive(it);
    var target = num(it.targetQty) > 0 ? num(it.targetQty) : num(it.minQty) * 2;
    return Math.max(1, round(target - d.total));
  }

  views.shopping = {
    title: 'Shopping',
    render: function () {
      var low = live(S.items).filter(function (it) { return derive(it).low; }).sort(byName);
      var manual = live(S.shopping).sort(function (a, b) { return (a.done - b.done) || (a.updatedAt - b.updatedAt); });
      var autoHTML = low.map(function (it) {
        var d = derive(it);
        return '<li class="shop-row"><a href="#/item/' + encodeURIComponent(it.id) + '" class="shop-name">' + esc(it.name) +
          '<span class="muted small"> have ' + fmtQty(d.total) + ', restock at ' + fmtQty(num(it.minQty)) + '</span></a>' +
          '<span class="shop-qty">Buy ' + fmtQty(suggestedBuy(it)) + ' ' + esc(it.unit || '') + '</span>' +
          '<button class="btn btn-small" data-bought="' + esc(it.id) + '">Bought</button></li>';
      }).join('');
      var manualHTML = manual.map(function (s) {
        return '<li class="shop-row' + (s.done ? ' done' : '') + '"><label class="check shop-name"><input type="checkbox" data-toggle="' + esc(s.id) + '"' + (s.done ? ' checked' : '') + '> ' +
          esc(s.name) + (s.qty ? ' <span class="muted">(' + esc(s.qty) + ')</span>' : '') + '</label>' +
          (s.itemId && S.items.get(s.itemId) && !S.items.get(s.itemId).deleted ? '<button class="btn btn-small" data-bought="' + esc(s.itemId) + '" data-shop="' + esc(s.id) + '">Bought</button>' : '') +
          '<button class="btn btn-small icon-btn" data-remove="' + esc(s.id) + '" aria-label="Remove ' + esc(s.name) + '">✕</button></li>';
      }).join('');
      return '<div class="page-head"><h1 class="page-title">Shopping list</h1><button class="btn" data-action="share-list">Share</button></div>' +
        '<section class="card"><h2>Low stock (automatic)</h2>' +
        (autoHTML ? '<ul class="shop-list">' + autoHTML + '</ul>' : '<p class="muted">Nothing is below its restock level. Set "Restock when at or below" on items to use this.</p>') +
        '</section>' +
        '<section class="card"><h2>Other items</h2>' +
        '<form id="shop-form" class="input-group shop-add"><input name="name" placeholder="Add an item…" required aria-label="Item name">' +
        '<input name="qty" placeholder="Qty" class="qty-input" aria-label="Quantity"><button class="btn btn-primary">Add</button></form>' +
        (manualHTML ? '<ul class="shop-list">' + manualHTML + '</ul>' : '<p class="muted">No other items.</p>') +
        (manual.some(function (s) { return s.done; }) ? '<button class="btn" data-action="clear-done">Clear checked</button>' : '') +
        '</section>';
    },
    bind: function () {
      $('#shop-form').onsubmit = async function (e) {
        e.preventDefault();
        var name = this.elements.name.value.trim();
        if (!name) return;
        await saveRecord('shopping', { id: uid(), name: name, qty: this.elements.qty.value.trim(), done: false, updatedAt: Date.now() });
        setTimeout(function () { var f = $('#shop-form'); if (f) f.elements.name.focus(); }, 30);
      };
      $('#view').onclick = async function (e) {
        var t = e.target;
        var bought = t.closest('[data-bought]');
        if (bought) {
          var it = S.items.get(bought.getAttribute('data-bought'));
          if (!it) return;
          var fd = await modal('Bought: ' + it.name, batchFields({ qty: suggestedBuy(it), containerId: lastContainerId(it) }, it.unit, { parentId: it.locationId }), 'Add to stock');
          if (!fd) return;
          var b = readBatch(fd);
          if (b.qty > 0) await addBatch(it, b);
          var sid = bought.getAttribute('data-shop');
          if (sid) await saveRecord('shopping', FSMerge.makeTombstone(sid, FSMerge.nextTimestamp(S.shopping.get(sid))));
          toast('Added ' + fmtQty(b.qty) + ' ' + (it.unit || '') + ' of ' + it.name);
          return;
        }
        var rm = t.closest('[data-remove]');
        if (rm) {
          var id = rm.getAttribute('data-remove');
          await saveRecord('shopping', FSMerge.makeTombstone(id, FSMerge.nextTimestamp(S.shopping.get(id))));
          return;
        }
        var a = t.closest('[data-action]');
        if (a && a.getAttribute('data-action') === 'clear-done') {
          var done = live(S.shopping).filter(function (s) { return s.done; });
          for (var i = 0; i < done.length; i++) {
            var rec = FSMerge.makeTombstone(done[i].id, FSMerge.nextTimestamp(done[i]));
            await FSDB.put('shopping', rec);
            S.shopping.set(rec.id, rec);
          }
          dataChanged();
        } else if (a && a.getAttribute('data-action') === 'share-list') {
          shareShoppingList();
        }
      };
      $('#view').onchange = async function (e) {
        var id = e.target.getAttribute('data-toggle');
        if (!id) return;
        var s = clone(S.shopping.get(id));
        s.done = e.target.checked;
        s.updatedAt = FSMerge.nextTimestamp(S.shopping.get(id));
        await saveRecord('shopping', s);
      };
    }
  };

  async function shareShoppingList() {
    var lines = live(S.items).filter(function (it) { return derive(it).low; }).sort(byName)
      .map(function (it) { return '- ' + it.name + ' (' + fmtQty(suggestedBuy(it)) + ' ' + (it.unit || '') + ')'; });
    live(S.shopping).filter(function (s) { return !s.done; })
      .forEach(function (s) { lines.push('- ' + s.name + (s.qty ? ' (' + s.qty + ')' : '')); });
    var text = 'Shopping list\n' + (lines.join('\n') || '(empty)');
    if (navigator.share) {
      try { await navigator.share({ title: 'Shopping list', text: text }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); } catch (e) { prompt('Copy your list:', text); }
  }

  // ----- Settings -----
  // ---------- Locations, bins & buckets ----------
  var GROUPS = { category: 'Category', preservationType: 'Preservation type', storageType: 'Storage type' };

  /** Tally stock per place. Locations include the stock in their containers. Key '' = no location. */
  function placeIndex(groupKey) {
    var idx = new Map();
    function entry(id) {
      var e = idx.get(id);
      if (!e) { e = { units: {}, groups: new Map(), rows: new Map() }; idx.set(id, e); }
      return e;
    }
    function add(id, item, b) {
      var e = entry(id), unit = item.unit || 'units';
      e.units[unit] = round((e.units[unit] || 0) + b.qty);
      var g = item[groupKey] || '—';
      var gu = e.groups.get(g) || {};
      gu[unit] = round((gu[unit] || 0) + b.qty);
      e.groups.set(g, gu);
      var r = e.rows.get(item.id) || { item: item, qty: 0, exp: '', batchIds: new Set(), containers: new Set(), loose: false };
      r.qty = round(r.qty + b.qty);
      if (b.expires && (!r.exp || b.expires < r.exp)) r.exp = b.expires;
      r.batchIds.add(b.id);
      e.rows.set(item.id, r);
      return r;
    }
    live(S.items).forEach(function (it) {
      var batches = (it.batches || []).filter(function (b) { return b.qty > 0; });
      batches.forEach(function (b) {
        var bp = batchPlace(it, b);
        if (bp.container) add(bp.container.id, it, b);
        var r = add(bp.locId, it, b);
        if (bp.container) r.containers.add(bp.container.id); else r.loose = true;
      });
      if (!batches.length && getPlace(it.locationId) && !isContainer(getPlace(it.locationId))) {
        var e = entry(it.locationId);
        if (!e.rows.has(it.id)) e.rows.set(it.id, { item: it, qty: 0, exp: '', batchIds: new Set(), containers: new Set(), loose: true });
      }
    });
    return idx;
  }

  function fmtUnits(units) {
    var keys = Object.keys(units || {});
    if (!keys.length) return 'Empty';
    return keys.sort(function (a, b) { return units[b] - units[a]; }).map(function (u) { return fmtQty(units[u]) + ' ' + esc(u); }).join(' · ');
  }

  function stockedCount(e) {
    var n = 0;
    if (e) e.rows.forEach(function (r) { if (r.qty > 0) n++; });
    return n;
  }

  function breakdownHTML(e, groupKey) {
    if (!e || !e.groups.size) return '<p class="muted small">Nothing stored here yet.</p>';
    var rows = Array.from(e.groups.entries()).sort(function (a, b) {
      if (a[0] === '—') return 1; if (b[0] === '—') return -1;
      return a[0].localeCompare(b[0]);
    });
    return '<table class="breakdown"><thead><tr><th scope="col">' + esc(GROUPS[groupKey]) + '</th><th scope="col">Quantity</th></tr></thead><tbody>' +
      rows.map(function (r) { return '<tr><td>' + esc(r[0] === '—' ? 'Not set' : r[0]) + '</td><td>' + fmtUnits(r[1]) + '</td></tr>'; }).join('') +
      '</tbody></table>';
  }

  function groupInline(e) {
    if (!e || !e.groups.size) return '';
    return Array.from(e.groups.entries()).map(function (g) { return esc(g[0] === '—' ? 'Other' : g[0]) + ': ' + fmtUnits(g[1]); }).join(' · ');
  }

  function groupSelectHTML() {
    return '<label class="inline-field">Break down by <select id="place-group">' +
      Object.keys(GROUPS).map(function (k) { return '<option value="' + k + '"' + (ui.placeGroup === k ? ' selected' : '') + '>' + GROUPS[k] + '</option>'; }).join('') +
      '</select></label>';
  }

  function containerRowHTML(c, idx) {
    var e = idx.get(c.id);
    var n = stockedCount(e);
    return '<li class="place-row"><a class="place-link" href="#/place/' + encodeURIComponent(c.id) + '">' +
      '<span class="code-badge">' + esc(c.code || '—') + '</span>' +
      '<span class="place-main"><strong>' + esc(c.name) + '</strong>' + (c.kind ? ' <span class="muted small">' + esc(c.kind) + '</span>' : '') +
      '<span class="muted small place-sub">' + (n ? n + ' item' + (n === 1 ? '' : 's') + ' · ' + fmtUnits(e.units) : 'Empty') + '</span>' +
      (e && e.groups.size ? '<span class="small place-sub">' + groupInline(e) + '</span>' : '') +
      '</span></a></li>';
  }

  function placeFormFields(p, isCont) {
    p = p || {};
    var kinds = '<datalist id="kind-list">' + CONTAINER_KINDS.map(function (k) { return '<option value="' + k + '">'; }).join('') + '</datalist>';
    if (!isCont) {
      return field('Name', '<input name="name" required value="' + esc(p.name || '') + '" placeholder="e.g. Basement pantry, Garage">') +
        field('Notes', '<textarea name="notes" rows="2">' + esc(p.notes || '') + '</textarea>');
    }
    return field('Name', '<input name="name" required value="' + esc(p.name || '') + '" placeholder="e.g. Bucket 12, Blue bin">') +
      '<div class="grid2">' +
      field('Kind', '<input name="kind" list="kind-list" value="' + esc(p.kind || '') + '" placeholder="Bucket, Bin, Tote…">' + kinds) +
      field('Label code', '<input name="code" value="' + esc(p.code || '') + '" placeholder="Auto" autocapitalize="characters">', 'Short ID written on the bin.') +
      '</div>' +
      field('Sits in location', '<select name="parentId">' + selectOptions(locationValues(), p.parentId || '', '— No location —') + '</select>') +
      field('Notes', '<textarea name="notes" rows="2">' + esc(p.notes || '') + '</textarea>');
  }

  /** Create or edit a location/container via modal. Returns the saved record or null. */
  async function editPlace(p, isCont, defaults) {
    var fd = await modal(p ? 'Edit ' + (isCont ? 'container' : 'location') : (isCont ? 'New container' : 'New location'),
      placeFormFields(p || defaults, isCont), p ? 'Save' : 'Create');
    if (!fd) return null;
    var name = String(fd.get('name') || '').trim();
    if (!name) return null;
    var rec = p ? clone(p) : { id: uid(), name: name };
    rec.name = name;
    rec.notes = String(fd.get('notes') || '').trim();
    if (isCont) {
      rec.type = 'container';
      rec.kind = String(fd.get('kind') || '').trim();
      var code = String(fd.get('code') || '').trim().toUpperCase();
      if (!code) code = nextContainerCode(rec.kind || name);
      var dup = findPlaceByCode(code);
      if (dup && dup.id !== rec.id && !confirm('Code "' + code + '" is already used by ' + dup.name + '. Use it anyway?')) return null;
      rec.code = code;
      rec.parentId = fd.get('parentId') || '';
    }
    rec.updatedAt = p ? FSMerge.nextTimestamp(p) : Date.now();
    await saveRecord('locations', rec);
    return rec;
  }

  async function deletePlace(p) {
    var items = live(S.items);
    if (isContainer(p)) {
      var affected = items.filter(function (it) { return (it.batches || []).some(function (b) { return b.containerId === p.id; }); });
      if (!confirm('Delete ' + containerLabel(p) + '?' + (affected.length ? ' Stock of ' + affected.length + ' item(s) stays in the inventory, just not assigned to this container.' : ''))) return false;
      for (var i = 0; i < affected.length; i++) {
        var n = clone(affected[i]);
        n.batches.forEach(function (b) { if (b.containerId === p.id) delete b.containerId; });
        await saveItem(n, affected[i]);
      }
    } else {
      var used = items.filter(function (it) { return it.locationId === p.id; });
      var conts = containersIn(p.id);
      if (!confirm('Delete location "' + p.name + '"?' + (used.length ? ' ' + used.length + ' item(s) will have no location.' : '') +
        (conts.length ? ' ' + conts.length + ' container(s) will be kept without a location.' : ''))) return false;
      for (var j = 0; j < used.length; j++) {
        var m = clone(used[j]); m.locationId = '';
        await saveItem(m, used[j]);
      }
      for (var k = 0; k < conts.length; k++) {
        var c = clone(conts[k]); c.parentId = ''; c.updatedAt = FSMerge.nextTimestamp(conts[k]);
        await saveRecord('locations', c);
      }
    }
    await saveRecord('locations', FSMerge.makeTombstone(p.id, FSMerge.nextTimestamp(p)));
    return true;
  }

  function bindGroupSelect() {
    var sel = $('#place-group');
    if (sel) sel.onchange = function () { ui.placeGroup = sel.value; route(true); };
  }

  views.places = {
    title: 'Locations',
    render: function () {
      var idx = placeIndex(ui.placeGroup);
      var locs = topLocations();
      var loose = containersIn(null);
      var html = '<div class="page-head"><h1 class="page-title">Locations</h1><div class="btn-row">' +
        '<button class="btn" data-act="add-loc">Add location</button>' +
        '<button class="btn" data-act="add-cont">Add bin / bucket</button>' +
        '<a class="btn" href="#/labels/all">Print labels</a></div></div>' +
        '<p class="muted">Locations are rooms or areas. Bins, buckets and totes sit in a location and get a printable QR label; scan it to see what is inside.</p>' +
        '<div class="toolbar">' + groupSelectHTML() + '</div>';
      if (!locs.length && !loose.length) {
        html += '<section class="card"><p>No locations yet. Add one (e.g. "Basement pantry"), then add the bins and buckets stored there.</p></section>';
      }
      locs.forEach(function (l) {
        var e = idx.get(l.id), conts = containersIn(l.id), n = stockedCount(e);
        html += '<section class="card place-card"><div class="place-card-head"><h2><a href="#/place/' + encodeURIComponent(l.id) + '">' + esc(l.name) + '</a></h2>' +
          '<span class="muted small">' + n + ' item' + (n === 1 ? '' : 's') + ' · ' + fmtUnits(e && e.units) + (conts.length ? ' · ' + conts.length + ' container' + (conts.length === 1 ? '' : 's') : '') + '</span></div>' +
          (e && e.groups.size ? '<details><summary>By ' + esc(GROUPS[ui.placeGroup].toLowerCase()) + '</summary>' + breakdownHTML(e, ui.placeGroup) + '</details>' : '') +
          (conts.length ? '<ul class="place-list">' + conts.map(function (c) { return containerRowHTML(c, idx); }).join('') + '</ul>' : '') +
          '<div class="btn-row"><button class="btn btn-small" data-act="add-cont" data-parent="' + esc(l.id) + '">+ Bin / bucket here</button></div>' +
          '</section>';
      });
      if (loose.length) {
        html += '<section class="card place-card"><div class="place-card-head"><h2>Containers without a location</h2></div>' +
          '<ul class="place-list">' + loose.map(function (c) { return containerRowHTML(c, idx); }).join('') + '</ul></section>';
      }
      var none = idx.get('');
      if (none && stockedCount(none)) {
        html += '<section class="card place-card"><div class="place-card-head"><h2>No location set</h2>' +
          '<span class="muted small">' + stockedCount(none) + ' item' + (stockedCount(none) === 1 ? '' : 's') + ' · ' + fmtUnits(none.units) + '</span></div>' +
          '<details><summary>By ' + esc(GROUPS[ui.placeGroup].toLowerCase()) + '</summary>' + breakdownHTML(none, ui.placeGroup) + '</details>' +
          '<a href="#/items?location=__none">Show these items</a></section>';
      }
      return html;
    },
    bind: function () {
      bindGroupSelect();
      $('#view').onclick = async function (e) {
        var b = e.target.closest('[data-act]');
        if (!b) return;
        var a = b.getAttribute('data-act');
        try {
          if (a === 'add-loc') {
            var l = await editPlace(null, false);
            if (l) route(true);
          } else if (a === 'add-cont') {
            var c = await editPlace(null, true, { parentId: b.getAttribute('data-parent') || '' });
            if (c) location.hash = '#/place/' + encodeURIComponent(c.id);
          }
        } catch (err) { toast(err.message || String(err), { error: true }); }
      };
    }
  };

  views.place = {
    title: 'Location',
    render: function (args) {
      var p = getPlace(args.id);
      if (!p) {
        return '<section class="card"><h1>Location not found</h1><p>This bin or location was deleted, or it has not synced to this device yet. Try <button class="link" data-action="sync">Sync now</button>.</p>' +
          '<a class="btn" href="#/places">All locations</a></section>';
      }
      var cont = isContainer(p);
      var idx = placeIndex(ui.placeGroup);
      var e = idx.get(p.id);
      var rows = e ? Array.from(e.rows.values()).sort(function (a, b) { return byName(a.item, b.item); }) : [];
      var parent = cont && getPlace(p.parentId);
      var n = stockedCount(e);
      var html = '<p class="crumbs"><a href="#/places">Locations</a>' + (parent ? ' › <a href="#/place/' + encodeURIComponent(parent.id) + '">' + esc(parent.name) + '</a>' : '') + '</p>' +
        '<div class="page-head"><h1 class="page-title">' + (cont && p.code ? '<span class="code-badge code-badge-lg">' + esc(p.code) + '</span> ' : '') + esc(p.name) + '</h1></div>' +
        '<p class="muted">' + (cont ? esc(p.kind || 'Container') + (parent ? ' in ' + esc(parent.name) : ' · no location set') : 'Location') +
        (p.notes ? ' · ' + esc(p.notes) : '') + '</p>' +
        '<div class="btn-row no-print">' +
        '<a class="btn btn-primary" href="#/new?place=' + encodeURIComponent(p.id) + '">Add item here</a>' +
        (cont ? '' : '<button class="btn" data-act="add-cont">+ Bin / bucket here</button>') +
        '<a class="btn" href="#/labels/' + encodeURIComponent(p.id) + '">' + (cont ? 'Print label' : 'Print labels') + '</a>' +
        '<button class="btn" data-act="edit">Edit</button>' +
        '<button class="btn btn-danger" data-act="delete">Delete</button></div>' +
        '<section class="card"><div class="place-card-head"><h2>Summary</h2><span class="muted small">' + n + ' item' + (n === 1 ? '' : 's') + ' · ' + fmtUnits(e && e.units) + '</span></div>' +
        groupSelectHTML() + breakdownHTML(e, ui.placeGroup) + '</section>';
      if (!cont) {
        var conts = containersIn(p.id);
        if (conts.length) html += '<section class="card"><h2>Bins &amp; buckets here</h2><ul class="place-list">' + conts.map(function (c) { return containerRowHTML(c, idx); }).join('') + '</ul></section>';
      }
      html += '<section class="card"><h2>Contents</h2>' + (rows.length ? '<ul class="item-list place-contents">' + rows.map(function (r) {
        var it = r.item, ex = expiryInfo(r.exp);
        var where = '';
        if (!cont) {
          var parts = Array.from(r.containers).map(function (id) { var c = getPlace(id); return c ? esc(c.code || c.name) : ''; }).filter(Boolean);
          if (r.loose && r.qty > 0) parts.push('loose');
          where = parts.length ? ' · in ' + parts.join(', ') : '';
        }
        return '<li class="row' + (r.qty > 0 ? '' : ' row-out') + '"><a class="row-main" href="#/item/' + encodeURIComponent(it.id) + '">' + thumbHTML(it) +
          '<span class="row-text"><span class="row-name">' + esc(it.name) + '</span>' +
          '<span class="row-meta">' + (esc([it.category, it.preservationType, it.storageType].filter(Boolean).join(' · ')) + where || '&nbsp;') + '</span></span>' +
          '<span class="row-side"><span class="row-qty">' + fmtQty(r.qty) + ' ' + esc(it.unit || '') + '</span>' +
          (r.qty > 0 ? '<span class="badge ' + ex.cls + '">' + esc(ex.label) + '</span>' : '<span class="badge badge-muted">Out</span>') + '</span></a>' +
          '<button class="row-use" data-use-here="' + esc(it.id) + '" aria-label="Use one ' + esc(it.name) + ' from here" title="Use 1 from here (oldest first)"' + (r.qty > 0 ? '' : ' disabled') + '>−1</button>' +
          '</li>';
      }).join('') + '</ul>' : '<p class="muted">Empty. Use <strong>Add item here</strong>, or pick this ' + (cont ? 'container' : 'location') + ' when adding stock to an item.</p>') + '</section>';
      return html;
    },
    bind: function (args) {
      bindGroupSelect();
      $('#view').onclick = async function (e) {
        var u = e.target.closest('[data-use-here]');
        if (u) {
          e.preventDefault();
          var it = S.items.get(u.getAttribute('data-use-here'));
          var r = it && placeIndex(ui.placeGroup).get(args.id);
          var row = r && r.rows.get(it.id);
          if (row) await useQty(it, 1, row.batchIds);
          return;
        }
        var b = e.target.closest('[data-act]');
        if (!b) return;
        var p = getPlace(args.id);
        if (!p) return;
        var a = b.getAttribute('data-act');
        try {
          if (a === 'edit') {
            if (await editPlace(p, isContainer(p))) route(true);
          } else if (a === 'add-cont') {
            var c = await editPlace(null, true, { parentId: p.id });
            if (c) location.hash = '#/place/' + encodeURIComponent(c.id);
          } else if (a === 'delete') {
            var parentId = isContainer(p) && getPlace(p.parentId) ? p.parentId : '';
            if (await deletePlace(p)) { toast('Deleted ' + p.name); location.hash = parentId ? '#/place/' + encodeURIComponent(parentId) : '#/places'; }
          }
        } catch (err) { toast(err.message || String(err), { error: true }); }
      };
    }
  };

  function placeUrl(id) { return location.origin + location.pathname + '#/place/' + encodeURIComponent(id); }

  function qrSVG(Z, text) {
    var hints = new Map();
    hints.set(Z.EncodeHintType.MARGIN, 0);
    var m = Z.QRCodeEncoder.encode(text, Z.QRCodeDecoderErrorCorrectionLevel.M, hints).getMatrix();
    var w = m.getWidth(), h = m.getHeight(), q = 4, path = '';
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) if (m.get(x, y) === 1) path += 'M' + (x + q) + ' ' + (y + q) + 'h1v1h-1z';
    }
    return '<svg class="qr" viewBox="0 0 ' + (w + 2 * q) + ' ' + (h + 2 * q) + '" shape-rendering="crispEdges" role="img" aria-label="QR code">' +
      '<rect width="100%" height="100%" fill="#fff"/><path d="' + path + '" fill="#000"/></svg>';
  }

  views.labels = {
    title: 'Labels',
    render: async function (args) {
      var list;
      if (args.id === 'all') {
        list = live(S.locations).filter(isContainer);
        list.sort(function (a, b) { return (a.code || a.name).localeCompare(b.code || b.name, undefined, { numeric: true }); });
      } else {
        var p = getPlace(args.id);
        if (!p) return '<section class="card"><h1>Not found</h1><a href="#/places">Back to locations</a></section>';
        list = isContainer(p) ? [p] : [p].concat(containersIn(p.id));
      }
      var withContents = !!ui.labelContents;
      var host = location.hostname;
      var warn = location.protocol === 'file:' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
      var Z;
      try { Z = await FSScanner.loadZXing(); } catch (err) { return '<section class="card"><h1>Labels</h1><p class="text-danger">Could not load the QR code library.</p></section>'; }
      var idx = withContents ? placeIndex(ui.placeGroup) : null;
      return '<div class="no-print"><p class="crumbs"><a href="#/places">Locations</a></p>' +
        '<div class="page-head"><h1 class="page-title">Print labels</h1><div class="btn-row"><button class="btn btn-primary" data-act="print">Print</button></div></div>' +
        (warn ? '<p class="notice notice-warn">You are running the app from <strong>' + esc(location.origin) + '</strong>. QR codes printed now point to this address and will only work on this computer. Print labels from your published app address (e.g. GitHub Pages) instead.</p>' : '') +
        '<p class="muted">Scan a label with the in-app <strong>Scan</strong> button or your phone\'s camera to open that bin. The code also works if you type it into Scan → Enter manually. ' +
        'Tip: tape the label to the bin, or put it in a sheet protector, for long-term storage.</p>' +
        '<label class="check"><input type="checkbox" id="label-contents"' + (withContents ? ' checked' : '') + '> Include current contents (reprint when contents change)</label></div>' +
        (list.length ? '<div class="label-sheet">' + list.map(function (c) {
          var parent = isContainer(c) ? getPlace(c.parentId) : null;
          var contents = '';
          if (withContents) {
            var e = idx.get(c.id);
            contents = e && e.rows.size ? '<div class="label-contents">' + Array.from(e.rows.values()).filter(function (r) { return r.qty > 0; }).sort(function (a, b) { return byName(a.item, b.item); }).slice(0, 6).map(function (r) {
              return esc(r.item.name) + ' ' + fmtQty(r.qty) + (r.item.unit ? ' ' + esc(r.item.unit) : '') + (r.exp ? ' (' + fmtMonth(r.exp) + ')' : '');
            }).join('<br>') + (e.rows.size > 6 ? '<br>+' + (e.rows.size - 6) + ' more' : '') + '</div>' : '';
          }
          return '<div class="label">' + qrSVG(Z, placeUrl(c.id)) + '<div class="label-text">' +
            (c.code ? '<div class="label-code">' + esc(c.code) + '</div>' : '') +
            '<div class="label-name">' + esc(c.name) + '</div>' +
            '<div class="label-meta">' + esc([isContainer(c) ? c.kind : 'Location', parent && parent.name].filter(Boolean).join(' · ')) + '</div>' +
            contents + '</div></div>';
        }).join('') + '</div>' : '<p>No bins or buckets yet. <a href="#/places">Add some</a> first.</p>');
    },
    bind: function () {
      $('#view').onclick = function (e) {
        var b = e.target.closest('[data-act=print]');
        if (b) window.print();
      };
      var cb = $('#label-contents');
      if (cb) cb.onchange = function () { ui.labelContents = cb.checked; route(true); };
    }
  };

  views.settings = {
    title: 'Settings',
    render: async function () {
      var sync = await FSSync.status();
      var syncPhotos = await FSDB.getMeta('syncPhotos', true);
      var dropbox = await FSDB.getMeta('dropbox');
      var pendingDbx = await FSDB.getMeta('dropboxPending');
      var deviceName = await FSDB.getMeta('deviceName', '');
      var est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(function () { return null; }) : null;
      var persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted().catch(function () { return false; }) : false;
      var appKey = (dropbox && dropbox.appKey) || (pendingDbx && pendingDbx.appKey) || (self.FS_CONFIG && FS_CONFIG.dropboxAppKey) || '';

      var last = sync.last;
      var statusLine = !sync.method ? 'Not set up. Data is stored only on this device.'
        : (sync.method === 'file' ? 'Linked file: <strong>' + esc(sync.fileName || '?') + '</strong>' : 'Connected to Dropbox') +
          (last ? (last.ok ? ' · last synced ' + fmtAgo(last.at) : ' · <span class="text-danger">' + esc(last.error) + '</span>') : '');

      var fileSection = sync.fileSupported
        ? '<h3>Linked file (this computer)</h3>' +
          '<p class="muted small">Pick a file inside your OneDrive, Dropbox, iCloud Drive or Google Drive folder. The app reads and merges it on open, every minute, and after changes. Other computers link the same file.</p>' +
          '<div class="btn-row"><button class="btn" data-action="file-create">Create new sync file…</button>' +
          '<button class="btn" data-action="file-open">Link existing sync file…</button></div>'
        : '<p class="muted small">Linked-file sync needs Chrome or Edge on a computer. On this device use Dropbox or backup files below.</p>';

      var dropboxSection = '<h3>Dropbox (works on phones)</h3>' +
        (dropbox
          ? '<p>Connected. Data is kept in <code>Apps/&lt;your app&gt;' + esc((self.FS_CONFIG && FS_CONFIG.dropboxPath) || '/food-storage.json') + '</code>.</p>'
          : '<form id="dbx-start" class="stack">' +
            field('Dropbox app key', '<input name="appKey" value="' + esc(appKey) + '" placeholder="From dropbox.com/developers/apps" autocapitalize="off" spellcheck="false">', 'See the README for the 2-minute setup.') +
            '<button class="btn">' + (ui.dbxUrl ? 'Get a new link' : '1. Get Dropbox sign-in link') + '</button></form>' +
            (pendingDbx && ui.dbxUrl ? '<p><a class="btn btn-primary" href="' + esc(ui.dbxUrl) + '" target="_blank" rel="noopener">Open Dropbox and allow access ↗</a></p>' : '') +
            (pendingDbx ? '<form id="dbx-finish" class="stack">' +
              field('Access code from Dropbox', '<input name="code" required autocapitalize="off" spellcheck="false">') +
              '<button class="btn btn-primary">2. Connect</button></form>' : ''));

      return '<h1 class="page-title">Settings</h1>' +
        '<section class="card"><h2>Sync between devices</h2><p>' + statusLine + '</p>' +
        (sync.method ? '<div class="btn-row"><button class="btn btn-primary" data-action="sync">Sync now</button>' +
          '<button class="btn" data-action="unlink">' + (sync.method === 'file' ? 'Unlink file' : 'Disconnect Dropbox') + '</button></div>' : '') +
        (!sync.method || sync.method === 'file' ? fileSection : '') +
        (!sync.method || sync.method === 'dropbox' ? dropboxSection : '') +
        '<label class="check"><input type="checkbox" id="sync-photos"' + (syncPhotos ? ' checked' : '') + '> Sync full-size photos from this device (small thumbnails always sync)</label>' +
        '</section>' +

        '<section class="card"><h2>Backup &amp; transfer</h2>' +
        '<p class="muted small">A backup file contains everything. Importing <em>merges</em> by default: newer changes win and deletions are kept.</p>' +
        '<div class="btn-row"><button class="btn" data-action="export">Download backup</button>' +
        (FSSync.canShareFiles() ? '<button class="btn" data-action="share">Share backup…</button>' : '') +
        '<label class="btn">Import backup…<input type="file" id="import-file" accept="application/json,.json" hidden></label></div>' +
        '<label class="check"><input type="checkbox" id="import-replace"> Replace all data on import instead of merging</label>' +
        '</section>' +

        '<section class="card"><h2>Excel</h2>' +
        '<p class="muted small">Works with the <em>Food-Storage-Inventory.xlsx</em> workbook. Importing merges: matching items and containers are updated, new ones added, nothing is deleted.</p>' +
        '<div class="btn-row"><button class="btn" data-action="xlsx">Export to Excel</button>' +
        (FSSync.canShareFiles() ? '<button class="btn" data-action="xlsx-share">Share Excel file…</button>' : '') +
        '<label class="btn">Import from Excel…<input type="file" id="import-xlsx" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden></label></div>' +
        '</section>' +

        '<section class="card"><h2>Alerts</h2>' +
        field('"Expiring soon" means within (days)', '<input type="number" id="soon-days" min="1" max="3650" value="' + S.soonDays + '">') +
        '</section>' +

        '<section class="card"><h2>Locations, bins &amp; buckets</h2><p class="muted small">' + topLocations().length + ' location(s), ' +
        live(S.locations).filter(isContainer).length + ' container(s).</p><a class="btn" href="#/places">Manage locations &amp; labels</a></section>' +

        Object.keys(LIST_LABELS).map(function (list) {
          return '<section class="card"><h2>' + LIST_LABELS[list] + '</h2><ul class="chip-list">' +
            optionValues(list).map(function (v) {
              return '<li class="chip">' + esc(v) + ' <button class="chip-btn" data-del-opt="' + esc(list) + '" data-value="' + esc(v) + '" aria-label="Remove ' + esc(v) + '">✕</button></li>';
            }).join('') + '</ul>' +
            '<form class="input-group" data-add-opt="' + list + '"><input name="v" placeholder="Add…" required aria-label="Add to ' + LIST_LABELS[list] + '"><button class="btn">Add</button></form></section>';
        }).join('') +

        '<section class="card"><h2>This device</h2>' +
        field('Device name (shown in sync files)', '<input id="device-name" value="' + esc(deviceName) + '">') +
        '<p class="muted small">Storage used: ' + (est ? (est.usage / 1048576).toFixed(1) + ' MB' : 'unknown') +
        ' · ' + (persisted ? 'Protected from automatic cleanup' : 'Browser may clear data if space runs low. Install the app and keep backups.') + '</p>' +
        '<p class="muted small">Version ' + APP_VERSION + '</p>' +
        '<button class="btn btn-danger" data-action="erase">Erase all data on this device</button></section>';
    },
    bind: function () {
      var view = $('#view');
      view.onclick = async function (e) {
        var t = e.target.closest('button');
        if (!t) return;
        var a = t.getAttribute('data-action');
        try {
          if (a === 'file-create' || a === 'file-open') {
            var r = await FSSync.linkFile(a === 'file-create');
            toast(r && r.ok ? 'Sync file linked' : 'Linked');
            await reloadFromDb(); route(true);
          } else if (a === 'unlink') {
            if (!confirm('Stop syncing on this device? Your data stays here.')) return;
            await FSSync.unlink(); route(true);
          } else if (a === 'export') {
            await FSSync.exportDownload();
          } else if (a === 'share') {
            await FSSync.exportShare();
          } else if (a === 'xlsx' || a === 'xlsx-share') {
            await exportExcel(a === 'xlsx-share');
          } else if (a === 'erase') {
            if (!confirm('Erase ALL inventory data on this device? This cannot be undone. (Synced copies and backups are not affected, but syncing afterwards will NOT restore deleted-on-purpose items.)')) return;
            if (prompt('Type ERASE to confirm') !== 'ERASE') return;
            await FSSync.unlink();
            await FSDB.replaceAll(FSMerge.emptyData());
            await reloadFromDb(); location.hash = '#/';
          }
        } catch (err) {
          if (err.name !== 'AbortError') toast(err.message || String(err), { error: true });
        }
        var dop = t.getAttribute('data-del-opt');
        if (dop) await removeOption(dop, t.getAttribute('data-value'));
      };
      view.onsubmit = async function (e) {
        e.preventDefault();
        var f = e.target;
        try {
          if (f.id === 'dbx-start') {
            ui.dbxUrl = await FSSync.dropboxStartAuth(f.elements.appKey.value);
            route(true);
            toast('Open Dropbox, allow access, then paste the code here');
          } else if (f.id === 'dbx-finish') {
            await FSSync.dropboxFinishAuth(f.elements.code.value);
            await reloadFromDb();
            toast('Dropbox connected');
            route(true);
          } else if (f.hasAttribute('data-add-opt')) {
            await addOption(f.getAttribute('data-add-opt'), f.elements.v.value);
          }
        } catch (err) { toast(err.message || String(err), { error: true }); }
      };
      $('#sync-photos').onchange = function () { FSDB.setMeta('syncPhotos', this.checked); };
      $('#soon-days').onchange = async function () {
        var v = Math.max(1, Math.min(3650, parseInt(this.value, 10) || 90));
        S.soonDays = v;
        await FSDB.setMeta('soonDays', v);
        updateBadges();
      };
      $('#device-name').onchange = function () { FSDB.setMeta('deviceName', this.value.trim() || undefined); };
      $('#import-xlsx').onchange = async function () {
        var file = this.files && this.files[0];
        this.value = '';
        if (file) await importExcel(file);
      };
      $('#import-file').onchange = async function () {
        var file = this.files && this.files[0];
        this.value = '';
        if (file) await importFile(file, $('#import-replace').checked);
      };
    }
  };

  async function importFile(file, replace) {
    try {
      var text = await file.text();
      if (replace && !confirm('Replace ALL data on this device with "' + file.name + '"?')) return;
      var r = await FSSync.importText(text, replace ? 'replace' : 'merge');
      await reloadFromDb();
      toast(r.replaced ? 'Imported ' + r.count + ' items' : 'Merged backup: ' + r.applied + ' record(s) updated');
      FSSync.schedule(500);
      route(true);
    } catch (err) {
      toast('Import failed: ' + (err.message || err), { error: true });
    }
  }

  // ---------- Excel export / import ----------
  async function exportExcel(share) {
    var locName = function (id) { return placeName(id); };
    var items = live(S.items).sort(byName);
    var data = { items: [], stock: [], containers: [], locations: [] };
    items.forEach(function (it) {
      data.items.push({
        name: it.name, brand: it.brand, barcode: it.barcode, category: it.category,
        preservationType: it.preservationType, storageType: it.storageType, location: locName(it.locationId),
        shelf: it.shelf, unit: it.unit, minQty: it.minQty || '', targetQty: it.targetQty || '', notes: it.notes
      });
      fifo(it.batches).forEach(function (b) {
        var c = getPlace(b.containerId);
        data.stock.push({ item: it.name, qty: b.qty, purchased: b.purchased || '', expires: b.expires || '', container: c ? c.code : '' });
      });
    });
    live(S.locations).forEach(function (p) {
      if (isContainer(p)) data.containers.push({ code: p.code, name: p.name, kind: p.kind, location: locName(p.parentId), notes: p.notes });
      else data.locations.push({ name: p.name });
    });
    var buf = await FSExcel.build(data);
    var name = 'food-storage-' + today() + '.xlsx';
    var type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    var file = new File([buf], name, { type: type });
    if (share && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Food storage inventory' }); return; }
      catch (e) { if (e.name === 'AbortError') return; throw e; }
    }
    var a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  /** Merge-only import: updates matching items/containers, adds new ones, never deletes. */
  async function importExcel(file) {
    try {
      var d = await FSExcel.parse(await file.arrayBuffer());
      var counts = { items: 0, containers: 0, locations: 0 };
      var lc = function (s) { return String(s || '').trim().toLowerCase(); };

      var ensureLocation = async function (name) {
        name = String(name || '').trim();
        if (!name) return '';
        var hit = topLocations().find(function (p) { return lc(p.name) === lc(name); });
        if (hit) return hit.id;
        var rec = { id: uid(), name: name, updatedAt: Date.now() };
        await saveRecord('locations', rec);
        counts.locations++;
        return rec.id;
      };
      for (var i = 0; i < d.locations.length; i++) await ensureLocation(d.locations[i].name);

      for (i = 0; i < d.containers.length; i++) {
        var c = d.containers[i];
        var parentId = await ensureLocation(c.location);
        var existing = c.code ? findPlaceByCode(c.code) : null;
        if (existing && !isContainer(existing)) continue;
        var rec = existing ? Object.assign({}, existing) : { id: uid(), type: 'container', code: c.code || nextContainerCode(c.kind || c.name) };
        var next = { name: c.name || c.code, kind: c.kind, parentId: parentId, notes: c.notes };
        var changed = !existing || Object.keys(next).some(function (k) { return (rec[k] || '') !== (next[k] || ''); });
        if (!changed) continue;
        Object.assign(rec, next);
        rec.updatedAt = FSMerge.nextTimestamp(existing);
        await saveRecord('locations', rec);
        counts.containers++;
      }

      var stockBy = {};
      d.stock.forEach(function (s) { (stockBy[lc(s.item)] = stockBy[lc(s.item)] || []).push(s); });
      var listFor = { category: 'category', preservationType: 'preservationType', storageType: 'storageType', unit: 'unit' };
      var all = live(S.items);
      var seenKeys = {};

      for (i = 0; i < d.items.length; i++) {
        var r = d.items[i];
        var key = lc(r.name) + '|' + lc(r.brand);
        if (seenKeys[key]) continue;
        seenKeys[key] = 1;
        var cur = all.find(function (it) { return r.barcode && it.barcode === r.barcode; }) ||
          all.find(function (it) { return lc(it.name) === lc(r.name) && lc(it.brand) === lc(r.brand); });
        var item = cur ? JSON.parse(JSON.stringify(cur)) : { id: uid(), batches: [], photoId: '' };
        var before = JSON.stringify(cur ? { n: cur.name, b: cur.brand, c: cur.barcode, k: cur.category, p: cur.preservationType, s: cur.storageType, l: cur.locationId, h: cur.shelf, u: cur.unit, m: cur.minQty, t: cur.targetQty, o: cur.notes, ba: cur.batches } : 0);
        item.name = r.name; item.brand = r.brand; item.barcode = r.barcode; item.category = r.category;
        item.preservationType = r.preservationType; item.storageType = r.storageType;
        item.locationId = await ensureLocation(r.location);
        item.shelf = r.shelf; item.unit = r.unit || item.unit || 'each';
        item.minQty = r.minQty === '' ? 0 : r.minQty; item.targetQty = r.targetQty === '' ? 0 : r.targetQty;
        item.notes = r.notes;
        var rows = stockBy[lc(r.name)];
        if (rows) {
          var old = item.batches || [];
          item.batches = rows.filter(function (s) { return s.qty > 0; }).map(function (s) {
            var cont = s.container ? findPlaceByCode(s.container) : null;
            var cid = cont && isContainer(cont) ? cont.id : '';
            var prev = old.find(function (b) { return b.expires === s.expires && b.purchased === s.purchased && (b.containerId || '') === cid && b.qty === s.qty; });
            var batch = { id: prev ? prev.id : uid(), qty: s.qty, purchased: s.purchased, expires: s.expires };
            if (cid) batch.containerId = cid;
            return batch;
          });
        }
        var after = JSON.stringify({ n: item.name, b: item.brand, c: item.barcode, k: item.category, p: item.preservationType, s: item.storageType, l: item.locationId, h: item.shelf, u: item.unit, m: item.minQty, t: item.targetQty, o: item.notes, ba: item.batches });
        if (cur && before === after) continue;
        Object.keys(listFor).forEach(function (f) { if (item[f]) addOption(listFor[f], item[f]); });
        await saveItem(item, cur);
        counts.items++;
      }
      FSSync.schedule(500);
      toast('Excel import: ' + counts.items + ' item(s), ' + counts.containers + ' container(s), ' + counts.locations + ' location(s) added/updated');
      route(true);
    } catch (err) {
      toast('Excel import failed: ' + (err.message || err), { error: true });
    }
  }

  async function reloadFromDb() {
    await loadAll();
    updateBadges();
  }

  // ---------- Router ----------
  var ICON_SCAN = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M3 5a2 2 0 0 1 2-2h3v2H5v3H3V5zm13-2h3a2 2 0 0 1 2 2v3h-2V5h-3V3zM3 16h2v3h3v2H5a2 2 0 0 1-2-2v-3zm16 0h2v3a2 2 0 0 1-2 2h-3v-2h3v-3zM7 7h2v10H7V7zm3 0h1v10h-1V7zm2 0h2v10h-2V7zm3 0h1v10h-1V7zm2 0h1v10h-1V7z"/></svg>';

  function parseHash() {
    var h = location.hash.replace(/^#\/?/, '');
    var qi = h.indexOf('?');
    var path = qi === -1 ? h : h.slice(0, qi);
    var params = new URLSearchParams(qi === -1 ? '' : h.slice(qi + 1));
    var parts = path.split('/').map(decodeURIComponent);
    switch (parts[0]) {
      case '': return { view: 'dashboard', params: params };
      case 'items': return { view: 'items', params: params };
      case 'item': return { view: 'item', id: parts[1], params: params };
      case 'new': return { view: 'edit', params: params };
      case 'edit': return { view: 'edit', id: parts[1], params: params };
      case 'shopping': return { view: 'shopping', params: params };
      case 'settings': return { view: 'settings', params: params };
      case 'places': return { view: 'places', params: params };
      case 'place': return { view: 'place', id: parts[1], params: params };
      case 'labels': return { view: 'labels', id: parts[1] || 'all', params: params };
      default: return { view: 'dashboard', params: params };
    }
  }

  var routeToken = 0;
  var lastRouteKey = '';
  async function route(isRefresh) {
    var args = parseHash();
    var key = location.hash;
    var view = views[args.view];
    if (isRefresh && key === lastRouteKey && view.refresh) { view.refresh(args); return; }
    var token = ++routeToken;
    var scroll = isRefresh && key === lastRouteKey ? window.scrollY : 0;
    var html = await view.render(args);
    if (token !== routeToken) return;
    var main = $('#view');
    main.onclick = null; main.onchange = null; main.onsubmit = null;
    main.innerHTML = html;
    ui.currentView = args.view;
    lastRouteKey = key;
    if (view.bind) view.bind(args);
    document.title = (view.title ? view.title + ' · ' : '') + 'Food Storage';
    $$('.nav a').forEach(function (a) {
      var target = a.getAttribute('data-view');
      var on = target === args.view || (target === 'items' && ['item', 'edit', 'places', 'place', 'labels'].indexOf(args.view) !== -1);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    window.scrollTo(0, scroll);
    if (!isRefresh) { var h1 = $('h1', main); if (h1) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); } }
  }

  function updateBadges() {
    var st = stats();
    var alerts = st.expired.length + st.soon.length;
    var shop = st.low.length + st.shoppingOpen;
    $$('[data-badge=home]').forEach(function (b) { b.textContent = alerts || ''; b.hidden = !alerts; });
    $$('[data-badge=shopping]').forEach(function (b) { b.textContent = shop || ''; b.hidden = !shop; });
    if (navigator.setAppBadge) {
      (alerts ? navigator.setAppBadge(alerts) : navigator.clearAppBadge()).catch(function () {});
    }
  }

  // ---------- Global events ----------
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-action]');
    if (!t) return;
    var a = t.getAttribute('data-action');
    if (a === 'scan') { e.preventDefault(); scanFlow(); }
    else if (a === 'sync') {
      e.preventDefault();
      FSSync.sync({ interactive: true }).then(function (r) {
        if (r && r.ok) toast(r.applied ? 'Synced: ' + r.applied + ' change(s) received' : 'Synced');
        else if (!r) toast('Sync is not set up. See Settings.');
      }).catch(function (err) { toast(err.message || String(err), { error: true }); });
    } else if (a === 'scan-search') {
      FSScanner.scan({ title: 'Scan to search' }).then(function (code) {
        if (!code) return;
        ui.list.q = code;
        var s = $('#search'); if (s) s.value = code;
        renderResults();
      });
    } else if (a === 'clear-filters') {
      ui.list = { q: ui.list.q, location: '', category: '', storageType: '', preservationType: '', status: '', sort: 'name' };
      location.hash === '#/items' ? route() : (location.hash = '#/items');
    } else if (a === 'more') {
      renderResults(false);
    }
  });

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-use]');
    if (!b) return;
    e.preventDefault();
    var it = S.items.get(b.getAttribute('data-use'));
    if (it) useQty(it, 1);
  });

  window.addEventListener('hashchange', function () { route(); });
  window.addEventListener('beforeunload', function (e) {
    if (ui.currentView === 'edit' && document.querySelector('#item-form') && ui.formDirty) { e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('input', function (e) { if (e.target.closest && e.target.closest('#item-form')) ui.formDirty = true; });
  window.addEventListener('hashchange', function () { ui.formDirty = false; });

  FSSync.on(async function (evt) {
    var el = $('#sync-indicator');
    if (evt.type === 'syncing') { el.hidden = false; el.textContent = 'Syncing…'; el.className = 'sync-indicator'; }
    else if (evt.type === 'synced') {
      el.hidden = true;
      if (evt.info.applied) {
        await reloadFromDb();
        if (ui.currentView === 'edit') toast('Changes received from another device');
        else route(true);
      }
    } else if (evt.type === 'error') {
      el.hidden = false;
      el.textContent = evt.info.needsGesture ? 'Tap to sync' : 'Sync problem';
      el.className = 'sync-indicator sync-error';
      el.title = evt.info.error;
    } else if (evt.type === 'unlinked') { el.hidden = true; }
  });

  // ---------- Service worker ----------
  function registerSW() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      function prompt(worker) {
        toast('A new version is available', {
          action: 'Update', duration: 30000,
          onAction: function () { worker.postMessage('skipWaiting'); }
        });
      }
      if (reg.waiting && navigator.serviceWorker.controller) prompt(reg.waiting);
      reg.addEventListener('updatefound', function () {
        var w = reg.installing;
        w.addEventListener('statechange', function () {
          if (w.state === 'installed' && navigator.serviceWorker.controller) prompt(w);
        });
      });
    }).catch(function (e) { console.warn('SW registration failed', e); });
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading) return;
      reloading = true;
      location.reload();
    });
  }

  async function handleSharedFile() {
    var params = new URLSearchParams(location.search);
    if (!params.has('shared') || !self.caches) return;
    history.replaceState(null, '', location.pathname + location.hash);
    var cache = await caches.open('share-inbox');
    var res = await cache.match('shared-file');
    if (!res) return;
    await cache.delete('shared-file');
    var blob = await res.blob();
    var name = decodeURIComponent(res.headers.get('X-File-Name') || 'shared.json');
    if (confirm('Import "' + name + '" into your inventory? (Merges with existing data.)')) {
      await importFile(new File([blob], name), false);
    }
  }

  // ---------- Start ----------
  async function start() {
    $('#sync-indicator').onclick = function () {
      // A click is a user gesture, so the file-permission prompt is allowed here.
      FSSync.sync({ interactive: true }).then(function (r) {
        if (r && r.ok) toast('Synced');
        else if (!r) location.hash = '#/settings';
      }).catch(function (err) { toast(err.message || String(err), { error: true }); });
    };
    try {
      await FSDB.open();
      await Promise.all(FSDB.STORES.map(FSDB.purge));
      await loadAll();
    } catch (e) {
      $('#view').innerHTML = '<div class="card card-danger"><h1>Storage unavailable</h1><p>' + esc(e.message || e) +
        '</p><p>Private/incognito windows may block storage. Open the app in a normal window.</p></div>';
      return;
    }
    updateBadges();
    var scanShortcut = /^#\/scan/.test(location.hash);
    if (scanShortcut) history.replaceState(null, '', location.pathname + location.search + '#/');
    await route();
    if (scanShortcut) scanFlow();
    registerSW();
    handleSharedFile();
    FSSync.startAuto();
    setInterval(function () { if (derivedKey && derivedKey.split('|')[0] !== today()) { updateBadges(); route(true); } }, 60000);
  }

  // Exposed for debugging and the test page.
  self.FSApp = { state: S, derive: derive, fifo: fifo, filterItems: filterItems };
  start();
})();

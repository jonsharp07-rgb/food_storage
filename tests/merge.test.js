/* Merge logic tests. Run with `node tests/merge.test.js` or open tests/index.html. */
(function () {
  'use strict';
  var M = typeof module === 'object' && module.exports !== undefined && typeof require === 'function'
    ? require('../js/merge.js') : self.FSMerge;

  var results = [];
  function test(name, fn) {
    try { fn(); results.push({ name: name, ok: true }); }
    catch (e) { results.push({ name: name, ok: false, error: e && e.message || String(e) }); }
  }
  function eq(a, b, msg) {
    var sa = JSON.stringify(a), sb = JSON.stringify(b);
    if (sa !== sb) throw new Error((msg || 'not equal') + ': ' + sa + ' !== ' + sb);
  }
  function byId(arr) { var o = {}; arr.forEach(function (r) { o[r.id] = r; }); return o; }

  test('newer updatedAt wins in both directions', function () {
    var local = [{ id: 'a', name: 'Rice', qty: 5, updatedAt: 100 }, { id: 'b', name: 'Beans', updatedAt: 300 }];
    var remote = [{ id: 'a', name: 'Rice', qty: 3, updatedAt: 200 }, { id: 'b', name: 'Old beans', updatedAt: 250 }];
    var r = M.mergeCollection(local, remote);
    var m = byId(r.merged);
    eq(m.a.qty, 3, 'remote edit should win');
    eq(m.b.name, 'Beans', 'local edit should win');
    eq(r.toLocal.map(function (x) { return x.id; }), ['a']);
    eq(r.remoteChanged, true, 'remote has an older b');
  });

  test('records only on one side are kept', function () {
    var r = M.mergeCollection([{ id: 'l', updatedAt: 1 }], [{ id: 'r', updatedAt: 1 }]);
    eq(r.merged.map(function (x) { return x.id; }).sort(), ['l', 'r']);
    eq(r.toLocal.map(function (x) { return x.id; }), ['r']);
    eq(r.remoteChanged, true);
  });

  test('tombstone newer than edit deletes the record', function () {
    var local = [{ id: 'a', name: 'Rice', updatedAt: 100 }];
    var remote = [M.makeTombstone('a', 200)];
    var r = M.mergeCollection(local, remote);
    eq(r.merged[0].deleted, true);
    eq(r.toLocal.length, 1, 'tombstone must be applied locally');
  });

  test('edit newer than tombstone resurrects the record', function () {
    var local = [{ id: 'a', name: 'Rice', updatedAt: 300 }];
    var remote = [M.makeTombstone('a', 200)];
    var r = M.mergeCollection(local, remote);
    eq(r.merged[0].name, 'Rice');
    eq(r.remoteChanged, true);
    eq(r.toLocal.length, 0);
  });

  test('tombstone wins a timestamp tie', function () {
    var r = M.mergeCollection([{ id: 'a', name: 'x', updatedAt: 5 }], [M.makeTombstone('a', 5)]);
    eq(r.merged[0].deleted, true);
    var r2 = M.mergeCollection([M.makeTombstone('a', 5)], [{ id: 'a', name: 'x', updatedAt: 5 }]);
    eq(r2.merged[0].deleted, true);
  });

  test('tie with different content resolves identically on both devices', function () {
    var a = { id: 'x', name: 'A', updatedAt: 10 };
    var b = { id: 'x', name: 'B', updatedAt: 10 };
    var onDevice1 = M.mergeCollection([a], [b]).merged[0];
    var onDevice2 = M.mergeCollection([b], [a]).merged[0];
    eq(onDevice1, onDevice2);
  });

  test('identical data reports no changes', function () {
    var data = [{ id: 'a', qty: 1, updatedAt: 1 }];
    var r = M.mergeCollection(data, JSON.parse(JSON.stringify(data)));
    eq(r.toLocal.length, 0);
    eq(r.remoteChanged, false);
  });

  test('merge is commutative and idempotent across collections', function () {
    var d1 = { items: [{ id: 'a', updatedAt: 1 }, { id: 'b', updatedAt: 5 }], locations: [{ id: 'L1', name: 'Pantry', updatedAt: 2 }] };
    var d2 = { items: [{ id: 'a', updatedAt: 3, qty: 9 }, M.makeTombstone('b', 4)], shopping: [{ id: 's', updatedAt: 1 }] };
    var ab = M.mergeData(d1, d2).data, ba = M.mergeData(d2, d1).data;
    M.COLLECTIONS.forEach(function (c) {
      eq(byId(ab[c]), byId(ba[c]), c + ' differs');
    });
    var again = M.mergeData(ab, ab);
    eq(again.localChanges, 0);
    eq(again.remoteChanged, false);
  });

  test('skipped collections are passed through from remote untouched', function () {
    var local = { items: [], photos: [] };
    var remote = { items: [], photos: [{ id: 'p1', data: 'x', updatedAt: 1 }] };
    var r = M.mergeData(local, remote, { collections: ['items', 'locations', 'options', 'shopping'] });
    eq(r.data.photos.length, 1, 'remote photo must survive');
    eq(r.toLocal.photos.length, 0);
  });

  test('duplicate ids in one file collapse to the newest', function () {
    var r = M.mergeCollection([], [{ id: 'a', v: 1, updatedAt: 1 }, { id: 'a', v: 2, updatedAt: 2 }]);
    eq(r.merged.length, 1);
    eq(r.merged[0].v, 2);
    eq(r.remoteChanged, true, 'remote should be rewritten without duplicates');
  });

  test('ISO string timestamps are compared correctly', function () {
    var r = M.mergeCollection([{ id: 'a', v: 'old', updatedAt: '2024-01-01T00:00:00Z' }],
      [{ id: 'a', v: 'new', updatedAt: '2025-01-01T00:00:00Z' }]);
    eq(r.merged[0].v, 'new');
  });

  test('nextTimestamp is strictly increasing even with a skewed clock', function () {
    eq(M.nextTimestamp({ updatedAt: 1000 }, 500), 1001);
    eq(M.nextTimestamp({ updatedAt: 1000 }, 2000), 2000);
  });

  test('purgeTombstones drops only old tombstones', function () {
    var now = 10 * 365 * 24 * 3600 * 1000;
    var recs = [M.makeTombstone('old', 1), M.makeTombstone('new', now - 1000), { id: 'live', updatedAt: 1 }];
    eq(M.purgeTombstones(recs, now).map(function (r) { return r.id; }), ['new', 'live']);
  });

  test('serialize/parse round-trips and rejects foreign files', function () {
    var d = M.emptyData();
    d.items.push({ id: 'a', name: 'Oats', updatedAt: 1 });
    eq(M.parse(M.serialize(d)).items, d.items);
    eq(M.parse('').items, []);
    var threw = false;
    try { M.parse('{"hello":1}'); } catch (e) { threw = true; }
    eq(threw, true, 'foreign JSON must be rejected');
  });

  var failed = results.filter(function (r) { return !r.ok; });
  if (typeof document !== 'undefined') {
    var out = document.getElementById('results');
    out.innerHTML = results.map(function (r) {
      return '<li class="' + (r.ok ? 'ok' : 'fail') + '">' + (r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.ok ? '' : ' — ' + r.error) + '</li>';
    }).join('');
    document.getElementById('summary').textContent = (results.length - failed.length) + '/' + results.length + ' passed';
    document.title = failed.length ? 'FAIL' : 'PASS';
  } else {
    results.forEach(function (r) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.ok ? '' : ' — ' + r.error)); });
    console.log((results.length - failed.length) + '/' + results.length + ' passed');
    if (failed.length) process.exitCode = 1;
  }
})();

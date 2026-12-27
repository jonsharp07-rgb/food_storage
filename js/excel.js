/* Excel import/export for the inventory. Layout matches excel/Food-Storage-Inventory.xlsx:
 * sheets Items, Stock, Containers, Locations (calculated columns in the workbook are ignored on import).
 * Uses the vendored SheetJS (loaded on demand). Pure data in/out; app.js maps rows to records. */
(function (root) {
  'use strict';

  var ITEM_COLS = [
    ['name', 'Name'], ['brand', 'Brand'], ['barcode', 'Barcode'], ['category', 'Category'],
    ['preservationType', 'Preservation type'], ['storageType', 'Storage type'], ['location', 'Location'],
    ['shelf', 'Shelf / spot'], ['unit', 'Unit'], ['minQty', 'Restock at'], ['targetQty', 'Target stock'], ['notes', 'Notes']
  ];
  var STOCK_COLS = [['item', 'Item'], ['qty', 'Qty'], ['purchased', 'Purchased'], ['expires', 'Best by'], ['container', 'Container code']];
  var CONT_COLS = [['code', 'Code'], ['name', 'Name'], ['kind', 'Kind'], ['location', 'Location'], ['notes', 'Notes']];
  var LOC_COLS = [['name', 'Location']];
  var DATE_FIELDS = { purchased: 1, expires: 1 };
  var NUM_FIELDS = { qty: 1, minQty: 1, targetQty: 1 };

  var loading = null;
  function load() {
    if (root.XLSX) return Promise.resolve(root.XLSX);
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'vendor/xlsx.mini.min.js';
      s.onload = function () { root.XLSX ? resolve(root.XLSX) : reject(new Error('Excel library failed to load')); };
      s.onerror = function () { loading = null; reject(new Error('Could not load the Excel library. Check your connection and try again.')); };
      document.head.appendChild(s);
    });
    return loading;
  }

  function norm(h) { return String(h == null ? '' : h).toLowerCase().replace(/[^a-z0-9]/g, ''); }

  function serialFromISO(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return null;
    return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) + 25569;
  }

  function isoFromSerial(n) {
    return new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10);
  }

  /** Accepts Excel serials, yyyy-mm-dd, m/d/yyyy and Date objects; returns yyyy-mm-dd or ''. */
  function toISODate(v) {
    if (v == null || v === '') return '';
    if (v instanceof Date) return isNaN(v) ? '' : v.toISOString().slice(0, 10);
    if (typeof v === 'number') return v > 20000 && v < 80000 ? isoFromSerial(v) : '';
    var s = String(v).trim();
    var m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
    if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (m) return m[3] + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2);
    m = /^(\d{4})$/.exec(s);
    return m ? m[1] + '-12-31' : '';
  }

  function toNum(v) {
    if (typeof v === 'number') return v;
    var n = parseFloat(String(v == null ? '' : v).replace(',', '.'));
    return isFinite(n) ? n : 0;
  }

  function sheetFor(XLSX, cols, rows) {
    var aoa = [cols.map(function (c) { return c[1]; })];
    rows.forEach(function (r) {
      aoa.push(cols.map(function (c) {
        var v = r[c[0]];
        if (DATE_FIELDS[c[0]]) {
          var serial = serialFromISO(v);
          return serial == null ? null : { t: 'n', v: serial, z: 'yyyy-mm-dd' };
        }
        return v === '' || v == null ? null : v;
      }));
    });
    var ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = cols.map(function (c) { return { wch: Math.max(12, c[1].length + 4) }; });
    return ws;
  }

  /** data: {items, stock, containers, locations}: arrays of plain row objects. Returns an ArrayBuffer. */
  async function build(data) {
    var XLSX = await load();
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheetFor(XLSX, ITEM_COLS, data.items), 'Items');
    XLSX.utils.book_append_sheet(wb, sheetFor(XLSX, STOCK_COLS, data.stock), 'Stock');
    XLSX.utils.book_append_sheet(wb, sheetFor(XLSX, CONT_COLS, data.containers), 'Containers');
    XLSX.utils.book_append_sheet(wb, sheetFor(XLSX, LOC_COLS, data.locations), 'Locations');
    return XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  }

  function readRows(XLSX, wb, sheetName, cols) {
    var name = wb.SheetNames.find(function (n) { return norm(n) === norm(sheetName); });
    if (!name) return [];
    var grid = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' });
    if (!grid.length) return [];
    var idx = {};
    grid[0].forEach(function (h, i) { if (norm(h)) idx[norm(h)] = i; });
    var map = cols.map(function (c) {
      var i = idx[norm(c[1])];
      if (i === undefined) i = idx[norm(c[0])];
      return { key: c[0], i: i };
    });
    var out = [];
    for (var r = 1; r < grid.length; r++) {
      var row = {}, any = false;
      map.forEach(function (m) {
        var v = m.i === undefined ? '' : grid[r][m.i];
        if (DATE_FIELDS[m.key]) v = toISODate(v);
        else if (NUM_FIELDS[m.key]) v = v === '' ? '' : toNum(v);
        else v = String(v == null ? '' : v).trim();
        if (v !== '') any = true;
        row[m.key] = v;
      });
      if (any) out.push(row);
    }
    return out;
  }

  /** Returns {items, stock, containers, locations} from an .xlsx ArrayBuffer. */
  async function parse(buffer) {
    var XLSX = await load();
    var wb = XLSX.read(buffer, { type: 'array' });
    var res = {
      items: readRows(XLSX, wb, 'Items', ITEM_COLS).filter(function (r) { return r.name; }),
      stock: readRows(XLSX, wb, 'Stock', STOCK_COLS).filter(function (r) { return r.item; }),
      containers: readRows(XLSX, wb, 'Containers', CONT_COLS).filter(function (r) { return r.code || r.name; }),
      locations: readRows(XLSX, wb, 'Locations', LOC_COLS).filter(function (r) { return r.name; })
    };
    if (!res.items.length && !res.stock.length && !res.containers.length) {
      throw new Error('No Items, Stock or Containers sheets found. Use the Food Storage workbook or an export from this app.');
    }
    return res;
  }

  root.FSExcel = { build: build, parse: parse, toISODate: toISODate };
})(typeof self !== 'undefined' ? self : this);

/* Service worker: offline app shell + Android share-target import. */
'use strict';
var CACHE = 'food-storage-v3';
var ASSETS = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/config.js',
  'js/merge.js',
  'js/db.js',
  'js/scanner.js',
  'js/excel.js',
  'js/sync.js',
  'js/app.js',
  'vendor/zxing.min.js',
  'vendor/xlsx.mini.min.js',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(ASSETS.map(function (u) { return new Request(u, { cache: 'reload' }); }));
  }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE && k !== 'share-inbox'; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('message', function (event) {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Dropbox / Open Food Facts go straight to the network

  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith((async function () {
      var form = await req.formData();
      var file = form.get('file');
      if (file && file.size) {
        var cache = await caches.open('share-inbox');
        await cache.put('shared-file', new Response(file, {
          headers: { 'Content-Type': 'application/json', 'X-File-Name': encodeURIComponent(file.name || 'shared.json') }
        }));
      }
      return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }

  if (req.method !== 'GET') return;

  if (req.mode === 'navigate') {
    // Network first for the page so updates are noticed; cached shell when offline.
    event.respondWith(fetch(req).catch(function () {
      return caches.match('index.html', { ignoreSearch: true });
    }));
    return;
  }

  event.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
    return hit || fetch(req).then(function (res) {
      if (res.ok && res.type === 'basic') {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    });
  }));
});

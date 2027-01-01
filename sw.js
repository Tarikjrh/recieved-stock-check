// Keeps a copy of the app on the device so it opens without a connection.
// Change VERSION whenever a file changes, otherwise devices keep the old copy.
const VERSION = 'v7';
const FILES = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'js/app.js', 'js/model.js', 'js/store.js', 'js/sync.js', 'js/importer.js', 'js/parser.js', 'js/zip.js', 'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'icons/icon.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // GitHub calls go straight to the network
  e.respondWith(caches.match(e.request, { ignoreSearch: true, cacheName: VERSION }).then(r => r || fetch(e.request)));
});

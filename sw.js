// Service Worker: Mit Netz immer die neueste Version laden, ohne Netz (oder bei sehr
// langsamem Netz auf der Kegelbahn) die zuletzt gespeicherte nehmen.
// CACHE bei jeder Änderung zusammen mit APP_VERSION in app.js hochzählen.
const CACHE = 'kegelabend-v12';
const DATEIEN = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
];
const ZEITLIMIT_MS = 3000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(DATEIEN.map((d) => new Request(d, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((namen) => Promise.all(namen.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

function mitZeitlimit(versprechen, ms) {
  return new Promise((ok, fehler) => {
    const t = setTimeout(() => fehler(new Error('Zeitlimit')), ms);
    versprechen.then((w) => { clearTimeout(t); ok(w); }, (f) => { clearTimeout(t); fehler(f); });
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const netz = fetch(req, { cache: 'no-cache' }).then((antwort) => {
      if (antwort.ok) {
        const kopie = antwort.clone();
        caches.open(CACHE).then((c) => c.put(req, kopie));
      }
      return antwort;
    });
    netz.catch(() => {});
    try {
      return await mitZeitlimit(netz, ZEITLIMIT_MS);
    } catch (f) {
      const gespeichert = await caches.match(req, { ignoreSearch: true })
        || (req.mode === 'navigate' ? await caches.match('./index.html') : undefined);
      return gespeichert || netz;
    }
  })());
});

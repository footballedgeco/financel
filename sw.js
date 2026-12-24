// Garde l'app en cache pour qu'elle marche hors ligne.
// Ne touche jamais aux données (elles sont dans IndexedDB, pas dans ce cache).
// Quand cette version change, l'iPhone télécharge la nouvelle app ; à l'ouverture suivante,
// app.js fait une sauvegarde chiffrée des données AVANT de les adapter (voir loadAll).
const VERSION = 'financel-2.6.1';
const FILES = ['./', 'index.html', 'app.js', 'vault.js', 'model.js', 'content.js', 'parse.js', 'words.js', 'manifest.webmanifest',
  'guide.html', 'guide.js', 'markets.json', 'icons/rose-180.png', 'icons/rose-192.png', 'icons/rose-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    // seulement les anciens caches de cette même app (l'aperçu, à la même adresse de base, garde le sien)
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k.startsWith(VERSION.replace(/[\d.]+$/, ''))).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Réseau d'abord (pour recevoir les mises à jour), cache si hors ligne.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});

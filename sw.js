// Nejdřív síť, aby se nová verze ukázala hned. Bez internetu nebo při pomalém spojení se použije uložená kopie.
const CACHE = 'vydaje-5';
const FILES = ['./', 'app.js', 'styles.css', 'manifest.webmanifest', 'data/rates.json', 'icons/icon-180.png', 'icons/icon-192.png',
  'lib/table.js', 'lib/statement.js', 'lib/categories.js', 'lib/rates.js', 'lib/summary.js', 'lib/report.js', 'lib/store.js', 'lib/demo.js', 'lib/icons.js',
  'lib/config.js', 'lib/vault.js', 'lib/merge.js', 'lib/sync.js', 'lib/sync-ui.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('vydaje-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const stored = await cache.match(e.request, { ignoreSearch: true });
    const network = fetch(e.request.url, { cache: 'no-cache' }).then((r) => {
      if (r.ok) cache.put(e.request, r.clone());
      return r.ok || !stored ? r : stored;
    });
    if (!stored) return network;
    const slow = new Promise((ok) => setTimeout(() => ok(stored), 2500));
    return Promise.race([network.catch(() => stored), slow]);
  })());
});

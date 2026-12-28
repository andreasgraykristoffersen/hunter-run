// Keeps a copy of the app so it opens fast. The newest version is always tried first.
const CACHE = 'hunter-run-2';
const SHELL = [
  './', 'style.css', 'app.js', 'game.js', 'net.js', 'host.js', 'manifest.webmanifest', 'icon-192.png',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/mqtt.min.js',
  'vendor/barlow-500.woff2', 'vendor/barlow-700.woff2', 'vendor/barlow-condensed-800.woff2',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  // Other apps on the same github.io address have their own caches, so only touch ours.
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('hunter-run-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(url.pathname, copy)); }
      return res;
    }).catch(() => caches.match(url.pathname).then((hit) => hit || Response.error()))
  );
});

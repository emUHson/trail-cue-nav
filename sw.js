// Offline support: app shell + routes cached; map tiles cached as you view them.
const V = 'tcn-v1';
const SHELL = ['./', 'index.html', 'app.js', 'route.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'routes/index.json',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('tcn-') && k !== V && k !== 'tcn-tiles').map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (/tile\.openstreetmap\.org$/.test(u.hostname)) {
    // tiles: cache what you have looked at, so a route viewed at home works in the woods
    e.respondWith(caches.open('tcn-tiles').then(async c => { const hit = await c.match(e.request); if (hit) return hit;
      try { const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; } catch (err) { return new Response('', { status: 504 }); } }));
    return;
  }
  // everything else: network first (fresh routes/code), fall back to cache
  e.respondWith(fetch(e.request).then(r => { if (r.ok && (u.origin === location.origin || u.hostname.endsWith('cloudflare.com') || u.hostname.includes('fonts.'))) { const cl = r.clone(); caches.open(V).then(c => c.put(e.request, cl)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});

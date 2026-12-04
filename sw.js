const CACHE_NAME = 'macaneta-3d-v7';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './ficha_impressao.html',
  './lib/three.module.js',
  './lib/three.core.js',
  './lib/OrbitControls.js',
  './data/scene_meta.json',
  './data/scene_static.bin',
  './data/buildings.json',
  './data/buildings_mesh.bin',
  './data/routes.json',
  './data/landmarks.json',
  './data/wetlands.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // Cache-first para binários/libs pesados; network-first para HTML/CSS/JS
  const isHeavyAsset = url.pathname.includes('/data/') || url.pathname.includes('/lib/');
  if (isHeavyAsset) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});

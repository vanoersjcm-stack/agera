// Agera service worker: lets the installed app start without a connection.
// - The app shell (index.html and its hashed /assets files) is cached at install and refreshed on every online visit.
// - Page loads try the network first and fall back to the cached shell, which opens offline field mode.
// - API data is never cached here; the app keeps the field data it needs in IndexedDB, per user and organisation.
const SHELL = 'agera-shell-v2';
const OFFLINE_URL = '/offline.html';
const STATIC = ['/', OFFLINE_URL, '/manifest.webmanifest', '/icons/agera-192.png', '/icons/agera-512.png'];

async function cacheShell() {
  const cache = await caches.open(SHELL);
  await cache.addAll(STATIC.map((url) => new Request(url, { cache: 'reload' }))).catch(() => cache.addAll([OFFLINE_URL]));
  const index = await cache.match('/');
  if (!index) return;
  const assets = [...(await index.clone().text()).matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await cache.addAll(assets).catch(() => undefined);
}

self.addEventListener('install', (event) => {
  event.waitUntil(cacheShell());
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k)))));
  self.clients.claim();
});

const appPage = (url) => !/^\/(api|auth|browser|hosting|cool|loleaflet|lool)\b/.test(url.pathname);

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    if (!appPage(url)) {
      event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
      return;
    }
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && url.pathname === '/') {
            const copy = response.clone();
            void caches.open(SHELL).then((c) => c.put('/', copy));
          }
          return response;
        })
        .catch(async () => (await caches.match('/')) || caches.match(OFFLINE_URL)),
    );
    return;
  }

  // Hashed build files never change, so the cached copy is always right.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              void caches.open(SHELL).then((c) => c.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});

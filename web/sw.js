// Web version only (the Android app carries its own files): keeps a copy of
// everything that has been loaded, so the instrument also opens offline.
const CACHE = 'air-strings-1';
const SHELL = ['./', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'src/main.js', 'src/instrument.js', 'src/synth.js', 'src/render.js',
  'src/songs.js', 'src/tracker-worker.js', 'vendor/fraunces-latin-opsz-normal.woff2', 'vendor/fraunces-latin-opsz-italic.woff2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('air-strings-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const { request } = e;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const load = async () => {
      const response = await fetch(request);
      if (response.status === 200) e.waitUntil(cache.put(request, response.clone()).catch(() => {})); // no room: still works online
      return response;
    };
    // The big files never change under the same name; the app's own code may.
    if (request.url.includes('/vendor/')) return (await cache.match(request)) ?? load();
    try { return await load(); }
    catch (err) { const copy = await cache.match(request, { ignoreSearch: true }); if (copy) return copy; throw err; }
  })());
});

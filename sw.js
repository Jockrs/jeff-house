// Permite instalar o app e abrir sem internet (depois da primeira visita)
const CACHE = 'jeff-house-v1';
const EXTERNOS = ['cdn.tailwindcss.com', 'unpkg.com', 'www.gstatic.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const ARQUIVOS = ['./', 'index.html', 'sync.js', 'firebase-config.js', 'manifest.webmanifest', 'icon-192.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARQUIVOS)));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const local = url.origin === location.origin;
  if (e.request.method !== 'GET' || (!local && !EXTERNOS.includes(url.hostname))) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const guardado = await cache.match(e.request);
    const rede = fetch(e.request).then(r => {
      if (r.ok || r.type === 'opaque') cache.put(e.request, r.clone());
      return r;
    });
    // arquivos do app: internet primeiro (pega atualizações). Bibliotecas: cache primeiro.
    if (local) return rede.catch(() => guardado);
    if (guardado) { rede.catch(() => {}); return guardado; }
    return rede;
  })());
});

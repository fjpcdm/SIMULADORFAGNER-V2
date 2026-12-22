// Cache offline/economia do Simulador do Fagner.
// - Página: rede primeiro (versão nova aparece), cache só como reserva.
// - Arquivos do app e biblioteca do mapa: cache primeiro, pela URL com
//   versão (script.js?v=41 etc.), então atualização não fica presa.
// - Tiles do mapa: cache primeiro com teto de itens, reaproveitando o
//   mesmo tile entre mt0/mt1/mt2/mt3. Voltar por rua conhecida não
//   baixa de novo.
// - Consultas de rota/lugar (OSRM/Nominatim/Overpass): rede direto;
//   quem guarda essas respostas é o cache do próprio jogo.
const APP_CACHE = 'simulador-fagner-app-v41';
const TILE_CACHE = 'simulador-fagner-tiles-v1';
const MAX_TILE_ENTRIES = 600;
let tilePutsSincePrune = 0;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith('simulador-fagner-app-') && key !== APP_CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function pruneTileCache(cache) {
  const keys = await cache.keys();
  const excess = keys.length - MAX_TILE_ENTRIES;
  if (excess <= 0) return;
  await Promise.all(keys.slice(0, excess).map(key => cache.delete(key)));
}

async function cacheFirst(request, cacheName, cacheKey = request) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(cacheKey);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && (response.ok || response.type === 'opaque')) {
    await cache.put(cacheKey, response.clone());
    if (cacheName === TILE_CACHE && ++tilePutsSincePrune >= 50) {
      tilePutsSincePrune = 0;
      await pruneTileCache(cache);
    }
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Tiles de satélite: mesmo tile, um só lugar no cache.
  if (/^mt[0-3]\.google\.com$/.test(url.hostname) && url.pathname.startsWith('/vt')) {
    const normalized = new URL(request.url);
    normalized.hostname = 'mt0.google.com';
    event.respondWith(cacheFirst(new Request(normalized.toString(), request), TILE_CACHE, normalized.toString()));
    return;
  }

  // Biblioteca do mapa: versão fixa na URL, cache primeiro.
  if (url.hostname === 'unpkg.com' && url.pathname.includes('maplibre-gl@3.6.2')) {
    event.respondWith(cacheFirst(request, APP_CACHE));
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Página principal: rede primeiro para nunca prender versão antiga.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        const cache = await caches.open(APP_CACHE);
        await cache.put('./index.html', response.clone());
        return response;
      } catch (e) {
        const cache = await caches.open(APP_CACHE);
        return (await cache.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // Arquivos do app com versão na URL: cache primeiro.
  if (/\.(?:js|css|json|svg|png|jpg|jpeg|webp|mp3)$/.test(url.pathname)) {
    event.respondWith(cacheFirst(request, APP_CACHE));
  }
});

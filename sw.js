// Service Worker do Simulador de Ônibus
// - App (HTML/JS/JSON/ícone): rede primeiro, cache quando offline (sempre atualizado com internet)
// - Biblioteca do mapa (unpkg) e imagens do mapa (Google): cache primeiro, guarda ao usar
//   -> depois de abrir uma vez com internet, o app abre e roda offline;
//      o mapa aparece offline nas áreas que já foram carregadas.
const APP_CACHE = 'simulador-onibus-app-v7';
const TILE_CACHE = 'simulador-onibus-tiles-v1';
const MAX_TILES = 900;

const APP_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './script.js',
  './dados_rotas.js',
  'https://unpkg.com/maplibre-gl@3.6.2/dist/maplibre-gl.css',
  'https://unpkg.com/maplibre-gl@3.6.2/dist/maplibre-gl.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(APP_CACHE).then(cache =>
      Promise.all(APP_ASSETS.map(url => cache.add(url).catch(() => {})))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(key => key !== APP_CACHE && key !== TILE_CACHE)
          .map(key => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isTileRequest(url) {
  return /^mt[0-3]\.google\.com$/.test(url.hostname);
}

function isLibraryRequest(url) {
  return url.hostname === 'unpkg.com';
}

async function trimTileCache() {
  const cache = await caches.open(TILE_CACHE);
  const keys = await cache.keys();
  if (keys.length > MAX_TILES) {
    await Promise.all(keys.slice(0, keys.length - MAX_TILES).map(k => cache.delete(k)));
  }
}

let tilePutCount = 0;

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Imagens do mapa e biblioteca: cache primeiro (offline nas áreas já vistas)
  if (isTileRequest(url) || isLibraryRequest(url)) {
    event.respondWith(
      caches.match(event.request, { ignoreSearch: false }).then(cached => {
        if (cached) return cached;
        return fetch(event.request).then(response => {
          if (response && (response.ok || response.type === 'opaque')) {
            const clone = response.clone();
            caches.open(TILE_CACHE).then(cache => {
              cache.put(event.request, clone);
              tilePutCount += 1;
              if (tilePutCount % 60 === 0) trimTileCache();
            });
          }
          return response;
        });
      })
    );
    return;
  }

  // Arquivos do próprio app: rede primeiro, cache como reserva offline
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request)
        .then(response => {
          if (response && response.ok) {
            const clone = response.clone();
            caches.open(APP_CACHE).then(cache => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(event.request, { ignoreSearch: true });
          if (cached) return cached;
          if (event.request.mode === 'navigate') {
            const index = await caches.match('./index.html', { ignoreSearch: true });
            if (index) return index;
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        })
    );
    return;
  }

  // Demais pedidos (ex.: busca de endereço): só rede
});

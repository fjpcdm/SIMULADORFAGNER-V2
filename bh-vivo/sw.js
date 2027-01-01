// Fagner Bus offline: pagina e dados no aparelho; mapa ja baixado
// continua no Cache Storage do jogo. Area nova precisa de internet.
var CACHE='fagner-bus-v120';
var ARQUIVOS=['./','./index.html','./locais.json','./manifest.webmanifest'];
self.addEventListener('install',function(e){e.waitUntil(caches.open(CACHE).then(function(c){return c.addAll(ARQUIVOS)}).then(function(){return self.skipWaiting()}))});
self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(ks){return Promise.all(ks.filter(function(k){return k.indexOf('fagner-bus-')===0&&k!==CACHE&&k!=='fagner-bus-api'}).map(function(k){return caches.delete(k)}))}).then(function(){return self.clients.claim()}))});
self.addEventListener('fetch',function(e){
  var req=e.request; if(req.method!=='GET')return;
  var url=new URL(req.url);
  if(req.mode==='navigate'){
    e.respondWith(fetch(req).then(function(r){var copia=r.clone();caches.open(CACHE).then(function(c){c.put('./index.html',copia)});return r}).catch(function(){return caches.match('./index.html')}));
    return;
  }
  if(url.origin===self.location.origin){
    e.respondWith(caches.match(req,{ignoreSearch:true}).then(function(cache){var rede=fetch(req).then(function(r){var copia=r.clone();caches.open(CACHE).then(function(c){c.put(req,copia)});return r}).catch(function(){return cache});return cache||rede;}));
    return;
  }
  // APIs GET (busca, relevo, pegadas): rede primeiro, cache offline
  e.respondWith(fetch(req).then(function(r){if(r.ok){var copia=r.clone();caches.open('fagner-bus-api').then(function(c){c.put(req,copia)});}return r}).catch(function(){return caches.match(req)}));
});

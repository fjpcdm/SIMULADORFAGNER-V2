// Fagner Bus offline + super cache: pagina e dados no aparelho; mapa ja
// baixado (rua, cenario, pegada, relevo e bloco vetorial) volta do cache
// sem baixar de novo. Area nova precisa de internet na primeira vez.
var CACHE='fagner-bus-v142';
var ARQUIVOS=['./','./index.html','./locais.json','./dados_rotas.js','./linhas-barreiro.json','./manifest.webmanifest'];
self.addEventListener('install',function(e){e.waitUntil(caches.open(CACHE).then(function(c){return c.addAll(ARQUIVOS)}).then(function(){return self.skipWaiting()}))});
self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(ks){return Promise.all(ks.filter(function(k){return k.indexOf('fagner-bus-')===0&&k!==CACHE&&k!=='fagner-bus-api'&&k!=='fagner-bus-super'}).map(function(k){return caches.delete(k)}))}).then(function(){return self.clients.claim()}))});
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
  // super cache: bloco vetorial, relevo e pegadas sao dados estaveis do
  // mapa; cache primeiro, rede so na primeira vez (ou se faltar no cache)
  var estavel=/tiles\.openfreemap\.org|elevation-tiles-prod|overturemaps/.test(url.hostname+url.pathname);
  if(estavel){
    e.respondWith(caches.open('fagner-bus-super').then(function(c){
      return c.match(req).then(function(cache){
        if(cache)return cache;
        return fetch(req).then(function(r){
          if(r.ok||r.type==='opaque'){var copia=r.clone();c.put(req,copia);}
          return r;
        });
      });
    }).catch(function(){return fetch(req)}));
    return;
  }
  // APIs GET (busca, rota): rede primeiro, cache offline
  e.respondWith(fetch(req).then(function(r){if(r.ok){var copia=r.clone();caches.open('fagner-bus-api').then(function(c){c.put(req,copia)});}return r}).catch(function(){return caches.match(req)}));
});

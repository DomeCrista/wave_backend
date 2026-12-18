/* Service worker della webapp WAVE Next (ADR-0131). Servito da /next/app/sw.js, ambito "/next/app/".
   Cache con prefisso proprio (wave-next-*): non tocca né cancella quelle della webapp classica (wave-shell-*, wave-data-*).
   - Offline: l'app e i suoi file si aprono senza rete; le letture dati restano in cache e si vedono con l'avviso «sei offline».
   - Notifiche push (ADR-0146): mostra il messaggio arrivato dal backend e al tocco apre la pagina di Next che porta in `next`. */
'use strict';
const VERSION = '__VERSION__';
const SHELL = `wave-next-shell-${VERSION}`, DATA = 'wave-next-data-v1';
const SHELL_FILES = __SHELL_FILES__;
const PAGE = '/next/app/';
const DATA_PATHS = [/^\/api\/app\//, /^\/api\/costs\/(summary|forecast)$/, /^\/api\/notifications$/, /^\/api\/system\/status$/, /^\/api\/maintenance\/status$/, /^\/api\/achievements$/,
  /^\/api\/insights\/devices\/[^/]+(\/trips\/\d+\/ai)?$/, /^\/driving\/devices\/[^/]+\/trips\/\d+\/(overview|style)$/, /^\/health$/];

// Ogni file per conto suo: dietro Basic Auth un file può rispondere 401 prima del login e `addAll` farebbe fallire tutta l'installazione.
self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL).then(cache => Promise.allSettled(SHELL_FILES.map(file => cache.add(file)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('wave-next-shell-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const SLOW_MS = 6000;
// Dati: prima la rete; se risponde piano, dopo SLOW_MS si mostra l'ultima copia (segnalata) mentre la rete continua e aggiorna la cache.
async function networkFirst(event, cacheName, slowMs) {
  const request = event.request, cache = await caches.open(cacheName);
  const network = fetch(request).then(response => { if (response.ok) cache.put(request, response.clone()); return response; });
  const saved = async () => {
    const cached = await cache.match(request, {ignoreVary: true});
    if (!cached) return null;
    const headers = new Headers(cached.headers);
    headers.set('X-Wave-Offline', '1');
    return new Response(await cached.blob(), {status: cached.status, statusText: cached.statusText, headers});
  };
  const slow = new Promise(resolve => setTimeout(() => resolve(null), slowMs));
  try {
    const first = await Promise.race([network, slow]);
    if (first) return first;
  } catch (error) { const cached = await saved(); if (cached) return cached; throw error; }
  const cached = await saved();
  if (!cached) return network;
  event.waitUntil(network.catch(() => {}));
  return cached;
}
// La pagina si apre subito dalla copia salvata e si rinnova in background: con una connessione lenta non resta uno schermo vuoto.
// Accesso (WI-146): se il server risponde 401 la copia salvata si cancella; la pagina aperta se ne accorge (auth.check) e si ricarica sul 401.
async function appPage(event) {
  const cache = await caches.open(SHELL), cached = await cache.match(PAGE, {ignoreSearch: true});
  const update = fetch(event.request).then(async response => {
    if (response.ok) await cache.put(PAGE, response.clone());
    else if (response.status === 401) await cache.delete(PAGE, {ignoreSearch: true});
    return response;
  }).catch(() => null);
  if (cached) { event.waitUntil(update); return cached; }
  return (await update) || Response.error();
}
async function shellFile(request) {
  const cache = await caches.open(SHELL), cached = await cache.match(request, {ignoreSearch: true});
  const fresh = fetch(request).then(response => { if (response.ok) cache.put(request, response.clone()); return response; }).catch(() => null);
  return cached || (await fresh) || Response.error();
}
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.headers.get('accept')?.includes('text/event-stream')) return;
  if ((url.pathname === '/next/app' || url.pathname === PAGE) && request.mode === 'navigate') { event.respondWith(appPage(event)); return; }
  if (SHELL_FILES.includes(url.pathname)) { event.respondWith(shellFile(request)); return; }
  // Auto 3D e libreria delle mappe: grandi e immutabili tra una versione e l'altra, scaricati una volta.
  if (/^\/gui\/(vendor\/(three|leaflet)|models)\//.test(url.pathname)) { event.respondWith(shellFile(request)); return; }
  if (DATA_PATHS.some(re => re.test(url.pathname))) event.respondWith(networkFirst(event, DATA, SLOW_MS));
});
const ROUTE = /^[a-z]+(\/[a-z0-9]+)*$/;
const OPEN_PAGES = ['/next', '/next/', '/next/app', PAGE];
// Sul computer si apre il sito (/next), su telefono e tablet questa app.
const onDesktop = ua => /Windows|CrOS|X11/.test(ua) && !/Android/.test(ua);
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {body: event.data ? event.data.text() : ''}; }
  const route = ROUTE.test(data.next || '') ? data.next : 'notifications';
  event.waitUntil(self.registration.showNotification(data.title || 'WAVE', {body: data.body || '', icon: '/gui/app/icon-192.png', badge: '/gui/app/icon-192.png',
    tag: data.tag || undefined, renotify: !!data.tag, data: {route}, requireInteraction: data.severity === 'critical'}));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const route = event.notification.data?.route || 'notifications';
  const target = new URL(onDesktop(self.navigator.userAgent) ? `/next#/${route}` : `${PAGE}#${route}`, self.location.origin).href;
  event.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(async list => {
    const open = list.find(c => OPEN_PAGES.includes(new URL(c.url).pathname));
    if (!open) return self.clients.openWindow(target);
    // La pagina aperta va da sola alla schermata giusta; il focus può essere rifiutato, il messaggio no.
    open.postMessage({type: 'wave-open', route});
    try { await open.focus(); } catch { /* decide il sistema */ }
  }));
});
self.addEventListener('message', event => { if (event.data === 'skip-waiting') self.skipWaiting(); });

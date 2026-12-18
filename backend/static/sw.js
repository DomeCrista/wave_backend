/* Service worker della webapp WAVE (WI-145, ADR-0130). Servito da /sw.js con ambito "/".
   - Notifiche push: mostra il messaggio cifrato arrivato dal backend e al tocco apre l'app sulla schermata giusta.
   - Offline: l'app (/app) e i suoi file si aprono anche senza rete; i dati letti dall'app restano in cache e si vedono con
     l'avviso «sei offline». Tutto il resto del sito passa dalla rete come prima (il service worker non lo tocca). */
'use strict';
const VERSION = "ba97f7392aad";
const SHELL = `wave-shell-${VERSION}`, DATA = 'wave-data-v1';
const SHELL_FILES = ["/live-model.js","/app","/manifest.webmanifest","/gui/css/webapp.css","/gui/css/font-face.css","/gui/vendor/fontawesome-7.3.1/css/all.min.css","/gui/vendor/fontawesome-7.3.1/webfonts/fa-solid-900.woff2","/gui/js/theme.js","/gui/js/costs-model.js","/gui/js/pet.js","/gui/js/push-client.js","/gui/js/webapp-model.js","/gui/js/car208.js","/gui/js/webapp.js","/gui/app/icon-180.png","/gui/app/icon-192.png","/gui/fonts/poppins/poppins-v5-latin-regular.woff2","/gui/fonts/poppins/poppins-v5-latin-500.woff2","/gui/fonts/poppins/poppins-v5-latin-600.woff2","/gui/fonts/poppins/poppins-v5-latin-700.woff2","/gui/fonts/poppins/poppins-v5-latin-800.woff2"];
// Letture dell'app salvate per l'uso offline: rete prima, cache se la rete manca.
const DATA_PATHS = [/^\/api\/app\//, /^\/api\/costs\/(summary|forecast)$/, /^\/api\/notifications(\/(system|push))?$/, /^\/api\/system\/status$/,
  /^\/api\/maintenance\/status$/, /^\/api\/insights\/devices\/[^/]+(\/trips\/\d+\/ai)?$/, /^\/driving\/devices\/[^/]+\/trips\/\d+\/(overview|style)$/, /^\/health$/];

// Each file on its own: with the site behind Basic Auth a file can answer 401 before the user has logged in, and `addAll` would then
// fail the whole install, leaving the old version of the app in place forever. Missing files are fetched when first needed.
self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL).then(cache => Promise.allSettled(SHELL_FILES.map(file => cache.add(file)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('wave-shell-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const SLOW_MS = 6000;
// Data: the network first, but a slow answer does not hold the app: after SLOW_MS the last saved copy is shown (flagged) while the
// network keeps going and refreshes the cache for the next time.
async function networkFirst(event, cacheName, slowMs = 0) {
  const request = event.request, cache = await caches.open(cacheName);
  const network = fetch(request).then(response => { if (response.ok) cache.put(request, response.clone()); return response; });
  const saved = async () => {
    const cached = await cache.match(request, {ignoreVary: true});
    if (!cached) return null;
    const headers = new Headers(cached.headers);
    headers.set('X-Wave-Offline', '1');
    return new Response(await cached.blob(), {status: cached.status, statusText: cached.statusText, headers});
  };
  if (!slowMs) {
    try { return await network; } catch (error) { const cached = await saved(); if (cached) return cached; throw error; }
  }
  const slow = new Promise(resolve => setTimeout(() => resolve(null), slowMs));
  try {
    const first = await Promise.race([network, slow]);
    if (first) return first;
  } catch (error) { const cached = await saved(); if (cached) return cached; throw error; }
  const cached = await saved();
  if (!cached) return network;                         // nothing saved yet: keep waiting for the network
  event.waitUntil(network.catch(() => {}));            // let it finish and refresh the copy
  return cached;
}

// The app page opens at once from the saved copy and is renewed in the background: a slow or sleeping connection (mobile data
// reaching the home server) must not leave a blank screen. Without a saved copy (first visit) it waits for the network.
async function appPage(event) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match('/app', {ignoreSearch: true});
  // WI-146: a 401 (session over) drops the saved page, so the next opening shows the login instead of an app without data.
  const update = fetch(event.request).then(async response => {
    if (response.ok) await cache.put('/app', response.clone());
    else if (response.status === 401) await cache.delete('/app', {ignoreSearch: true});
    return response;
  }).catch(() => null);
  if (cached) { event.waitUntil(update); return cached; }
  return (await update) || Response.error();
}

async function shellFile(request) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(request, {ignoreSearch: true});
  const fresh = fetch(request).then(response => { if (response.ok) cache.put(request, response.clone()); return response; }).catch(() => null);
  return cached || (await fresh) || Response.error();
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.headers.get('accept')?.includes('text/event-stream')) return;
  if (url.pathname === '/app' && request.mode === 'navigate') { event.respondWith(appPage(event)); return; }
  if (SHELL_FILES.includes(url.pathname)) { event.respondWith(shellFile(request)); return; }
  // The 3D car (three.js and the model) and the map library: large and immutable between releases, downloaded once.
  if (/^\/gui\/(vendor\/(three|leaflet)|models)\//.test(url.pathname)) { event.respondWith(shellFile(request)); return; }
  if (DATA_PATHS.some(re => re.test(url.pathname))) event.respondWith(networkFirst(event, DATA, SLOW_MS));
});

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {body: event.data ? event.data.text() : ''}; }
  const title = data.title || 'WAVE';
  const options = {body: data.body || '', icon: '/gui/app/icon-192.png', badge: '/gui/app/icon-192.png',
    tag: data.tag || undefined, renotify: !!data.tag, data: {url: data.url || '/app'}, requireInteraction: data.severity === 'critical'};
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/app', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(async list => {
    const app = list.find(c => new URL(c.url).pathname === '/app');
    if (!app) return self.clients.openWindow(target);
    // The open app moves to the right screen by itself (it listens for this message); focus may be refused, the message is not.
    app.postMessage({type: 'wave-open', url: target});
    try { await app.focus(); } catch { /* the system decides */ }
  }));
});

self.addEventListener('message', event => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

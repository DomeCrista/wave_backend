# ADR-0130 — Webapp per il telefono e notifiche push

Data: 2026-11-14. Stato: accettato (richiesta dell'utente: «una webapp vera, non l'adattamento del desktop», iPhone 16 Pro). Estende le notifiche di [ADR-0106](0106-telegram-notifications.md) e il pet di WI-143.

## Contesto
Il sito è pensato per il desktop (sidebar, griglie di card). L'utente lo usa dal telefono e vuole un'app installabile, con notifiche sul telefono scelte evento per evento come oggi per Telegram.

## Decisione
- **Una pagina sola, `/app`** (`gui/wave/src/webapp.pug`, `webapp.js`, `webapp-model.js`, `webapp.scss`): cinque tab in basso (Auto, Live, Viaggi con dettaglio, Costi, Altro con Notifiche) e l'Assistente come pulsante fluttuante (1.4.0); Live con lo stesso stream SSE e `live-model.js` del sito, mappe Leaflet con le tile di `/map/tiles`, router sul `#hash`, pull-to-refresh, aree sicure dell'iPhone, tema chiaro/scuro di `theme.js`. Legge le **stesse API** del sito; in più solo `GET /api/app/car` (stato dell'auto in una chiamata). Palette, font Poppins e icone Font Awesome restano quelli di CoolAdmin; l'impaginazione è propria dell'app (deroga voluta al layout CoolAdmin, solo per `/app`).
- **Installabile (PWA)**: `manifest.webmanifest` (start `/app`, ambito `/`, standalone), icone generate in build (`app-icon.mjs`, nessun file binario a mano), `sw.js` con versione = hash dei file dell'app. Il service worker mette in cache l'app e il modello 3D, salva le letture dell'app (rete prima, cache se manca: avviso «sei offline») e non tocca il resto del sito né lo stream SSE.
- **Push Web standard** (RFC 8030/8291/8292) in `backend/web_push.py`: cifratura aes128gcm e firma VAPID ES256 con `cryptography` (già nell'immagine), invio con `urllib` in un thread (`push-sender`), coda in memoria con ritentativi (30 s, 2 min, 10 min); iscrizione rimossa se il servizio risponde 404/410 o dopo 10 errori. Solo indirizzi dei servizi push dei produttori (Apple, Google, Mozilla, Microsoft). Chiavi VAPID generate al primo uso e salvate nel database (`push_state`), oppure da `WAVECAR_VAPID_PRIVATE_KEY`; soggetto da `WAVECAR_VAPID_SUBJECT` o dall'origine https della pagina.
- **Scelta per evento**: colonna `push` in `notification_settings` (eventi di sistema, attiva per default: arriva solo a chi si è iscritto) e in `notification_rules` (regole personali, spenta per default). Interruttori nella pagina Notifiche e in Altro della webapp.
- **Ingresso**: dal telefono `/` porta a `/app` (`theme.js`, `max-width 820px` e puntatore touch); `?desktop=1` ricorda la scelta del sito completo, aprire `/app` la annulla.

## Alternative scartate
- **Adattare le pagine desktop** con media query: non dà un'app (navigazione, gesti, installazione, offline).
- **App nativa / Capacitor**: richiede account sviluppatore, build e store; la PWA su iOS 16.4+ ha già push e icona.
- **Libreria `pywebpush`**: tre dipendenze in più (http_ece, py-vapid, requests) per ~150 righe verificabili contro l'esempio dell'RFC 8291.
- **Telegram come unico canale sul telefono**: resta, ma non sostituisce le notifiche dell'app.

## Conseguenze
- Su iPhone le push arrivano **solo** alla webapp aggiunta alla schermata Home e dopo il permesso dato con un tocco (limite di iOS).
- Il sito pubblico è dietro **Basic Auth** (Caddy): l'app installata su iOS può chiedere di nuovo le credenziali all'apertura e il manifest va scaricato con le credenziali (`crossorigin="use-credentials"`). Da verificare sul telefono **[V]**; se dà fastidio, escludere dall'autenticazione solo `/manifest.webmanifest`, `/sw.js` e `/gui/app/*` (nessun dato) — vedi DEPLOYMENT §7.
- Le notifiche di sistema arrivano sul telefono per default una volta iscritti; chi non le vuole le spegne evento per evento.

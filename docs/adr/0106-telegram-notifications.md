# ADR-0106 — Notifiche esterne su Telegram

Data: 2026-11-11. Stato: accettato. Richiesta esplicita dell'utente (WI-131). Modifica la frase di ADR-0105 «il backend non chiama servizi
esterni»: da ora ne chiama uno, solo in uscita, solo se configurato.

## Contesto

Le notifiche di WI-128 (regole, cronologia, campanella) restano dentro la GUI: se la pagina è chiusa non arriva nulla. Servono avvisi sul
telefono, anche per eventi che non sono regole sui valori (viaggio partito, parcheggio, ESP offline, backend/MQTT in difficoltà, fine viaggio).

## Decisione

- **Canale: Telegram Bot API**, chat privata dell'utente. WhatsApp escluso (Cloud API: account Business, template, costi; librerie non
  ufficiali: rischio ban). Solo `urllib`, nessuna dipendenza nuova.
- **Il motore di WI-128 non cambia.** Una notifica già generata viene inoltrata se la regola ha il flag `telegram`; gli eventi di sistema
  (sotto) hanno impostazioni proprie. Tutto è configurabile dalla GUI (abilitato, Telegram sì/no, soglie).
- **Outbox**: tabella `notification_deliveries` + thread dedicato `telegram-sender`, con timeout, retry con backoff, coda bounded. Mai
  dentro `evaluate` (gira sotto il lock del DB e non deve poter rompere l'ingest). Se Telegram non risponde, la GUI funziona come prima.
- **Eventi di sistema** (tabella `notification_settings`, deduplicati in `notified_events`):
  `trip_started`, `parking_saved`, `trip_finished`, `esp_offline`, `esp_online`, `mqtt_down`, `backend_overloaded`.
  Un monitor legge i viaggi fisici e la salute senza modificare `driving_service.py`.
- **Watchdog**: `esp_offline` se l'ESP tace da ≥ 2 min **e l'ultimo viaggio fisico non è `COMPLETED`**; quadro spento regolare = nessun allarme.
- **Report di fine viaggio**: prima versione numerica (distanza, durata, velocità massima, punteggio, manovre) nello stesso messaggio del
  link. Quando ci sarà il commento Gemini (WI separato) il messaggio viene **modificato** (`editMessageText`), non duplicato.
- **Link**: testo (non bottoni), da variabili d'ambiente: pubblico (`WAVECAR_PUBLIC_URL`, usato da 4G) e, se impostato, LAN (`WAVECAR_LAN_URL`, accesso da casa rinviato dall'utente il 2026-11-11). Nessun URL nel repository.
- **Comandi al bot**: solo **long polling** (`getUpdates`), solo dal chat id configurato; niente webhook (il home server non è raggiungibile da
  Telegram). Comandi: `/stato`, `/ultimoviaggio`, `/aiuto`.
- **Segreti**: `WAVECAR_TELEGRAM_TOKEN`, `WAVECAR_TELEGRAM_CHAT_ID`, `WAVECAR_PUBLIC_URL`, `WAVECAR_LAN_URL`. Mai nel repo, mai nei log.
  Senza token il canale è spento e il resto funziona.
- **Nessun anti-spam globale**: bastano cooldown e personalizzazione per regola; restano un limite di coda e un intervallo minimo per
  messaggio verso Telegram (rispetto dei limiti dell'API).

## Conseguenze

- Prima chiamata HTTP in uscita del backend; il container deve raggiungere `api.telegram.org` (verificato dall'utente sul home server).
- I messaggi contengono coordinate del parcheggio (link a una mappa) verso Telegram: accettato dall'utente.
- Fuori ambito: Drive Score più realistico e assistente Gemini (WI separati; il report numerico è il punto di aggancio).

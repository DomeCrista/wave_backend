# Architecture — Backend & Frontend

> Legenda: **[C]** confermato dal codice · **[D]** dedotto · **[V]** da verificare.
> Firmware escluso. Per i contratti wire vedere `proto/*.proto` e `docs/contracts/`.

## 1. Vista d'insieme

Processo unico Python (`backend/main.py`) che ospita: server HTTP, client MQTT,
worker di ingest, worker di analytics e il database SQLite. Nessun container,
nessun servizio separato, nessuna coda esterna [C].

```mermaid
flowchart LR
  ESP[ESP32 firmware] -- "MQTT QoS0/1 Protobuf binario" --> BRK[(Broker MQTT)]
  BRK --> NET[mqtt-network thread<br/>paho loop_forever]
  NET -- "_on_message: enqueue non bloccante" --> Q[[queue.Queue 64]]
  Q --> W[mqtt-ingest thread<br/>MqttIngestionAdapter]
  HTTPIN[POST /ingest HEX<br/>POST /ingest/driving] --> SVC
  W --> SVC[IngestionService]
  SVC --> DEC[decoder.py<br/>validate v3/v4/v5]
  SVC --> DBC[DbcRawDecoder<br/>cantools]
  SVC --> RS[EventReassemblyService<br/>driving_storage.py]
  SVC --> ST[(TelemetryStorage<br/>SQLite unico, RLock)]
  RS --> ST
  SVC -- notify(device) --> AN[DrivingAnalyticsService<br/>thread driving-analytics]
  AN --> ST
  W --> LOGQ[[log queue 32]] --> LOG[mqtt-log thread]
  API[ThreadingHTTPServer<br/>api.py Handler] --> ST
  API --> DR[DrivingRoutes / TripRoutes]
  DR --> TH[TripHistoryService] --> ST
  DR --> TR[TripReplayService] --> ST
  BROWSER[Browser GUI] -- "fetch JSON + statici" --> API
```

### Thread [C]

| Thread | Origine | Ruolo |
|---|---|---|
| main / HTTP | `api.serve` → `ThreadingHTTPServer` (un thread per richiesta) | API REST + file statici |
| `mqtt-network` | `MqttSubscriber.run_forever` | rete paho, reconnect 1–120 s |
| `mqtt-ingest` | `MqttSubscriber._work` | dequeue → `adapter.on_message_details` |
| `mqtt-log` | `MqttSubscriber._log` | stampa riepilogo/full, isolata dalla persistenza |
| `driving-analytics` | `DrivingAnalyticsService._work` | job queue in SQLite, sessionizzazione, calcolo, cleanup |
| `metrics-http` | `metrics.serve_metrics` (solo con `--metrics-port`, WI-148) | `/metrics` Prometheus su porta separata; i collettori leggono in sola lettura con cache, i segnali live passano da `get_live_snapshot` (sotto lock) solo con ESP attivo negli ultimi 2 min |

Tutti condividono **una sola** `sqlite3.Connection` (`check_same_thread=False`)
protetta da `storage._lock` (`threading.RLock`) [C]. È il punto di
serializzazione di scritture e `/live`. Le letture storiche (replay, overview, notifiche)
usano `storage.reader()`: connessioni `query_only` in pool, fuori dal lock (ADR-0103); dal 2026-11-13 anche le letture pure di storage, analytics, manovre e digest (ADR-0118). Restano sul lock `/live` e le scritture [C].

## 2. Componenti backend e responsabilità

I moduli sono raggruppati in pacchetti per argomento (core, ingest, live, driving, trips, costs, notify, assistant, system, maps, web: ADR-0144, tabella in CODEBASE_MAP §2); qui sotto per nome del file.

| Modulo | Responsabilità | Dipende da |
|---|---|---|
| `main.py` | CLI (`--database --host --port --mqtt --mqtt-log`), wiring, avvio worker, shutdown ordinato | api, config, mqtt, mqtt_adapter, service, storage |
| `config.py` | `MAX_INGEST_HEX_BYTES=8192`, `HttpRequestLimits`, `MqttConfiguration.from_environment()` | env |
| `api.py` | Handler HTTP: routing manuale, lettura body bounded, statici da allowlist | service, driving_api |
| `service.py` | `IngestionService`: orchestration ingest telemetria/radio/driving, cache decodifica LRU 64, istanzia servizi driving/trip | decoder, dbc_decoder, storage, driving_*, trip_* |
| `decoder.py` | Parse protobuf per `schema_version`, validazione strict (campi sconosciuti rifiutati), limiti numerici | generated, mobile_network_contract, battery, can_v5 |
| `dbc_decoder.py` | Carica DBC (`TELEMETRY_DBC_PATH` o default), decodifica frame, qualità, mapping semantico | cantools, config/telemetry-signals.csv, vehicle_signal_extensions |
| `can_v5.py` | Validazione v5, riassemblaggio parti in SQLite, proiezione Live per tempo campione | — |
| `storage.py` | Schema + migrazioni (0→8) con backup, ingest atomico, query Live/legacy trip | current_trip, can_v5, driving_storage, driving_events_v2, trip_history, radio_storage |
| `current_trip.py` | Proiezione incrementale del trip legacy corrente (distanza CAN, baseline carburante, stima carburante Live) con cache LRU 32 | live_fuel |
| `live_fuel.py` | Integrazione incrementale modello carburante utente | trip_overview (fuel_rate, wheel_delta) |
| `mqtt.py` | `MqttSubscriber`: code bounded, supervisione, health | paho, mqtt_adapter, human_friendly |
| `mqtt_adapter.py` | Routing topic → stream (telemetry/radio/driving/maneuvers), limiti per stream, check topic↔device_id | service |
| `driving_v3_contract.py`, `driving_v3_storage.py` | `ManeuverService`: validazione, ingest, riassemblaggio traccia, query manovre (schema 9) | service, driving_api |
| `driving_contract.py` | Validazione `DrivingEventBatch` v1, metadati segnali/eventi/reason, `capabilities()` | generated |
| `driving_storage.py` | Tabelle driving (migrazione schema6), `EventReassemblyService` (pacchetti immutabili → proiezione evento) | driving_contract |
| `driving_events_v2.py` | Feed/changes incrementali con cursori, normalizzazione DTO evento, feature flag | driving_contract |
| `driving_service.py` | `DrivingAnalyticsService`: job, backfill osservazioni, sessionizzazione viaggi fisici, calcolo analytics/score, location evento | driving_analytics, driving_score_v2 |
| `driving_analytics.py` | Score v1 euristico, metriche, insights, similarità percorsi, `FuelEnergyService` | — |
| `driving_score_v2.py` | Episodi, score v2 (sempre unscorable), intervalli health | — |
| `trip_history.py` | `TripHistoryService`: lista/dettaglio viaggi fisici, clock UTC/monotonic, preview/apply/undo, audit | driving_events_v2, driving_score_v2 |
| `trip_replay.py` | `TripReplayService`: samples, eventi, diagnostica, evidenze, export (JSON/CSV/GeoJSON/SavvyCAN) | trip_history, can_v5 |
| `trip_overview.py` | Overview read-only di un viaggio: medie, carburante stimato, percorso | can_v5, decoder |
| `driving_api.py` / `trip_api.py` | Router REST `/driving/...` (delegano a TripRoutes per prime) | servizi sopra, device_visibility |
| `device_visibility.py` | Lista device nascosti dai selettori (`config/device-visibility.local.json`, gitignored) | — |
| `label_config.py` | Label editabili da `config/frontend-labels*.json`, ricarica a caldo, last-good | — |
| `human_friendly.py` | Catalogo DBC per `/dbc-catalog`, formatter log MQTT "full" | dbc_decoder, label_config |
| `mobile_network*.py`, `battery.py` | Validazione e proiezione API sezioni v4 | generated |
| `radio.py`, `radio_storage.py` | Stream legacy radio-v1 | generated |
| `csv_replay.py` | CLI import di cattura CSV come replay sintetico | service, storage |
| `generated/` | **Generato** (`tools/generate_proto_python.py`): non modificare a mano | — |

## 3. Pattern architetturali

- **Raw-first / event sourcing leggero** [C]: `messages.raw_payload` e
  `driving_packets.payload` sono immutabili; misure e proiezioni sono derivate e
  ricalcolabili. Le operazioni sui viaggi non toccano mai i dati acquisiti
  (`trip_history.py` docstring, `acquired_data_modified: False`).
- **Migrazioni versionate con backup** [C]: `PRAGMA user_version`; prima di
  migrare crea `telemetry.sqlite3.pre-wiNNN-*.sqlite3` via Backup API e verifica integrità.
- **Bounded everything** [C]: limiti espliciti su body HTTP, payload MQTT,
  code, paginazione, cache, numero job (128), punti traccia (10 000).
- **Proiezioni JSON in colonna** [C]: `driving_events.projection`,
  `driving_v2_runs.result`, `physical_trip_operations.*_json` interrogati con `json_extract`.
- **Concorrenza ottimistica + preview token** [C]: `expected_version` (etag) e
  fingerprint dei dati sorgente verificati a `apply` dentro `BEGIN IMMEDIATE`.
- **Cursori opachi con scope** [C]: base64(JSON `{scope, anchor, watermark}`),
  rifiutati se i filtri cambiano.
- **uint64 lossless** [C]: boot_id, `*_us` salvati come TEXT; confronto ordinato
  con `length(x), x`; frontend usa `BigInt` per età/durate.
- **Feature flag via env** [C]: `WAVECAR_DRIVING_EVENTS_V2`, `WAVECAR_DRIVE_SCORE_V2` (default `1`).
- **Generated code isolation** [C]: `backend/generated/`, `backend/static/live.html|trips.html|trip.html`, `backend/static/gui/**` sono output di generatori.
- **Layering non stretto** [C]: i router (`driving_api.py`, `trip_api.py`)
  eseguono SQL diretto su `storage.connection` acquisendo `storage._lock`.

## 4. Flussi reali ricostruiti dal codice

### 4.1 Ingest telemetria MQTT (v3/v4/v5)

```mermaid
sequenceDiagram
  participant P as paho (mqtt-network)
  participant S as MqttSubscriber
  participant A as MqttIngestionAdapter
  participant I as IngestionService
  participant DB as TelemetryStorage
  P->>S: _on_message(topic,payload)
  S->>S: stream? size<=limit? queue.put_nowait (pieno → dropped_full)
  S->>A: _work → on_message_details
  A->>A: binario → hex; decode_hex_envelope; device_id == topic[3]
  A->>I: ingest_hex_details(hex, received_at_ms)
  I->>I: decode (v5: decoder_frames) + DbcRawDecoder.decode (cache LRU 64)
  I->>DB: ingest(envelope, raw, semantic, dbc, sha)
  DB->>DB: v5 check_part · dedup (device,boot,seq,raw) · trip_number da boot · INSERT messages/measurements/dbc_measurements/devices · v5 save_part
  I-->>S: {status: accepted|duplicate, ...}
  I->>I: analytics.notify(device) se accepted
```

Punti chiave [C]:
- Topic default `wavecar/v1/devices/+/telemetry` (QoS0), radio
  `.../diagnostics/radio` (QoS1), driving `wavecar/v1/devices/+/driving/events` (QoS0).
- Payload binari limitati a `8192/2=4096` byte (telemetry), `512` (radio), `1100` (driving).
- Duplicato = stessa (device, boot, seq, raw). Un nuovo boot apre un nuovo
  `trip_number = next_trip_number`.
- Checksum/CRC/counter (`signal_policy.is_integrity_field`) non vengono persistiti come serie.

### 4.2 Ingest Driving Events

`ingest_driving_details` → `EventReassemblyService.ingest` [C]:
1. `driving_contract.validate` (schema 1, device, topic coerente, chunk, enum, metriche finite…). Se invalido, salva in `driving_diagnostics` e rilancia.
2. Identità pacchetto = `[device,boot,session,event_id,revision,chunk_index]` (o health per `event_id=0`).
3. Stessa identità/sequence con digest uguale → `duplicate`; diverso → `conflict` (diagnostica).
4. Nuovo → INSERT `driving_packets` + `driving_evidence`, aggiorna `driving_streams`/`driving_sequence_gaps`, poi `reassemble` → upsert `driving_events.projection` + `record_change` (feed).
5. `analytics.notify(device)`.

### 4.2b Ingest manovre Driving v3

`ingest_maneuver_details` → `ManeuverService.ingest` (`driving_v3_storage.py`) [C]:
1. `driving_v3_contract.validate` (schema 3, detector 3, topic `…/driving/maneuvers` coerente col `device_id`, enum, limiti 8 componenti / 16 chunk, flag, posizioni WGS84, lunghezze dei canali traccia). Se invalido: `maneuver_diagnostics` + `IngestionError`.
2. Identità = `[device,boot,kind,maneuver_id|packet_sequence,chunk_index]`; stessa identità o stessa `packet_sequence` con digest uguale → `duplicate`, diverso → `conflict` (il primo vince).
3. Nuovo → INSERT `maneuver_packets`, aggiorna `maneuver_streams`/`maneuver_sequence_gaps`; per manovra/chunk `reassemble` ricostruisce la proiezione `maneuvers` (solo se è arrivato il riepilogo: i chunk in anticipo restano ad attendere); per Health salva `maneuver_health` e la configurazione per `config_hash`.
4. Stato traccia: `complete` / `pending` (entro il timeout di riassemblaggio) / `incomplete` / `inconsistent` / `absent`; un chunk in ritardo ripara la proiezione. `cleanup` (stesso worker di `EventReassemblyService`, via `analytics.extra_cleanup`) promuove `pending` a `incomplete`.
5. `analytics.notify(device)`. Nessun punteggio: v3 conta soltanto (`for_trip`).

### 4.3 Analytics in background

`DrivingAnalyticsService` [C]:
- `notify` marca il device "dirty"; `_schedule_dirty` sottomette un job al massimo ogni **30 s** per device. Fa eccezione il campione che cambia lo stato di un viaggio (`observe`, ADR-0145): il job parte subito.
- Appena confini e stati sono aggiornati (`refresh`), `on_refresh` sveglia il thread `system-events`, che manda gli avvisi senza aspettare i suoi 5 s; durante un ricalcolo lungo l'aggiornamento urgente passa fra un viaggio e l'altro.
- `run_next`: `backfill` (crea `driving_trip_observations` da `messages`, 250 righe per batch) → `sessionize` (viaggi fisici) → `calculate` per ogni viaggio → salva in `driving_v2_runs` (flag v2 on) o `driving_analytics` (flag off).
- `reassembly.cleanup` ad ogni ciclo: riassembla pending scaduti, purga diagnostiche `duplicate` e job vecchi (30 giorni).

### 4.3b Home Live: vista automatica (WI-125)

`live-home.js` [C] (`window.WaveHome`, chiamato da `live.js` ogni 250 ms): con ESP
online (ultimo publish ≤ 2 s, **[D]** = «viaggio in corso») la pagina si apre su
**In diretta**; altrimenti su **Ultimo viaggio** (`GET /driving/trips?limit=10&order=recent`, primo con `state` COMPLETED/PARTIAL; mai il viaggio in corso, caricato una volta e riaggiornato in silenzio solo dopo la fine di un viaggio in diretta
+ `/overview`, percorso SVG locale senza tile). Se un viaggio nuovo inizia con la
pagina aperta in «Ultimo viaggio» (chiave `boot_id:trip_number` diversa) compare
una notifica con «Guarda in diretta». La card «Stato del sistema» (ESP, backend,
MQTT, GPS, rete mobile, qualità dati) usa barre `progress` e si sposta sotto il
riepilogo o sopra la diretta. Il percorso usa `WaveStaticRoute` (stessa mappa dello storico).
La barra «Dispositivo» (select, stato ESP, ultima ricezione, Riprova) sostituisce la vecchia card «Sessione in tempo reale»; lo stato backend sta nella card di stato. Le sezioni Live esistenti stanno in `#live-stream-view`, dentro la griglia `#live-layout` (`WaveLayoutGrid`, GUI-045, ADR-0098; catalogo `LIVE_LAYOUT` in `live.js`). «Stato del sistema» entra nella griglia in diretta e torna sotto il riepilogo in «Ultimo viaggio».

### 4.4 Live polling (frontend → backend)

`live.js` [C]: avvio con `GET /devices?limit=100`, `/dbc-catalog`, `/health`;
poi stream SSE `GET /devices/{id}/live/stream` (WI-124; un solo `EventSource` per browser e dispositivo, condiviso tra le schede con Web Locks e `BroadcastChannel`, vedi CHANGELOG 2026-11-06): `backend/live/live_stream.py`
(`LiveBus`) notifica dopo ogni `ingest_hex` accettato, lo stream invia `snapshot`
(coalescing 0,25 s, heartbeat 2 s) e `health` (10 s); max 8 stream, 503 oltre.
**Fallback** se `EventSource` manca o lo stream cade: `GET /devices/{id}/live`
ogni **500 ms** (timeout 5 s, abort su cambio device) + `/health` ogni 10 s, con
nuovo tentativo dello stream dopo 5 s. Refresh UI ogni 250 ms. `storage.get_live_snapshot`
prende l'ultimo trip legacy, l'ultimo publish, `current_trip` (proiezione
incrementale) e per v5 `live_projection`. `online = age_ms <= 2000`. **Next** (`next/store.js`, WI-178): un solo stream per pagina; se cade si legge `/live` ogni 1 s solo finché non torna (riapre il browser con `retry: 1000`, poi `store` a 2/4/8/16/30 s; stream muto oltre 6 s o pagina di nuovo visibile = riapertura). Strumenti della Live con scorrimento massimo di 300 ms (ADR-0139). Misure del ritardo: `wave_live_*` (API_REFERENCE §metriche).

### 4.4b Fine viaggio: panoramica e riassunto pronti (WI-175, ADR-0160)

`SystemEvents.poll_trips` → `_finish` invia il report numerico e lancia `_ai_later` in un thread daemon; dopo `ai_settle_s` (30 s: ultimi pacchetti di manovre) `_prepare_job` chiama `trip_overview.calculate_cached` (salva in `trip_overviews`) e `TripDigestService.digest` (salva il riassunto, riusa la panoramica), poi partono titolo, coppe e commento Gemini. Gli errori vanno nel log e la pagina ricalcola alla richiesta. Lettori della panoramica: `trip_api` (`overview`, dentro la `ResponseCache`), `HistorySource.overview`, `share.py`: tutti da `calculate_cached`. Per i viaggi vecchi il thread `overview-backfill` (`OverviewBackfill`, avviato in `main.py`, `WAVECAR_OVERVIEW_BACKFILL=0` lo spegne) prepara panoramica e riassunto uno alla volta dal più recente, con pausa e senza lavorare se la coda MQTT è satura o l'auto trasmette [C]. `replay` non usa lo store.

### 4.5 Storico viaggi: modifica con preview

```mermaid
sequenceDiagram
  participant UI as trips.js
  participant API as TripRoutes
  participant H as TripHistoryService
  UI->>API: POST /driving/devices/{d}/trip-operations/preview {operation, trip_id, expected_version,...}
  API->>H: preview → BEGIN IMMEDIATE, snapshot, valida, calcola impatto, fingerprint
  H-->>UI: {preview_token, impact, expires_in_seconds:600}
  UI->>API: POST .../trip-operations/apply {preview_token}
  API->>H: apply → ricalcola fingerprint; se diverso 409 trip_conflict
  H->>H: aggiorna physical_trips/segments/management/merges, accoda driving_jobs, audit in physical_trip_operations
  H-->>UI: {status: applied, operation_id, trip_ids, new_trip_ids}
```

## 5. Frontend

### 5.1 Pagine e routing (server-side, nessun router client) [C]

| URL | File servito | Generato? | Script principali |
|---|---|---|---|
| `/`, `/live` | `backend/static/live.html` | sì (`gui/wave/src/live.pug` + `live-content.html` + `driving-content.html`) | `gui/js/chart.js`(+dashboard), `/live-model.js`, `/live-map.js`, `/live.js`, `gui/js/driving.js` |
| `/trips` | `backend/static/trips.html` | sì (`trips-content.html`) | `gui/js/car208.js`, `gui/js/layout-grid.js`, `/live-model.js`, `/live-map.js`, `gui/js/trip-replay-model.js`, `gui/js/trips.js` |
| `/trip?device=&trip=` | `backend/static/trip.html` | sì (stesso contenuto, `pageKind='trip'`) | come `/trips` |
| `/debug` | `backend/static/index.html` | **no** (legacy) | `/app.js`, `/app.css` |
| push | `push-client.js` | — | da `/next…` si iscrive il service worker di Next (`/next/app/`), altrove `/sw.js`; ciascuno apre la propria interfaccia (ADR-0146) |
| `/app` | `backend/static/webapp.html` | sì (`webapp.pug`) | webapp per il telefono (WI-145, ADR-0130): `gui/js/webapp.js` + `webapp-model.js`, `/live-model.js` (scheda Live, stream SSE), `costs-model.js`, `pet.js`, `push-client.js`, `car208.js`, Leaflet caricato al bisogno (mappe con `/map/tiles`); router sul `#hash`, niente sidebar; `/sw.js` (service worker, ambito `/`) e `/manifest.webmanifest` |
| `/next` | `backend/static/next.html` | sì (`build.mjs`) | sito desktop Next (ADR-0131; stili commutabili `skins.scss`, ADR-0136; griglia dinamica `grid.js`, ADR-0137): `gui/js/next-{core,charts,store,views,desktop}.js`, `/gui/css/next-desktop.css`; stesse API e modelli di `/app`. Scheda Auto: `car208.js` + `car-atmos.js` (luci e meteo, ADR-0133; meteo da `/api/app/weather`, nuvole come strato HTML sotto la scritta) |
| `/next#/trips/ID/replay[/s]`, `/next/app/#trips/ID/replay[/s]` | (nelle pagine sopra e sotto) | sì | replay del viaggio (GUI-069, ADR-0138): sessione `next-replay.js` (dati e cursore) → schede della griglia `replay`; `next-replay-model.js` e `next-replay-lanes.js` puri; `next-replay-scene.js` aggiunge carreggiata, orizzonte, luce dell'ora, frecce e meteo alla scena di `car208.js` (GUI-082); riusa `trip-replay-model.js` (record dell'auto al cursore) e `drivepath.js` (percorso). Cockpit (GUI-076): `next-cluster.js` dispone strumenti, 3D, mappa e valori in una scheda per replay e Live; il 3D del replay è una seconda `replay-scene` guidata da `sceneDriver`, quello della Live (GUI-080) usa la stessa scena del replay (`replayScene`) con la strada di `next-live-road.js` (arco che curva come quella vera, linee del modello dalla telecamera, avanza con la velocità), telecamera viva e meteo di adesso; nel replay luce e meteo sono quelli dell'ora del viaggio (`/api/app/weather?trip=&at=`); fantasma sul percorso abituale (GUI-095, ADR-0157): `next-ghost.js` (parte pura + controllo per sessione, `S.ghost`) disegna sulle mappe del replay l'auto e la traccia del viaggio scelto (`/ghosts`, `/ghost-track`), il distacco «+0:42» e il confronto finale |
| (tutte le pagine Next) | `next-soft.js` | sì | valori che scorrono fra due dati (GUI-070, ADR-0139): un osservatore del DOM, niente da fare nelle schede; `W.soft.drive` per archi e posizioni; `charts.flow` per i grafici della Live |
| (coppe Next) | `next-trophies.js` | sì | sezione Traguardi e coppe del viaggio da `/api/achievements` (letto all'avvio con gli altri dati, `store.data.trophies`) (GUI-085) |
| (navigazione Next) | `next-sections.js`, `next-search.js` | sì | registro unico delle sezioni (barra laterale, tab bar, «Altro» a gruppi, rotte `#/sezione/scheda`) e ricerca globale su sito e telefono (GUI-072, ADR-0143) |
| `/next/app/` | `backend/static/next-app.html` | sì | webapp telefono Next: `next-mobile.js`, `next-mobile.css`, manifest e `sw.js` con ambito `/next/app/` e cache `wave-next-*` |
| `/next/login`, `/next/app/login` | `backend/static/next-login.html` | sì | accesso (WI-146): `next-core.js` + `next-login.js`, `next-login.css`; la stessa grafica fa la pagina 401 (`next-401.html`, servita da `api.py` al posto di `/next*` senza sessione). Profilo e sessione in `next-account.js` (`W.auth`, `W.pages.profile`) |
| `/s/<token>` | `backend/static/next-share.html` | no (token) | link condiviso (WI-149): `next-core.js` + `next-share.js`, nessun collegamento al sito, dati solo da `/s/<token>/…` |

Comuni a tutte le pagine generate: Bootstrap bundle, Chart.js, `gui/js/icons.js`,
`gui/js/shell.js` (sidebar), `gui/js/driving-tile.js`.

### 5.2 Moduli JS (globali `window.*`) [C]

| Global | File sorgente | Ruolo |
|---|---|---|
| `LiveModel` | `backend/static/live-model.js` | logica pura di presentazione (qualità, età, GPS, rete, batteria, trip corrente) — testabile in Node |
| `LiveDashboard` | `backend/static/live.js` | controller Live: polling, render widget/segnali/diagnostica |
| `LiveMap`, `LiveRoute` | `backend/static/live-map.js` | mappa MapLibre (lazy da unpkg), traccia `/track`, 2D/3D, follow |
| `WaveCharts` | `gui/wave/src/chart.js` | `LiveChart`, `Sparkline`, `series()` con gap e tratti ricostruiti |
| `WaveDashboard` | `gui/wave/src/dashboard.js` | preferenze widget/finestra in `localStorage` |
| `WaveDriving`, `WaveDrivingModel` | `gui/wave/src/driving.js` | sezione Driving Events nella Live (feed/changes ogni 5 s) |
| `WaveDrivingTiles` | `gui/wave/src/driving-tile.js` | tile evento condivise Live/Storico, gruppi visivi, mini-mappa raster statica |
| `WaveTripHistory` | `gui/wave/src/trips.js` | storico, dettaglio, operazioni, replay, export |
| `WaveTripReplayModel` | `gui/wave/src/trip-replay-model.js` | `Player`, `RouteViewport`, utilità replay |
| `WaveIcons` | generato da `docs/gui/live-icons.md` | mappa ruolo→classi Font Awesome (52 ruoli) |

Comunicazione tra moduli: evento DOM `wave:devicechange` emesso da `live.js`
e ascoltato da `driving.js` [C].

### 5.3 Stato client [C]

- Stato in memoria per modulo (oggetto `state` dentro IIFE), nessuno store globale.
- `localStorage`: `wave.dashboard.v1` (widget/finestra), `wave.trip-favorites.v1`
  (preferiti viaggi, non sincronizzati), `wave.driving-view.v1`, `wave.trip-view.v1` (griglia/lista).
- Generazioni (`state.generation`) e `AbortController` invalidano risposte tardive.

### 5.4 Design system

CoolAdmin (layout Dashboard 1, sidebar, card, skeleton, spinner, toast,
modal Bootstrap) + `gui/wave/src/wave.scss`. Icone **solo** dal template
(Font Awesome incluso) mappate per ruolo in `docs/gui/live-icons.md`
(ADR-0049/0051). Rispetto di `prefers-reduced-motion` [C].

## 6. Dipendenze esterne a runtime

| Dipendenza | Dove | Note |
|---|---|---|
| Broker MQTT | `TELEMETRY_MQTT_HOST` (default `broker.hivemq.com:1883` pubblico) | solo laboratorio |
| unpkg MapLibre GL 5.6.0 | `live-map.js` `loadLibrary` | serve Internet; esiste fallback senza mappa [D] |
| Tile OSM `tile.openstreetmap.org` | tile statiche eventi, viewport replay | |
| OpenFreeMap Liberty (stile vettoriale, edifici 3D) tramite `/map/ofm` con cache del backend (ADR-0122) | `live-map.js`, `vector_map_proxy.py` | stile non caricabile → schema GPS 2D; edifici assenti → 2D (ADR-0057, ADR-0094) |

## 7. Sicurezza e autorizzazione

Sessione con utente e password per **tutto il sito** (WI-146, ADR-0132: `backend/web/auth.py`, `api.py` `gate`, cookie `wave_session` HttpOnly/SameSite=Lax, 401 visuale per le pagine); liberi solo ingest del firmware, `/health`, login e file delle app. Login dall'interfaccia Next; nessuna Basic Auth nel proxy. Nessun CORS esplicito; bind
`127.0.0.1` di default [C]. TLS MQTT e credenziali solo via env o profilo
locale gitignored (`config/mqtt.local.json`, `tools/start_backend.py`) [C].

# Codebase Map — dove cercare (Backend & Frontend)

> Legenda: **[C]** confermato · **[D]** dedotto · **[GEN]** file generato: non modificare a mano.
> Firmware/embedded: spostato in `deprecated/firmware/` (vedi `deprecated/README.md`), **fuori ambito e da non analizzare**.

## 1. Root

| Percorso | Ruolo |
|---|---|
| `AGENTS.md` | regole operative storiche per agenti (vincolanti) |
| `README.md`, `ROADMAP.md`, `PROJECT_DOCUMENTATION.md` | docs storiche (`AI_CONTEXT.md` e `README_NANOPB.md` sono in `deprecated/firmware/`) |
| `requirements-dev.txt` | dipendenze Python dev (platformio, cantools, nanopb, grpcio-tools, paho, protobuf) |
| `telemetry.sqlite3*` | DB locale reale + backup migrazione `*.pre-wi*` (gitignored, ~1.2 GB) — **non toccare** |
| `.github/workflows/ci.yml` | CI: job `frontend` (Node 24) e `test` (Python 3.10 + firmware) |
| `deploy/monitoring/` | config Prometheus (job, regole), provisioning Grafana, `build_dashboards.py` → `grafana/dashboards/*.json` **[GEN]**; da copiare in `<stack-dir>\monitoring` (DEPLOYMENT §9) |
| `.gitignore` | esclude DB, profili MQTT locali, `config/device-visibility.local.json`, node_modules |

## 2. Backend — `backend/`

Dal 2026-11-26 i moduli stanno in pacchetti per argomento (WI-154, [ADR-0144](../adr/0144-backend-packages.md)); le tabelle sotto usano il nome del file, il pacchetto è qui:

| Pacchetto | Argomento | Moduli |
|---|---|---|
| `backend/main.py` | avvio, wiring, arresto (resta in cima: `python -m backend.main`) | — |
| `core/` | fondamenta condivise | `storage`, `config`, `errors`, `deprecation`, `version`, `response_cache`, `label_config`, `device_visibility`, `paths` (cartelle del progetto: `BACKEND_DIR`, `ROOT`, `STATIC_DIR`) |
| `ingest/` | telemetria in arrivo | `mqtt`, `mqtt_adapter`, `service`, `decoder`, `dbc_decoder`, `can_v5`, `can_policy`, `signal_policy`, `vehicle_signal_extensions`, `battery`, `device_health`, `mobile_network`, `mobile_network_contract`, `radio`, `radio_storage`, `human_friendly`, `csv_replay` |
| `live/` | tempo reale e webapp | `live_stream`, `live_fuel`, `current_trip`, `app_api` |
| `driving/` | stile di guida | `driving_*` (analytics, api, contract, events_v2, score_v2, score_v3, service, storage, v3_contract, v3_storage), `score_lab`, `brake_usage`, `hotspots`, `coaching` |
| `trips/` | viaggi | `trip_api`, `trip_boot_merge`, `trip_digest`, `trip_history`, `trip_overview`, `overview_store`, `trip_replay`, `usual_routes`, `heatmap`, `share`, `achievements`, `achievements_api`, `signals/`, `climate_stats`, `coverage_map`, `ghost`, `calendar_api` |
| `costs/` | spese (come la sezione «Spese» di Next) | `cost_api`, `cost_service`, `fuel_costs`, `fuel_prices`, `refuels`, `month_forecast`, `maintenance`, `maintenance_api` |
| `notify/` | avvisi | `notifications`, `notification_api`, `notification_outbox`, `system_events`, `telegram`, `telegram_bot`, `web_push`, `geofence`, `geofence_api` |
| `assistant/` | assistente | `ai_insights`, `gemini`, `insight_api`, `data_questions`, `weekly_summary`, `weather` |
| `system/` | stato e metriche | `system_api`, `system_status`, `metrics`, `metrics_collectors` |
| `maps/` | mappe | `tile_proxy`, `vector_map_proxy`, `osm_roads` |
| `web/` | server HTTP e accesso | `api`, `auth` (utenti: `python -m backend.web.auth`) |
| `generated/`, `static/`, `releases.json` | file generati e note di rilascio, invariati | — |

| File | Cosa contiene | Modificare qui per… |
|---|---|---|
| `main.py` | entry point CLI, wiring, shutdown | nuove opzioni CLI, ordine avvio/arresto |
| `config.py` | limiti HTTP/ingest, config MQTT da env | limiti, nuove env MQTT |
| `api.py` | handler HTTP, statici, endpoint core `/devices/*`, `/ingest*`, `/health`, `/dbc-catalog` | nuovi endpoint core, gestione errori HTTP |
| `driving_api.py` | router `/driving/devices/{d}/…` eventi/score/feed | API Driving Events/score |
| `response_cache.py` | cache esatta in memoria delle GET pesanti sui viaggi (invalidata da `PRAGMA data_version`, tranne i commit di `storage.neutral_write`, ADR-0125/WI-156) | prestazioni lista/overview/replay |
| `trip_api.py` | router `/driving/trips`, trip-operations, replay, export | API Storico/Replay |
| `service.py` | `IngestionService` (composizione servizi) | nuovo stream di ingest, wiring servizi |
| `metrics.py` | registro Prometheus senza dipendenze, metriche HTTP/ingest/login, `route_label`, server `/metrics` su porta separata (WI-148) | nuove metriche dirette, cardinalità delle rotte |
| `metrics_collectors.py` | collettori di stato letti allo scrape (processo, MQTT, DB, auto, viaggi, costi, code, Gemini, accessi) con cache | nuove metriche di stato, TTL |
| `decoder.py` | validazione envelope v3/v4/v5 | nuove regole di validazione wire |
| `dbc_decoder.py` | decodifica DBC, qualità, mapping semantico, `RAW_CAN_IDS` | logica qualità/stale, mapping |
| `vehicle_signal_extensions.py` | segnali raw confermati assenti dal DBC (drive mode, sportelli 0x412, corsia 0x40B/0x42B/0x44B, 0x54E `FILTERED_FUEL_LEVEL` %) | nuove estensioni confermate dall'utente |
| `signal_policy.py` | regex campi integrità (CRC/counter) esclusi | — |
| `can_v5.py` | v5: validazione, riassemblaggio, live projection | snapshot multipart |
| `storage.py` | schema, migrazioni, ingest, Live snapshot, query legacy | schema DB, nuove migrazioni, Live |
| `current_trip.py` | pannello trip corrente (distanza/carburante) | logica trip in corso Live |
| `live_fuel.py` | stima carburante incrementale Live | carburante Live |
| `trip_overview.py` | overview viaggio + **formula carburante** `fuel_rate`; `calculate_cached` (lettura dallo store) | modello carburante (condiviso Live/storico) |
| `overview_store.py` | tabella `trip_overviews`, `OverviewStore`, backfill in background `OverviewBackfill` (WI-175, ADR-0160) | trip_api, trip_digest, share, system_events, main |
| `mqtt.py` | subscriber, code, health | robustezza MQTT, metriche health |
| `mqtt_adapter.py` | topic→stream, limiti | nuovi topic |
| `deprecation.py` | policy: `DRIVING_V2` (esposto in capabilities), `warn_once` | marcatura v2 |
| `driving_contract.py` **[DEPRECATO]** | validazione `DrivingEventBatch`, cataloghi segnali/eventi/reason | contratto eventi (Driving v2, storico) |
| `driving_v3_contract.py` | validazione `DrivingPacket` v3, cataloghi tipi/severità/flag, canali traccia, `capabilities()` | contratto manovre |
| `driving_score_v3.py` | modello Drive Score v3 (funzioni pure, ADR-0092) | pesi, scala, esclusioni, versione modello |
| `driving_v3_storage.py` | tabelle manovre (schema 9), ingest, riassemblaggio traccia, proiezione, query (`list/detail/trace/health/for_trip`) | proiezione manovra, qualità, decodifica traccia |
| `driving_storage.py` **[DEPRECATO]** | tabelle driving, riassemblaggio eventi | proiezione evento, cleanup |
| `driving_events_v2.py` **[DEPRECATO]** | feed/changes, normalize DTO, gruppi, unità, feature flag | DTO eventi per GUI, filtri feed |
| `driving_service.py` | job analytics, backfill, **sessionizzazione**, calcolo, location; `observe` + `refresh`: stati dei viaggi aggiornati appena un campione li cambia (ADR-0145, test `test/test_trip_notifications.py`) | regole viaggi fisici, metriche |
| `driving_analytics.py` **[DEPRECATO]** | score v1, metriche, insights, route similarity, fuel references | score/insights |
| `driving_score_v2.py` **[DEPRECATO]** | episodi, score v2 unscorable, health intervals | score v2 |
| `trip_history.py` | viaggi fisici: lista, dettaglio, stats, clock, preview/apply/undo | operazioni su viaggi, filtri storico |
| `trip_replay.py` | replay, eventi timeline, evidenze, export | replay/export |
| `device_visibility.py` | device nascosti | — |
| `label_config.py` | label JSON | formato label |
| `human_friendly.py` | catalogo `/dbc-catalog`, log MQTT full | categorie/descrizioni catalogo |
| `mobile_network.py`, `mobile_network_contract.py`, `battery.py` | sezioni v4 | rete/batteria |
| `can_policy.py` | ID CAN sempre inviati dal firmware (devono coincidere con `wave_firmware/include/can_telemetry_policy.h`) | snapshot parziali |
| `gui/wave/src/ai-insight.js`, `assistant.js`, `assistant-content.html`, `model-label.js` | commento dell'assistente nella riga espansa dello Storico e pagina `/assistant` a griglia con card e grafici (GUI-056, GUI-059); `model-label.js` dà il nome leggibile dei modelli | interfaccia dell'assistente |
| `weather.py` | meteo Open-Meteo: zona di arrivo per l'assistente (cache 30 min, ADR-0110), meteo di adesso per la scheda Auto (`current`, cache 15 min, ADR-0133) e di un'ora passata per il Replay (`at`, forecast/archivio, WI-157); errori = assente | assistente di guida, `app_api.py` |
| `gemini.py`, `ai_insights.py` (anche job in background con fase reale, ADR-0112) | client Gemini (SDK `google-genai`, API v1beta, JSON a schema, thinking, errori classificati), budget giornaliero per modello e servizio che scrive il testo del viaggio con cache e controlli dell'output (WI-132 fase 3) | assistente di guida |
| `tile_proxy.py` | proxy con cache su disco delle tile raster OSM (`/map/tiles`, WI-134) | cambiare le mappe statiche |
| `score_lab.py` | diagnosi del Drive Score v3 sui viaggi reali e punteggi what-if (sola lettura, WI-133) | ricalibrare il punteggio |
| `trip_digest.py`, `insight_api.py` | digest per viaggio, profilo di guida, previsioni deterministiche e rotte `/api/insights` (WI-132; percorsi e punti critici WI-152/153) | assistente Gemini |
| `refuels.py`, `fuel_prices.py` | rilevatore di rifornimenti (scansione incrementale del livello `0x612`), impostazioni, import MIMIT con storico e ricerca per posizione; thread `refuel-scan` e `fuel-prices` (WI-135) | soglie, prezzi, rifornimenti |
| `fuel_costs.py`, `cost_service.py`, `cost_api.py` | FIFO e somme per periodo, dati della dashboard, rotte `/api/costs` (WI-135) | costo dei viaggi, pagina Costi |
| `month_forecast.py` | previsione del mese in corso (funzione pura, WI-144) | card «Previsione del mese» di `/costs`, domanda `previsione_mese` |
| `maintenance.py`, `maintenance_api.py` | scadenze per km/mesi, interventi, allegati su disco, costi e notifiche di manutenzione, rotte `/api/maintenance` (WI-137) | cambiare voci, intervalli, regole di scadenza, allegati |
| `trip_boot_merge.py` | piano e unione dei viaggi che condividono il boot, sopra l'operazione `merge` (WI-136) | unire viaggi spezzati |
| `telegram_bot.py` | comandi del bot con long polling (`/stato`, `/ultimoviaggio`, `/settimana`, `/chiedi` e testo semplice = domande, `/aiuto`) e tocchi sui bottoni di valutazione del viaggio (ADR-0110), solo dalla chat configurata, thread `telegram-bot` | notifiche esterne (WI-131) |
| `system_events.py` | impostazioni e monitor degli eventi di sistema (viaggio partito/finito + report numerico, parcheggio), thread `system-events` | notifiche esterne (WI-131) |
| `gui/wave/src/coaching.js`, `coaching-content.html`, `loading.js` | pagina `/coaching` (coach, KPI, grafici, elenchi, popup di chat) e script condiviso dei skeleton e del movimento dei grafici (`WaveLoading`, `Chart.defaults.animation`) (WI-141, ADR-0128) | interfaccia dell'assistente |
| `coaching.py` | coaching del viaggio: sei abitudini contro la mediana dei 10 viaggi precedenti, focus/forza/obiettivo/andamento, funzione pura (WI-140, ADR-0127) | assistente Gemini |
| `data_questions.py` | «Chiedi ai tuoi dati»: piano della domanda (schema e prompt), periodi in ora italiana, 13 grandezze calcolate dai servizi esistenti con testi fissi, confronto col periodo precedente (WI-139, ADR-0126); `AiInsights.plan_question` fa l'unica richiesta al modello | assistente Gemini |
| `weekly_summary.py` | numeri della settimana locale (viaggi, km, consumo, spesa, stile, confronto) per il riepilogo settimanale e per l'assistente (WI-132 D4, ADR-0124) |
| `system_status.py`, `system_api.py` | campionatore (un campione al minuto in `system_samples`), stato, storico e controlli di salute per la pagina Sistema (GUI-061, ADR-0123) |
| `telegram.py`, `notification_outbox.py` | client Bot API (stdlib, token mai nei log) e outbox con thread `telegram-sender` (retry/backoff, coda bounded) | notifiche esterne (WI-131) |
| `notifications.py`, `notification_api.py` | regole/cronologia notifiche, valutatore, rotte `/api/notifications` | notifiche (WI-128) |
| `auth.py` | utenti e sessioni dell'interfaccia Next (WI-146, ADR-0132): hash PBKDF2, token, «ricordami», blocco tentativi; riga di comando `python -m backend.web.auth add-user|set-password|list` | login, profilo, durata delle sessioni |
| `share.py` | link condivisi (WI-149, ADR-0140): tabella, creazione, scadenze, chiusura della Live, dati mostrati; rotte in `api.py` (`share_request`, `share_write`) | cosa mostra un link, quando si chiude |
| `brake_usage.py` | pressione freni `0x3CD` (scala PSA-RE), frenate, indice di usura, andamento per la manutenzione (WI-151, ADR-0142) | soglie delle frenate, scala della pressione |
| `usual_routes.py` | percorsi abituali dai digest: raggruppamento, ore di partenza, nomi dalle zone (WI-152) | come si uniscono i viaggi, orario migliore |
| `heatmap.py` | tracce GPS semplificate di tutti i viaggi per la mappa di calore, cache in memoria per viaggio (WI-162, ADR-0148) | regole dei fix, semplificazione, limiti |
| `hotspots.py` | punti critici: manovre con posizione + frenate forti su celle da ~150 m (WI-153) | griglia, filtri, ricorrenza |
| `achievements.py`, `achievements_api.py` | coppe dei viaggi (WI-161, ADR-0147): catalogo standard, regole personali, valutazione dai riassunti con cache, testo Telegram; rotte `/api/achievements` | soglie e nuove coppe (`STANDARD`), grandezze delle coppe personali (`METRICS`) |
| `geofence.py`, `geofence_api.py` | zone (WI-150, ADR-0141): valutazione a ogni messaggio, stato e passaggi, rotte `/api/geofences` | regole di arrivo/partenza, limiti delle zone |
| `signals/` (in `trips/`) | accumulatori dei segnali del viaggio (WI-163, ADR-0149): registro `__init__.py` (`MODULES`, `Sample`, `Scan`, privacy) e moduli `climate`, `tyres`, `grip`, `drive_mode`, `coverage`, `elevation`, `speed_limit` | aggiungere un segnale per viaggio, soglie dei singoli moduli |
| `climate_stats.py` (in `trips/`) | clima fra i viaggi per fasce di temperatura (WI-164) | confronto con/senza clima |
| `coverage_map.py` (in `trips/`) | celle da 250 m della copertura dai riassunti (WI-169) | griglia, aggregazione |
| `ghost.py` (in `trips/`) | candidati e traccia del fantasma del replay (WI-171, ADR-0157) | criteri di confronto, traccia |
| `speed_limit.py` (in `trips/`) | decoder del limite letto dalla telecamera `0x5F2` e dei frame di contorno `0x59E`/`0x596`/`0x5DE` (WI-173); accumulatore in `signals/speed_limit.py`, limite nel Replay (`trip_replay.speed_limits`) e nella Live (`LiveFuel.speed_limit`) | regole anti-aggancio, tolleranza |
| `signals/charts.py` (in `trips/`) | accumulatore `charts` (GUI-100, WI-177, ADR-0162): serie della scheda Grafici sull'orologio del Replay (`Sample.t_ms`), intervalli ≤ 600 con media/min/max, categorie, bandiere, campioni grezzi, buchi; servito da `trip_api` kind `charts` (`chart_series`, `without_charts` per `/overview`) e `share.charts` | decodifiche pedale/coppia/marcia/serbatoio, limiti |
| `learned_limits.py` (in `trips/`) | limiti appresi dai viaggi (WI-176, ADR-0161): indice dei punti di cambio (celle 30 m, ±30°, ≥ 2 viaggi), `next_change`, servizio `LearnedLimits` (thread, cache a celle) agganciato a `storage.next_limit` |
| `signal_trends.py` (in `trips/`) | righe per viaggio dai riassunti per i grafici di tendenza (GUI-099), `/api/insights/devices/{id}/signal-trends` |
| `calendar_api.py` (in `trips/`) | `GET /api/trips/calendar` dai viaggi e riassunti salvati (WI-172) | calendario |
| `tyre_check.py` (in `costs/`) | taratura gomme, base, deviazioni, regola dei 3 viaggi, notifica `tyres_check` (WI-166) | soglie delle gomme |
| `engine_health.py`, `engine_health_api.py` (in `notify/`) | spia motore e registro guasti `0x48A` a ogni messaggio, tabelle `engine_health_*`, `GET /api/engine-health` (WI-165) | `LAMP_S`, `BLINK_MS`, `CLEAR_MS`, `RPM_ENGINE_ON` |
| `web_push.py` | notifiche push sul telefono: cifratura RFC 8291, VAPID, iscrizioni, coda e thread `push-sender` (WI-145) | interruttore «Telefono» di eventi e regole |
| `app_api.py` | rotte `/api/app/...` della webapp (stato dell'auto) (WI-145) | schermata Auto di `/app` |
| `device_health.py` | sezione v5 tag 27: validazione + proiezione `device_health` (ESP32 + SIM7670G) | salute dispositivo |
| `radio.py`, `radio_storage.py` | radio-v1 legacy | — |
| `osm_roads.py` | strade OSM per il replay 3D (WI-130, ADR-0105): lettore PBF solo stdlib, `extract` → celle z15 in `osm/roads.sqlite3`, `OsmRoads` per `/osm/roads` (sola lettura) | filtri strade/tag (allineati a `osmroads.js`), formato celle |
| `csv_replay.py` | CLI import CSV | — |
| `errors.py` | `IngestionError(code,message)` | — |
| `generated/*_pb2.py` | **[GEN]** bindings protobuf (`tools/generate_proto_python.py`) | rigenerare, non editare |
| `requirements.txt` | protobuf, cantools, paho-mqtt | dipendenze runtime |
| `README.md` | note storiche backend per WI (in parte superate) | — |

## 3. Frontend

### 3.1 Sorgenti GUI — `gui/wave/` (da modificare)

| File | Output | Ruolo |
|---|---|---|
| `build.mjs` | genera tutto sotto `backend/static/{live,trips,trip,guide}.html` e `backend/static/gui/**` + manifest | pipeline Pug/Sass, copia asset CoolAdmin, matrice icone |
| `src/live.pug` | layout shell (sidebar, header, script per pagina) per live/trips/trip/guide | navigazione, script caricati |
| `src/live-content.html` | contenuto Live (sessione, mappa, widget, dati/diagnostica) | markup Live |
| `src/driving-content.html`, `src/driving.js`, `src/driving-tile.js` | sezione Driving Events v2: **messa da parte** (ADR-0089), non inclusa nella Live; `driving-tile.js` è ancora caricato ovunque (titoli v2, usato da storici/tile) | solo se si riattiva il v2 |
| `src/maneuvers-content.html` + `src/maneuvers.js` | sezione "Manovre di guida" (elenco, dettaglio, grafico traccia, adattatore `mapItem`) usata nella Live e nella tab Manovre di `/trip` (segnaposto `<!--MANEUVERS-->` in `trips-content.html`); `gui/js/maneuvers.js` | GUI manovre v3 (modello testabile `WaveManeuverModel`) |
| `src/guide-content.html` + `src/guide.js` | `guide.html`, `gui/js/guide.js` | pagina Guida (glossario per sezione, ricerca locale) |
| `src/trips-content.html` | storico + dettaglio + modal preview | markup Storico/Trip |
| `src/wave.scss` | stili WAVE sopra CoolAdmin | CSS |
| `src/gauges.js` | → `gui/js/gauges.js` | card a indicatore (`WaveGauges`: tachimetro/contagiri, sei stili SVG, stile in `localStorage` `wave.gauge.<kind>`); usate da `live.js` (`liveGauges`) |
| `src/layout-grid.js` | → `gui/js/layout-grid.js` | griglia di pagina (`WaveLayoutGrid`): Live, Ultimo viaggio, dettaglio viaggio |
| `src/chart.js` + `src/dashboard.js` + `src/tile-board.js` | → `gui/js/chart.js` (concatenati) | grafici, preferenze widget, card KPI personalizzabili (`WaveTileBoard`: ordine/drag, aggiunta/rimozione, larghezza, dettaglio; layout in `localStorage` `wave.tiles.<board>`), griglia di pagina (`WaveLayoutGrid`: posizione e dimensione su 12 colonne; `localStorage` `wave.layout.<key>`). Cataloghi: `live.js` (`LIVE_TILES`, `LIVE_LAYOUT`) e `live-home.js` (`TRIP_TILES`) |
| `src/driving.js` | → `gui/js/driving.js` | controller Driving Events |
| `src/driving-tile.js` | → `gui/js/driving-tile.js` | tile evento (Live+Storico) |
| `src/trips.js` | → `gui/js/trips.js` | controller Storico/Trip |
| `src/trip-replay-model.js` | → `gui/js/trip-replay-model.js` | Player/RouteViewport |
| `src/shell.js` | → `gui/js/shell.js` | sidebar/tooltip |
| `package.json`, `package-lock.json` | — | `npm run build`, `npm run check` |
| `README.md` | — | storia GUI-003..011 |

### 3.2 Frontend non generato — `backend/static/` (da modificare direttamente)

| File | Ruolo |
|---|---|
| `live.js` | controller Live (stream SSE `/devices/{id}/live/stream` con fallback polling `/live`, render) |
| `live-model.js` | logica di presentazione pura (testata in Node) |
| `gui/wave/src/live-home.js` | home Live: vista Ultimo viaggio / In diretta, notifica viaggio iniziato, barre di stato sistema (WI-125); `WaveHome.update()` chiamata da `live.js` |
| `gui/wave/src/static-route.js` | mappa statica del percorso (tile OSM, pan/zoom), condivisa da `trips.js` e `live-home.js` (`WaveStaticRoute.render`) |
| `live_stream.py` | `LiveBus` per lo stream SSE Live (WI-124) |
| `live-map.js` | mappa MapLibre/traccia/navigazione |
| `gui/wave/src/car3d-content.html` | card «Modello 3D» con la finestra di configurazione, inclusa da Live e dettaglio viaggio (`<!--CAR3D-->`) |
| `gui/wave/src/car-models.json` | modelli della vettura offerti dalla configurazione → `gui/models/models.json` |
| `gui/wave/src/groundmap.js` | «Asfalto: Mappa» del modello 3D: mappa MapLibre nascosta → canvas → piano sotto l'auto (GUI-050, prova) |
| `gui/wave/src/buildings.js` | geometria della mappa per il modello 3D: metri attorno a un'origine, impronte degli edifici (`collect`), posa auto→scena della mappa a terra |
| `gui/wave/src/world.js` | mondo del modello 3D dalla mappa (GUI-054; dal grafo OSM nel replay, GUI-055: `graphSurfaces`, `matchPath`, `replayRoute`, `follower`): strade, segnaletica, marciapiedi, rotatorie, verde, edifici reali e del kit; aggancio e avanzamento dell'auto sulla strada; layer three.js e lettura dei tile |
| `gui/wave/src/drivepath.js` | percorso del viaggio per il replay 3D (GUI-055): posa dell'auto in funzione del tempo (`build().at(ms)`), orologio della scena fra due cursori (`clock`); l'aggancio alla strada è `WaveWorld.follower` in `world.js` |
| `gui/wave/src/osmroads.js` | strade OSM per il mondo 3D del replay (GUI-055): celle z15 lungo il tracciato, prima dal sito (`fromSite`, `/osm/roads`, WI-130), poi Overpass per le celle fuori copertura con cache IndexedDB (`load`) |
| `gui/wave/src/roadgraph.js` | grafo stradale da OSM (GUI-055): tratti fra incroci con linee lisciate, incroci con angoli raccordati, rotatorie come curve chiuse (cerchio o ovale) con imbocchi; `toNetwork` per l'aggancio |
| `gui/wave/src/roadplan.js` | strada reale davanti all'auto dai tile della mappa (GUI-053): aggancio, percorso, incroci, rotatorie riconosciute dalla forma, zona lungo il percorso |
| `gui/wave/src/city.js` | ambiente intorno al modello 3D (GUI-052): disposizione a isolati lungo la strada, zona dalla mappa (`classifyZone`, `createFeeder`), layer three.js piegato sulla curva dell'asfalto |
| `gui/wave/build-city-model.mjs`, `gui/wave/src/city-catalog.mjs` | convertitore del kit `LowPoly_City_01` (fuori repo) → `gui/models/city.bin` + `city-palette.jpg` (nel repository privato, licenza sconosciuta, ADR-0100); oggetti scelti per ruolo |
| `gui/wave/src/car208.js`, `gui/wave/build-car-model.mjs` | modello 3D della 208 per cinture/sportelli, comandi della card (`WaveCar208.control`), pavimento del garage su cui l'auto cammina (`floorStep`, GUI-065) e convertitore da OBJ; `solarPosition` esportata per la scena del cockpit (GUI-082); `gui/models/car208.bin` è nel repository privato, licenza sconosciuta (ADR-0095) |
| `gui/wave/src/car-atmos.js` | luci e meteo della scena 3D (GUI-064, ADR-0133): parte pura (`sceneWeather`, `windVector`, `windRel`, `compass`, `gustLevel` — vento GUI-101, `blinkLevel`, `mergeLights`, `cloudField`, `createDrops`), tabella delle luci segnate `LAMPS` (→ `LIGHTS`, `BEAMS`, `STRIPS`, GUI-066) e `create` (`floorShift` per la posa dell'auto sul pavimento, fasci volumetrici, pavimento bagnato con riflesso speculare, pioggia/neve, gocce sul vetro, lampi); usato da `car208.js` `weather()` |
| `index.html`, `app.js`, `app.css` | UI Debug/Backup legacy (`/debug`) |

### 3.3 Output generati — `backend/static/` **[GEN]**

`live.html`, `trips.html`, `trip.html`, `gui/css/*`, `gui/js/*`, `gui/vendor/*`,
`gui/fonts/*`, `gui/licenses/*`, `gui/asset-manifest.json`. Verificare con
`npm.cmd --prefix gui/wave run check`.

### 3.4 Template

| Percorso | Ruolo |
|---|---|
| `cooladmin/` | copia originale CoolAdmin (asset vendor/font copiati dal build) — preservare |
| `gui/cooladmin-upstream/` | sorgenti upstream Pug/SCSS recuperati (GUI-001), SCSS compilati dal build — preservare |

## 4. Configurazione — `config/`

| File | Letto da | Note |
|---|---|---|
| `telemetry-signals.csv` | `dbc_decoder._load_semantic_mappings` | mapping semantici verificati |
| `frontend-labels.json`, `frontend-labels-uncollected.json` | `label_config` | label editabili a caldo |
| `driving-analytics.json` | `service.py` (override `WAVECAR_DRIVING_CONFIG`) | versione/pesi score v1, timeout/ritenzioni |
| `mqtt.local.json`, `mqtt-ca.local.pem` | `tools/configure_mqtt.py`, `tools/start_backend.py` | **gitignored, segreti** |
| `device-visibility.local.json` | `device_visibility` | **gitignored** |
| `README.md` | — | guida label |

## 5. Contratti e dati

| Percorso | Ruolo |
|---|---|
| `proto/telemetry.proto`, `mobile_network.proto`, `radio_diagnostics.proto`, `driving_events.proto`, `driving_v3.proto` (+ `driving-source.json`, `driving-v3-source.json` con sha256) | contratti wire; `driving_v3.proto` è copiato dal firmware con `tools/generate_driving_proto.py --firmware` |
| `dbc/psa_aee2010_r3.dbc` | fonte delle formule fisiche (non modificare) |
| `dbc/wave_firmware_complete.dbc`, `dbc/wave_firmware_alternatives.dbc` | **[GEN]** riferimento di tutti i bit dei 26 ID del firmware (repo + PSA-RE), non usato dal decoder; `tools/generate_complete_dbc.py --psare <clone>`; rapporto `docs/telemetry/dbc-firmware-vs-psare.md` |
| `docs/telemetry/dbc-signal-reference.csv` | **[GEN]** metadati display per hash DBC (letto da `dbc_decoder`) |
| `exports/` | export analisi boot (CSV SavvyCAN, JSON) |
| `backend_migration/` | patch/manifest della migrazione backend v5 da `wave_firmware` (storico) |

## 6. Tools rilevanti per backend/frontend — `tools/`

| Script | Scopo |
|---|---|
| `start_backend.py` | avvia backend con profilo TLS locale |
| `configure_mqtt.py` | valida profilo MQTT locale, genera header firmware |
| `check_generated.py` | rigenera artefatti (protobuf, DBC reference, golden) e verifica drift |
| `generate_proto_python.py` | bindings `backend/generated/` |
| `generate_dbc_signal_reference.py` | reference DBC in `docs/telemetry/` |
| `verify_gui_template.py` | verifica template GUI |
| `benchmark_storage.py`, `benchmark_*` | budget prestazioni |
| `analyze_*`, `search_fuel_candidates.py`, `export_live_inventory.py` | analisi offline su DB/CSV |
| `reprocess_driving_v2.py`, `verify_driving_migration.py`, `verify_trip_history_real.py` | verifiche/rielaborazioni driving |
| `backfill_steering_reverse.py` | aggiunge `ANGLE` (0x305) e `REVERSE_STATUS` (0x572) a `dbc_samples` dei messaggi già salvati, decodificandoli dal payload grezzo come l'ingestione; solo le righe mancanti, dry run di default, `--apply` per scrivere |
| `generate_driving_proto.py` | copia (`--firmware`) e genera i binding driving v1 e v3; `--check` verifica sha e riproducibilità (richiede protoc 30.0) |
| `check_driving_v3_parity.py` | parità schema v3 ↔ costanti del backend (e firmware con `--firmware`), sola lettura |
| `osm_extract.py` | da un `.pbf` Geofabrik in `osm/` alle celle stradali `osm/roads.sqlite3` servite da `/osm/roads` (WI-130); `--bbox` obbligatorio (riquadro della zona) |
| `run_tests.py` | test per file cambiati (`--changed`), suite completa (`--all`), smoke nominati (`--smoke`) (WI-174) |

## 7. Test — `test/`

| Percorso | Copertura |
|---|---|
| `test/test_backend_api.py`, `test_backend_ingestion.py`, `test_ingest_bounds.py` | API, ingest, limiti |
| `test_backend_mqtt.py`, `test_mqtt_supervision.py`, `test_mqtt_provisioning.py`, `test_wave_firmware_mqtt.py` | MQTT |
| `test_can_v5.py`, `test_dbc_replay.py`, `test_dbc_dlc_policy.py`, `test_semantic_quality.py`, `test_drive_mode.py` | decodifica |
| `test_driving.py`, `test_driving_v2.py` | Driving Events / analytics |
| `test_driving_v3.py` (+ `test/data/driving_v3_packets.json` generato dall'encoder reale del firmware; `test_trip_history_replay.py` copre le statistiche/filtri con manovre) | manovre v3: contratto, ingest, riassemblaggio, traccia, qualità, viaggi, MQTT, rotte, **HTTP end-to-end**, deprecazione, timeline replay, migrazione 8→9 |
| `test/frontend/layout_grid_browser.cjs` | **smoke manuale in Edge headless** della griglia Live (mouse, tastiera, rimozione, ricarica, cambio vista) sullo stesso backend con dati seed; screenshot in `%TEMP%` |
| `test/frontend/maneuvers_browser.cjs` + `maneuvers_browser_server.py` | **smoke manuale in Edge headless** (Live, `/trips`, `/trip`) su backend con dati seed: lista, dettaglio, grafico, tick, donut, KPI, marker, errori di script; screenshot in `%TEMP%` |
| `test/frontend/driving_browser.py`, `driving_tile_browser.py` **[DEPRECATI]** | descrivono la sezione v2 non più inclusa |
| `test_overview_store.py`, `test_trip_history_replay.py`, `test_trip_overview.py`, `test_trip_persistence.py`, `test_current_trip_summary.py`, `test_live_fuel.py` | storico, overview, trip corrente, carburante |
| `test_device_visibility.py`, `test_label_config.py`, `test_battery.py`, `test_device_health.py`, `test_notifications.py`, `test_can_partial.py`, `test_mobile_network_*`, `test_radio_*`, `test_storage_budget.py` | altro |
| `test/frontend/*.test.cjs` | unit Node (LiveModel, chart, dashboard, map, driving, tile, replay, `maneuvers`) via `node --test` |
| `test/frontend/*_browser.py`, `smoke_*.py`, `live-browser.cjs`, `run_edge.cjs` | prove browser Edge/headless (manuali, non in CI) [D] |
| `test/support/` | fixture e verifiche end-to-end firmware↔backend |
| `test/data/` | corpus CAN CSV, golden payload |

## 8. Documentazione

| Percorso | Ruolo |
|---|---|
| `docs/project-context/` | **questa knowledge base** |
| `docs/project-status.md` | registro cronologico dettagliato (fonte storica primaria) |
| `docs/adr/` | ADR 0001–0086 (indice `README.md`) |
| `docs/work-items/`, `docs/gui/work-items/` | WI-NNN e GUI-NNN |
| `docs/gui/README.md`, `docs/gui/live-icons.md` | mandato GUI, matrice icone (input del build) |
| `docs/development/` | guide locali, report verifiche, analisi |
| `docs/contracts/` | contratti telemetria |

## 9. "Voglio cambiare X" → file

| Esigenza | File |
|---|---|
| Soglia online Live (2 s) | `storage.LIVE_DEVICE_TIMEOUT_MS` **e** `live-model.js`/`live-map.js` `LIVE_DEVICE_TIMEOUT_MS` |
| Soglia stale segnali (2 s) | `dbc_decoder.STALE_AFTER_MS`, `can_v5.live_projection`, `LiveModel.quality` |
| Formula carburante | `trip_overview.fuel_rate` (+ test `test_trip_overview.py`, `test_live_fuel.py`) |
| Panoramica salvata, validità, backfill | `backend/trips/overview_store.py`, `trip_overview.calculate_cached` (+ `test_overview_store.py`) |
| Voci, intervalli o scadenze di manutenzione, allegati | `maintenance.py` (`PRESETS`, `evaluate`, `add_attachment`) + `test_maintenance.py` |
| Metriche Prometheus, dashboard o allerte di Grafana | `backend/system/metrics.py` (dirette), `metrics_collectors.py` (stato), `deploy/monitoring/build_dashboards.py` (dashboard), `deploy/monitoring/prometheus/rules/wave.yml` (allerte) + `test/test_metrics.py` |
| Come cambiano i numeri a schermo (durata, quali valori, esclusioni) | `gui/wave/src/next/soft.js`, `.is-soft` in `ds.scss`; prove `test/frontend/next-soft.test.cjs` |
| Cockpit (quadro strumenti in una scheda, replay e Live) | `gui/wave/src/next/cluster.js` + `cluster.scss` (scena 3D dietro agli strumenti, consumo e marcia negli strumenti, pedali verticali, spia corsie `setLanes`, volante, stile della mappa nella scheda `wave-next-cockpit-map` — GUI-078, «Segui» e mappa 3D `bindMap` — GUI-079, riga di stato `setStatus`, `setState`, gruppo `.cl-tools` con zoom, unità `--u`, schermo intero con controlli che si spengono — GUI-080; telefono in orizzontale a schermo intero, Wake Lock — GUI-102); comandi del replay: `replay.js` `transportBar` (schede «Replay» e «Comandi»); 3D e mappa: `replay.js` (`clusterCard`, `sceneDriver`), `dash.js` (`clusterCard`, `liveScene`: scena del Replay `W.replayScene` con `W.liveRoad`, telecamera viva e meteo di adesso — GUI-080/082, `liveMap`); consumo istantaneo `replay-model.js` (`instantFuel`, `fuelAt`) e backend `trip_replay.py` (`fuel_rates`) |
| Replay del viaggio in Next (schede, momenti salienti, corsie, 3D) | `gui/wave/src/next/replay.js`, `replay-model.js`, `replay-lanes.js`, `replay-scene.js` (carreggiata, orizzonte e luce dell'ora, frecce, telecamera viva, `setWeather` — GUI-082; vento, nuvole, banchi di nebbia e visibilità, `setHeading` — GUI-101), `replay.scss`; prove `test/frontend/next-replay.test.cjs`, viaggio finto `replay_fixture.py` |
| Scheda «Grafici» del viaggio (cronologia, grafici congiunti) | `gui/wave/src/next/trip-charts.js` (motore, usato anche da `share.js`), `trip-charts-model.js` (puro), `trip-charts-view.js` (griglia `charts` in `views.js`), `trip-charts.scss`; rotta `#/trips/<id>/charts` in `sections.js`; backend `trips/signals/charts.py`; prove `test/test_trip_charts.py`, `test/frontend/next-trip-charts.test.cjs`, viaggio finto `replay_fixture.charts_item` (GUI-100) |
| Strada della Live (curvatura da linee o sterzo, avanzamento) | `gui/wave/src/next/live-road.js` (`W.liveRoad`, puro; GUI-082), prove `test/frontend/next-live-road.test.cjs` |
| Luci, meteo, pioggia o pozzanghere della scheda Auto | `gui/wave/src/car-atmos.js` (scena), `next/dash.js` (`carHero`: meteo, anteprima, nuvole), `next/views.scss` (cielo), `backend/assistant/weather.py` + `app_api.py` (`/api/app/weather`) |
| Componenti o zoom della pagina Manutenzione sul 3D | `gui/wave/src/maintenance-model.js` (`COMPONENTS`), `maintenance3d.js`, `car208.js` (`stage`/`xray`/`focus`) |
| Soglia o logica dei rifornimenti, prezzi, costo FIFO | `refuels.py` (`Tracker`), `fuel_prices.py`, `fuel_costs.py` (+ `test_refuels.py`, `test_fuel_costs.py`); GUI `gui/wave/src/costs*.js` |
| Chiusura viaggio (quadro spento, 15 min di stop) | `driving_service.sessionize`, `STOP_CLOSE_US` (stessi criteri in `observe`) |
| Quando parte l'avviso di viaggio | `driving_service.observe`, `JOB_INTERVAL_S`, `SystemEvents.wake`, `AI_SETTLE_S` |
| Tolleranza UTC viaggio (5 s) | `trip_history.clock` |
| Nuova sezione nella griglia Live o sua posizione predefinita | `gui/wave/src/live-content.html` (figlio diretto di `#live-layout`, con id), `LIVE_LAYOUT` in `backend/static/live.js` |
| Nuova sezione nella griglia di Ultimo viaggio / del dettaglio viaggio | figlio diretto di `#lt-layout` + `LT_LAYOUT` in `live-home.js` / di `#trip-layout` + `TRIP_LAYOUT` in `trips.js` |
| Nuovo segnale sul modello 3D | `LiveModel.vehicleSignals` (`live-model.js`) e `VEHICLE_SIGNALS` (`backend/trips/trip_replay.py`) |
| Nuovo widget Live | `gui/wave/src/live-content.html`, `dashboard.js` (BUILTINS), `live.js`, `live-model.js`, label `widgets` in `config/frontend-labels.json` + `label_config` |
| Nuova icona | `docs/gui/live-icons.md` (52 ruoli attesi dal build) |
| Nuova colonna storico | `trips-content.html`, `trips.js`, eventualmente `trip_history.stats` |
| Nuova tabella DB | nuova migrazione in `storage._initialize_schema` + incremento `STORAGE_SCHEMA_VERSION` + `validate_schema` |
| Nuovo campo/flag nelle manovre v3 | `proto/driving_v3.proto` (dal firmware) → `tools/generate_driving_proto.py` → `driving_v3_contract.py` (validazione/costanti) → `driving_v3_storage._project` → `maneuvers.js` |
| Marker manovre sulla mappa Live / del viaggio | `maneuvers.js` (`mapItem`, `showOnMap`), `live-map.js` (`markerLabel`), `trips.js` (`renderEventMarkers`) |
| Soglie delle manovre | firmware `wave_firmware/src/driving/config.cpp`; il backend legge la configurazione in vigore dagli Health (`maneuver_configs`) |

| Aggiunti 2026-11-14 | Ruolo |
|---|---|
| `backend/core/version.py`, `backend/releases.json` | versione del backend e release notes (WI-143) |
| `gui/wave/src/theme.js` | tema chiaro/scuro/automatico, caricato nell'`<head>` |
| `gui/wave/src/pet.js` | pet dell'assistente su ogni pagina (tranne Coaching) con contesto di pagina |
| `gui/wave/src/webapp.pug`, `webapp.js`, `webapp-model.js`, `webapp.scss` | webapp per il telefono `/app` (WI-145) |
| `gui/wave/src/sw.js`, `app-icon.mjs`, `push-client.js` | service worker (offline + push), icone generate in build, iscrizione alle push (webapp, pagina Notifiche e Next, che usa `next/sw.js`; ADR-0146) |
| `gui/wave/src/next/` | interfaccia Next (GUI-063, ADR-0131; `skins.scss` stili commutabili e `core.js` `Skin` (GUI-067, ADR-0136); `blocks.js` blocchi standard delle schede (`W.b`) e scheda che si adatta alla misura (`W.b.fitter`), `grid.js` griglia dinamica Riempi/Libera (GUI-068, ADR-0137; `retire` e `api.add`, GUI-080), `cards.scss` griglia e standard interno delle schede, `dash.js` Auto/Live e catalogo, `cards.js` schede veicolo/sistema/KPI viaggio): `ds.scss` design system, `views.scss`/`desktop.scss`/`mobile.scss`, `core.js` (icone, DOM, tema, rete), `soft.js` (valori che scorrono, GUI-070, ADR-0139), `charts.js` (grafici SVG), `store.js` (dati, Live SSE), `models.js` (testi e formati di Guida/Notifiche/Sistema/Assistente), `views.js` (Auto, Live, Viaggi, Costi, Altro), `pages-a.js` (Guida, Notifiche; `tileSet` e `tabbed` per le pagine a griglia), `pages-b.js` (Manutenzione, Sistema, Assistente, Aiuto), `pages-c.js` (rifornimenti, impostazioni costi, extra del viaggio), `replay.js` (replay del viaggio: sessione, mappa, nastro, schede), `replay-model.js` (serie, momenti, manovre: puro), `replay-lanes.js` (corsie: puro), `replay-scene.js` (3D), `replay.scss` (GUI-069, ADR-0138), `cluster.js` + `cluster.scss` (cockpit, GUI-076), `desktop.js` (`/next`), `mobile.js` + `sw.js` (`/next/app/`), `account.js` (sessione, uscita, pagina Profilo), `login.js` + `login.scss` (login e pagina 401, WI-146) |
| `gui/wave/src/next/share.js`, `share.scss` | pagina pubblica di un link condiviso → `next-share.html`, `gui/js/next-share.js` (con `soft.js`), servita su `/s/<token>` (WI-149) |
| `gui/wave/src/next/share-dialog.js` | tasto e finestra «Condividi», elenco dei link attivi (`W.share`) |
| `gui/wave/src/next/sections.js` | registro unico delle sezioni di Next (`W.sections`): nomi, icone, gruppi, schede, sinonimi; rotte `#/sezione/scheda`, confronto senza accenti, testo e data dei viaggi per la ricerca (GUI-072, ADR-0143) |
| `gui/wave/src/next/blocks.js` `W.b.loadPanel` | riquadro di caricamento sopra una sezione (replay, riepilogo; GUI-073/074); i byte arrivano da `W.net.activity` in `core.js` |
| `gui/wave/src/next/search.js` | ricerca globale (`W.search.open`) di sito (Ctrl/⌘+K) e telefono (lente): pagine, schede, tutti i viaggi, comandi, glossario, assistente |
| `gui/wave/src/next/places.js` | schede «Percorsi» e «Punti critici» della Guida (`W.places`): striscia delle ore, dettaglio del percorso, mappa a cerchi (GUI-071) |
| `gui/wave/src/next/trophies.js` | sezione «Traguardi» (`W.trophies`): bacheca, coppe personali con modulo, scheda «Coppe» del viaggio, coppa nella riga dell'elenco (GUI-085) |
| `gui/wave/src/next/sig-climate.js`, `sig-drive.js`, `sig-tyres.js`, `sig-elevation.js` | schede del viaggio Clima, Aderenza, Modalità di guida, Gomme, Altimetria e blocchi in Spese/Coach/Manutenzione (WI-164…170); «Gomme nel tempo», «Quota e pendenza» della Live e «Altimetria al cursore» del Replay (GUI-099) |
| `gui/wave/src/next/speedlimit.js` | scheda «Limiti di velocità» e cartello del cockpit (`cluster.js` `setLimit`) (GUI-097); scheda Live «Limite corrente», scheda Replay «Limiti», margine, linea dei limiti, prossimo cambio, tratti oltre (GUI-099) |
| `gui/wave/src/next/sig-trends.js` | tendenze dai riassunti (GUI-099): «Oltre il limite, viaggio per viaggio» e «Clima e temperatura esterna» nel Coach, «Consumo in salita e in discesa» in Spese, il solito nella scheda dei limiti |
| `gui/wave/src/next/coverage.js`, `health.js`, `calendar.js`, `ghost.js` | mappa della copertura (Guida → Percorsi), scheda Spia motore e guasti, sezione Calendario, fantasma del replay |
| `gui/wave/src/next/zones.js` | scheda «Zone» di Notifiche (`W.zones.pane`): mappa, elenco, editor, passaggi (WI-150) |

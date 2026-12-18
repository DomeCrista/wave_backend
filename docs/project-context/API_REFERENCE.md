# API Reference — HTTP e MQTT

> Legenda: **[C]** confermato dal codice · **[D]** dedotto · **[V]** da verificare.
> Server: `backend/web/api.py` (`ThreadingHTTPServer`), default `127.0.0.1:8080`.
> **Sessione obbligatoria** (WI-146, ADR-0132): senza cookie `wave_session` valido le pagine HTML (anche navigazioni con `Sec-Fetch-Mode: navigate`) → **401** con pagina visuale (`next-401.html`); tutto il resto → 401 `{error:'unauthorized'}`. **Liberi**: `POST /ingest`, `/ingest/radio`, `/ingest/driving`, `/ingest/driving/maneuvers` (firmware), `GET /health`, `/next/login`, `/next/app/login`, `/gui/css/next-login.css`, `/gui/js/next-core.js`, `/gui/js/next-login.js`, manifest, `/sw.js`, `/next/app/sw.js`, `/gui/app/*`, `/api/auth/*` (che controlla da sé). Risposte JSON `Content-Type: application/json`.
> Router: `api.py` (core) → `driving_api.DrivingRoutes` → `trip_api.TripRoutes` (consultato per primo).

## 1. Convenzioni

- Errori: `{"error": "<code>", "message": "..."}` [C].
  - GET core: `ValueError` → 400 `invalid_query`; route sconosciuta → 404 `not_found`.
  - POST ingest: `IngestionError` → 400; `payload_too_large` 413; `identity_conflict`/`unknown_trip` 409.
  - POST `/driving/*`: errori JSON/valore → 400 `invalid_driving_request`.
  - Eccezioni non `ValueError` nei GET **non sono intercettate** (nessuna risposta JSON) [C] — vedi KNOWN_ISSUES.
- Body POST/PATCH: un solo `Content-Length` decimale, niente `Transfer-Encoding`,
  deadline totale 5 s; JSON senza `NaN/Infinity` [C].
- Paginazione: `limit/offset` (core, limit 1..1000) oppure cursori opachi
  `cursor`/`next_cursor` (driving/trips) legati ai filtri [C].
- Numeri uint64 restituiti come stringhe decimali.

## 2. Statici [C]

`GET /`, `/live` → live.html · `/trips` → trips.html · `/trip` → trip.html · `/guide` → guide.html · `/maintenance` → maintenance.html ·
`/debug`, `/debug/` → index.html · `/live.js`, `/live-model.js`,
`/live-map.js`, `/app.js`, `/app.css` ·
`/next`, `/next/` → next.html (sito desktop Next) · `/next/app`, `/next/app/` → next-app.html (webapp telefono Next) · `/next/login`, `/next/app/login` → next-login.html (pubbliche, `X-Frame-Options: DENY`) · `/next/app/sw.js`, `/next/app/manifest.webmanifest` (ADR-0131) ·
`/gui/**` solo se presente in `backend/static/gui/asset-manifest.json` (generato).

## 3. Core

| Metodo | Path | Parametri | Risposta |
|---|---|---|---|
| GET | `/health` | — | `{status: ok|degraded, version, build, http:{healthy}, mqtt:{enabled, healthy, connected, subscribed, queue_depth, lag_ms, accepted, duplicates, rejected, dropped_*, last_connect_reason, ...}}` (degraded se MQTT abilitato e non sano; sempre 200) |
| GET | `/osm/roads` | **cells** = `15/x/y,…` (max 64) | strade OSM dell'estratto locale (WI-130, ADR-0105, `backend/maps/osm_roads.py`): `{source:{name, bbox, source, osm_timestamp, built_at}, cells:{"15/x/y":{ways:[{id, nodes, pts, tags}], nodes:[{id, lon, lat, kind}]}}, outside:[celle non coperte]}`; cella coperta senza strade = liste vuote · 400 cella non valida · 404 `osm_unavailable` senza `--osm-roads` [C] |
| GET | `/dbc-catalog` | — | `{items:[{can_id, signal_name, label, unit, category, classification, choices, collected, ...}], semantic_labels, widget_labels}` |
| GET | `/devices` | limit, offset | `{items:[{device_id, last_boot_id, last_sequence_number, last_seen_ms}]}` (esclude device nascosti) |
| GET | `/devices/{id}/live/stream` | — | SSE [C]: apre con `retry: 1000` (il browser riprova dopo 1 s, WI-178); `snapshot` (stesso JSON di `/live`) a ogni nuovo messaggio (max 4/s) e ogni 2 s; `health` (JSON di `/health`) ogni 10 s. 404 se nessun dato, 503 se già 8 stream aperti (WI-124) |
| GET | `/devices/{id}/live` | — | `{device_id, boot_id, trip_number, sequence_number, last_seen_ms, age_ms, online, publish:{…messaggio completo…}, current_trip:{title, loading, distance, fuel_baseline, fuel_estimate, speed_limit:{kmh, state, robust, uptime_ms}\|null (WI-173), uptime_ms}}` · 404 se nessun dato |
| | | | `current_trip.next_limit` (WI-176, ADR-0161): `{kmh, distance_m, trips, confidence, source:'learned'}` o `null`: limite successivo appreso dai viaggi (fix GPS valido, ≥ 8 km/h); stima |
| GET | `/devices/{id}/sessions` = `/devices/{id}/trips` | limit, offset | trip legacy da `trip_stats` + nome |
| GET | `/devices/{id}/messages` | **boot_id, trip_number**, limit, offset | `{items:[{boot_id, trip_number, sequence_number, uptime_ms, utc_timestamp_ms, received_at_ms}]}` |
| GET | `/devices/{id}/messages` | boot_id, trip_number, **sequence_number** | `{item:{…, schema_version, mobile_network, battery, device_health, measurements, dbc_measurements, raw_frames, gps, can_health, network_health, can_snapshot?}}` |
| GET | `/devices/{id}/track` | **boot_id, trip_number**, limit, offset | un record per publish: `{sequence_number, utc_timestamp_ms, received_at_ms, fix_valid, latitude, longitude, speed_kmh, course_deg}` |
| GET | `/devices/{id}/measurements` | boot_id, trip_number, signal_id(1..5), from_ms, to_ms, limit, offset | serie semantiche |
| GET | `/devices/{id}/dbc-measurements` | boot_id, trip_number, signal_name, from_ms, to_ms, limit, offset | serie DBC (+ hash DBC) |
| GET | `/devices/{id}/radio` | **boot_id, trip_number**, from_uptime_ms, to_uptime_ms, limit, cursor (no offset) | `{items, next_cursor, latest, unknown_trip_rejections}` |
| POST | `/ingest` | body HEX ASCII ≤ 8192 | 202 `{status: accepted|duplicate, device_id, boot_id, trip_number, sequence_number, dbc_diagnostics}` |
| POST | `/ingest/radio` | body HEX ≤ 1024 | 202 `{status, trip_number, stream:'radio_v1', …}` |
| POST | `/ingest/driving` **[DEPRECATO]** | body **binario** ≤ 1100 | 202 `{status: accepted|duplicate|conflict, event_id, sequence_number, stream:'driving_v1'}` |
| POST | `/ingest/driving/maneuvers` | body **binario** ≤ 1100 (`DrivingPacket` v3) | 202 `{status, kind: maneuver|trace|health, maneuver_id, sequence_number, stream:'driving_v3'}`; errori `IngestionError` come `/ingest/driving` |
| PATCH | `/devices/{id}/trips/{n}?boot_id=` | `{"name": "..."}` (≤ 80, body ≤ 4096) | `{status:'renamed', name}` · 404 `trip_not_found` |
| DELETE | `/devices/{id}/trips/{n}?boot_id=` | — | **410** `physical_trip_deletion_retired` (nessun dato cancellato) |

Errori ingest specifici (`decoder.py`): `invalid_hex`, `invalid_protobuf`,
`unsupported_schema`, `invalid_schema_payload`, `invalid_device_id`,
`invalid_boot_id`, `invalid_utc`, `invalid_raw_frames`, `invalid_string_field`,
`invalid_dbc_hash`, `invalid_timestamp`, `invalid_network_state`, `invalid_gps`,
`invalid_mobile_network`, `invalid_battery`, `invalid_device_health`, `invalid_can_snapshot`.
Errori body HTTP: `length_required` 411, `payload_too_large` 413,
`body_timeout` 408, `invalid_content_length`/`empty_body`/`truncated_body`/`unsupported_transfer_encoding` 400.

### 3.0bis Tile della mappa (`/map/tiles`) — `tile_proxy.py` [C]

| Metodo | Percorso | Risposta |
|---|---|---|
| GET | `/map/tiles/{z}/{x}/{y}.png` | tile raster OSM tramite la cache del backend (z 0..19, x e y dentro il mondo). `200 image/png` con `X-Tile-Cache: hit\|miss\|stale`, `Cache-Control: public, max-age=86400`; `400` coordinate non valide; `404` percorso non valido o proxy disattivato (`--tile-cache off`); `502 tile_unavailable` se l'OSM rifiuta e non c'è copia |
| GET | `/map/ofm/{percorso}` | mappa vettoriale OpenFreeMap tramite la cache del backend (ADR-0122): solo `styles/liberty`, `planet`, `planet/{v}/{z}/{x}/{y}.pbf`, `natural_earth/ne2sr/{z}/{x}/{y}.png`, `sprites/ofm_*/ofm[@2x].json\|png`, `fonts/{stack}/{da}-{a}.pbf` (altro `404`). `200` con `X-Tile-Cache: hit\|miss\|stale`; stile e TileJSON con indirizzi riscritti verso questo backend e `no-cache`, il resto `public, max-age=86400`; `502 map_unavailable` se l'upstream non risponde e non c'è copia; `404 tiles_disabled` con `--tile-cache off` |

Variabili (facoltative): `WAVECAR_TILE_CONTACT` (contatto aggiunto allo User-Agent), `WAVECAR_TILE_CACHE_MB` (default 300). Opzione `--tile-cache <dir>|off`. ADR-0108.

### 3.0 Insight di guida (`/api/insights…`) — `insight_api.py` [C]

Assistente Gemini (WI-132 fase 3, ADR-0107): `ai_insights.py`, `gemini.py`.

| Metodo | Percorso | Risposta |
|---|---|---|
| GET | `/api/insights/ai/status` | `{enabled, thinking (livello effettivo), default_thinking, preferences:{model, thinking}, stored_insights, last_error, day_pacific, resets_at_ms, models:[{model, calls_today, daily_cap, daily_limit, remaining_today, per_minute, exhausted, disabled}], history:[{day, calls, models}], recent:[{trip_id, device_id, model, created_at_ms, tone, title, summary, output (testo intero)}], weeks:[{device_id, start_ms, label, model, created_at_ms, output:{summary, highlights, tip}, trips:[{trip_id, start_ms, distance_km, title}]}] (ultimi 4 riepiloghi settimanali, la versione più recente di ogni settimana, GUI-086), auto_report:{enabled, telegram}}`; mai la chiave. Alimenta la pagina `/assistant` |
| GET | `/api/insights/ai/stats` | `?range=1h\|24h\|7d\|30d` (default `24h`), `?model=` facoltativo: `{enabled, range, from_ms, to_ms, bucket_ms, model, models, totals:{requests, ok, errors, input_tokens, output_tokens, success_rate, avg_latency_ms}, by_model, errors_by_kind, series:[{t, requests, ok, errors, latency_ms, by_model, by_error}], recent_errors}`; dal registro `gemini_calls`, mai la chiave (ADR-0117) |
| POST | `/api/insights/ai/settings` | `{model?, thinking?}`: scelta fatta dalla pagina `/assistant`; `model` `''` = catena automatica, altrimenti quel modello va per primo e gli altri restano di ripiego; `thinking` `''` = predefinito del backend, `off`, `low`, `medium`, `high`. Vale per commenti di viaggio e riepiloghi (non per «Chiedi ai tuoi dati»). Risponde con lo stato; 400 se il valore non è valido |
| POST | `/api/insights/ai/test` | modalità test: `{model, thinking?}` → `{result:{model, thinking, ok, outcome, detail, latency_ms, input_tokens, output_tokens}}`; una vera richiesta minuscola, conta nella quota e nel registro, non disattiva né cambia nulla; `outcome` può essere anche `disabled`/`exhausted`/`budget`/`busy` (nessuna chiamata); 409 senza chiave. Può durare fino a ~60 s |
| GET | `/api/system/status` | `{generated_ms, uptime_ms, overall:{level, warnings, critical}, data:{db_bytes, wal_bytes, disk_free_bytes, disk_total_bytes, rss_bytes, load1, messages_total, messages_24h, growth_bytes_per_day, days_to_full, queue_depth, queue_capacity, lag_ms, mqtt_connected}, devices, checks:[{id, label, level, detail}], caches:[{name, bytes}], components}`; solo lettura (ADR-0123) |
| GET | `/api/system/history` | `?range=1h\|24h\|7d\|14d` (default `24h`): `{range, from_ms, to_ms, bucket_ms, first_sample_ms, series:[{t, messages_per_min, db_bytes, wal_bytes, disk_free_bytes, rss_bytes, queue_max, lag_max_ms, dropped, rejected, storage_errors, connected_pct, samples}]}` |
| GET | `/api/insights/coaching` · `/api/insights/devices/{device}/coaching` | `?range=7d\|30d\|90d\|all` (default `30d`; il primo senza `{device}` usa il primo dispositivo) → `{device_id, range, from_ms, to_ms, kpis:{trips, judged, in_line_percent, streak, improving, worsening, focus_area}, goal, mood: contento\|neutro\|preoccupato, habits:[{area, label, unit, higher_is_better, tip, trips, worse_trips, better_trips, trend, median, usual, latest, series:[{trip_id, start_ms, value, usual, gap_percent, status}]}], to_work_on, strengths, trips (ultimi 40), timeline:[[start_ms, da_correggere, migliori, giudicato]], drive_modes:{trips, observed_seconds, modes:[{mode: ECO\|NORMAL\|SPORT, seconds, share, km, liters, trips, l_per_100km, median_trip_l_per_100km}], fuel_model}}` (`drive_modes`: WI-168, stima del modello utente. Ogni viaggio (≥3 km) è giudicato contro la mediana dei 10 precedenti; senza modello (WI-141, ADR-0128). Pagina HTML `GET /coaching`. Le domande a `/ask` hanno anche le intenzioni `coaching_lavorare`, `coaching_progressi`, `coaching_obiettivo` |
| GET | `/api/insights/routes` · `/api/insights/devices/{device}/routes` | percorsi abituali (WI-152): `{device_id, routes:[{id (12 hex), from:{name, zone_id}, to, start, end (~1 km), loop, trips, days, confidence, first_ms, last_ms, last_trip_id, distance_km, duration_min, duration_best_min, duration_worst_min, l_per_100km, speed_mean_kmh, maneuvers_per_100km, brake_wear_index, brake_hard_per_100km, best_time:{hour, value, worst_hour, worst_value, gain, days}\|null, cheapest_time, slots:[{hour, trips, days, duration_min, l_per_100km, comparable}], return_id}], trips_on_routes, other_trips, without_route, limits, digests_missing}` · 404 `unknown_device` |
| GET | `…/routes/{id}` | `{device_id, route:{…come sopra, trip_list:[{trip_id, start_ms, weekday, hour, minute, distance_km, duration_min, l_per_100km, speed_mean_kmh, maneuvers_per_100km, brake_hard, brake_gentle_percent, usable, duration_delta_min, fuel_delta_percent}] (ultimi 60), trips_listed}, digests_missing}` · 404 `unknown_route` |
| GET | `/api/insights/hotspots` · `/api/insights/devices/{device}/hotspots` | punti critici (WI-153): `?range=30d\|90d\|365d\|all` (default `90d`), `categories=braking,acceleration,steering,hard_brake,jerk,slip,speeding` (default senza `jerk`, `slip` e `speeding`; `slip` = aderenza persa, WI-167; `speeding` = tratti oltre il limite letto dalla telecamera, WI-173), `min_severity=1..3` → `{cells:[{lat, lon, count, days, trips, recurring, by_category, main, max_severity, last_ms, maneuver_ids, trip_ids}] (max 150), cells_total, recurring, points:[[lat, lon, categoria, gravità]] (max 2000), total, categories, days, min_severity, cell_m, digests_missing}` · 400 parametri non validi |
| GET | `/api/insights/devices/{device}/signal-trends` | tendenze per viaggio (GUI-099): `{items:[{trip_id, start_ms, distance_km, l_per_100km, limit_known_share, limit_over_share, limit_over_s, ac_percent, ambient_c, gain_m, climb_l100, flat_l100, descent_l100, modes}], usual:{…mediane}, max_trips:60, digests_missing}` dai riassunti pubblici, senza posizioni; assente = `null` |
| GET | `/api/insights/heatmap` · `/api/insights/devices/{device}/heatmap` | mappa di calore (WI-162, ADR-0148): `?range=30d\|90d\|365d\|all` (default `all`) → `{device_id, range, trips (con traccia), trips_total, tracks_missing (da costruire alle prossime aperture), points, bounds:[[s, w], [n, e]]\|null, tracks:[[[lat, lon], …]] (tratti, max 60 000 punti)}` · 400 `range` non valido · 404 `unknown_device` |
| GET | `/api/insights/coverage` · `/api/insights/devices/{device}/coverage` | copertura rete mobile (WI-169, ADR-0155): `?range=30d\|90d\|365d\|all` → `{device_id, range, cell_m (250), trips, cells_total, cells:[{lat, lon, dbm (mediana\|null), samples, trips, gaps, tech}] (max 4000), gaps_total, bounds, digests_missing}` · 400 `range` · 404 `unknown_device` **[C]** |
| GET | `/api/insights/devices/{device}/trips/{id}/coaching` | `{coaching:{status: ok\|few_trips\|too_short, baseline_trips, focus:[{area, label, unit, value, usual, percent, trend, higher_is_better}], strengths:[…], goal:{area, text}\|null}}`: le abitudini del viaggio contro la mediana dei 10 viaggi precedenti (frenate/accelerazioni/curve decise e minuti oltre 130 km/h ogni 100 km, motore acceso da fermo %, rilascio %), senza modello (WI-140, ADR-0127). Il commento dell'assistente ha ora anche `output.coaching:{focus, steps[1..2], goal}` (assente nei commenti scritti prima) |
| GET | `/api/insights/devices/{device}/trips/{id}/ai/job` | `{job:{trip_id, state: running\|done\|failed, phase: queued\|spacing\|asking\|retrying\|limit\|fallback\|checking\|done\|failed, model, wait_s, until_ms, elapsed_s, step, steps, insight, error}}` (nessun tempo massimo: `step` di `steps` è la posizione nella catena dei modelli); `404 no_job` (ADR-0112) |
| GET | `/api/insights/devices/{device}/trips/{id}/ai` | `{insight:{kind, subject, model, created_at_ms, output, cached}}` dalla cache; `404 no_insight` |
| POST | `/api/insights/devices/{device}/trips/{id}/ai` | `{}` (o `{"force": true}` per riscrivere anche con gli stessi dati) → genera (o serve dalla cache) il testo del viaggio: `200`; `409 ai_disabled` senza chiave; `503 ai_unavailable` se tutti i modelli falliscono. Al massimo una chiamata al modello |
| POST | `/api/insights/ask` · `/api/insights/devices/{device}/ask` | `{question, context?:{page, period?}}` (3–300 caratteri; `context` = pagina e periodo che l'utente sta guardando, validati contro elenchi fissi e usati solo per chiarire domande ambigue) → `{status: ok\|empty\|unsupported\|unavailable, question, answer, intent?, period?:{label, from_ms, to_ms}, values?, previous?}`. Il modello legge solo la domanda e la data e restituisce un piano; la risposta è calcolata dal backend (Costi, digest, rifornimenti, manutenzione). Una richiesta a Gemini al massimo, al modello con più richieste al giorno. `400` domanda non valida, `404 unknown_device`, `409 ai_disabled`, `503` (status `unavailable`) se nessun modello risponde (WI-139, ADR-0126). Senza `{device}` risponde il primo dispositivo |

Pagina HTML: `GET /assistant` (stato e richieste dell'assistente, GUI-056). Le impostazioni `GET /api/notifications/system` hanno il campo `switches` (quali interruttori mostrare) e l'evento `trip_ai` («Commento dell'assistente»: `enabled` = scrivi dopo ogni viaggio, `telegram` = aggiungi al messaggio di fine viaggio).

`output` = `{summary, driving:{tone, comment}, predictions:[{topic, text, confidence}], tip}` (italiano, validato: forma, lunghezze, nessun link o coordinata, al massimo 1 numero non presente nei dati).

| Metodo | Percorso | Risposta |
|---|---|---|
| GET | `/api/insights/devices/{device}` | `{profile, forecasts, fuel_level, digests_missing}`: profilo di guida su tutti i viaggi, previsioni (prossimo viaggio, consumo, stile, carburante) con confidenza, ultimi valori carburante dell'auto (`litres`, `percent`, `range_km`). Costruisce al massimo 5 digest mancanti per chiamata |
| GET | `/api/insights/devices/{device}/trips/{id}` | digest pubblico del viaggio (senza id, timestamp esatti né `brake_points`; solo le estremità a ~1 km) |

| GET | `/api/insights/devices/{device}/score-lab?trips=15,17` | diagnosi del Drive Score (WI-133): per tipo di manovra conteggi, gravità, quantili di picchi/soglie/velocità/durata/accelerazione laterale, `sweep` (rilevazioni per 100 km sopra soglie più alte) minuti oltre 90/110/130/150 km/h per viaggio e punteggio (con categorie) dello stesso viaggio con 9 insiemi di parametri alternativi, tra cui il **modello 1.1 candidato** (sterzo dall'accelerazione laterale, jerk a peso 0, penalità velocità, scala doppia). `trips`: 1..20 id (default: ultimi 8 completati) |

Sola lettura; nessuna chiamata a Gemini (fase 2 di WI-132, ADR-0107). Device sconosciuto: `404 unknown_device`. Le previsioni di stile hanno `score_reliable` (falso se il punteggio è saturo o le manovre superano 150 ogni 100 km) e quelle di carburante `estimate_source` (`auto` finché il modello ha poca storia, poi `modello`).

### 3.0ter Rifornimenti, prezzi e costi (`/api/costs…`) — `cost_api.py` [C]
| Metodo | Percorso | Descrizione |
|---|---|---|
| GET | `/api/costs/summary?device&from&to&group=day\|week\|month` | periodo in ms (predefinito ultimi 30 giorni, max 3660): `totals`, `series`, `refuels`, `trips` (costo FIFO, litri, lotti, `reason`), `settings`, `prices`, `digests_missing`. `device` predefinito = il più recente |
| GET | `/api/costs/devices/{d}/trips/{id}` | costo di un viaggio (card di `/trip`); `404 unknown_trip` |
| GET | `/api/costs/forecast?device` | previsione del mese in corso (WI-144): `{status: ok\|insufficient\|no_data, month:{label, from_ms, to_ms, days, day, days_left}, actual:{trips, km, litres, cost, cost_estimated_trips, refuels, refuel_litres, refuel_spend}, forecast:{km, litres, cost, remaining_*, km_low/high, cost_low/high, vs_previous_percent}\|null, previous, basis:{history_days, history_trips, km_per_day, km_by_weekday[7], l_per_100km, price_eur_l, price_source, weeks}, days:[{day, km, cost, projected_km, projected_cost}], digests_missing}` |
| GET | `/api/costs/climate?device` | clima e consumi fra viaggi (WI-164, ADR-0150): `{device_id, trips_total, trips_measured, trips_with_ac, ac_s, engine_s, ac_percent, ac_liters (stima durante il clima), ambient_c:{min,max}, by_ambient:[{from_c, to_c, trips, ac_percent, idle\|low\|high:{on\|off:{seconds, l_h, l_100km, reliable}}}], model_check:{engaged_s, released_s, delta_l_h, responds}\|null, cost:{status: insufficient_data\|not_attributable\|estimated, extra_l, reason?, scope?}, digests_missing}`; sotto login |
| GET | `/api/costs/stations?lat&lon&radius&at` | distributori vicini con il prezzo che avevano al momento `at` (self/servito e carburante dalle impostazioni) |
| GET / POST | `/api/costs/settings` | impostazioni (`threshold_l` 1–30, `radius_m` 30–1000, `settle_ms` 0–10000, `fuel`, `self_service`, `auto_detect`) con predefiniti, intervalli e stato dei prezzi; il POST valida e salva |
| POST | `/api/costs/prices/refresh` | avvia l'import MIMIT in background (202; 409 se già in corso) |
| POST | `/api/costs/refuels?device` | rifornimento aggiunto a mano (`occurred_ms`, `litres`, `price_eur_l?`, `station_name?`, `note?`) |
| PATCH | `/api/costs/refuels/{id}` | modifica (`litres`, `price_eur_l`, `station_id`, `station_name`, `note`) o `status` (`confirmed`/`dismissed`); una modifica blocca il prezzo automatico |

Il riepilogo include `maintenance` (totale, serie, per voce, righe con allegati: WI-137). Errori di validazione → `400 invalid_cost_request`. Fonte prezzi: file MIMIT `prezzo_alle_8.csv` e `anagrafica_impianti_attivi.csv` (§7).

### 3.0quater Manutenzione (`/api/maintenance…`) — `maintenance_api.py` [C]
| Metodo | Percorso | Descrizione |
|---|---|---|
| GET | `/api/maintenance/status?device` | `odometer` (`km`, `source` `can`/`manual`/`null`), `km_per_day`, `settings`, `items` (stato, `remaining_km/days`, `due_*`, `forecast_ms`, `progress`, `last`, `notes`), `counts`, `attachments_enabled` |
| GET | `/api/maintenance/log?device&from&to&item&voided=1&limit` | interventi (più recenti prima) con `attachments`; `voided=1` include gli annullati |
| POST | `/api/maintenance/log?device` | `{item_id?, title?, kind?, date, km?, cost?, note?, include_children?}`; senza `km` e se la data è oggi usa il contachilometri; 201 |
| PATCH | `/api/maintenance/log/{id}` | `title`, `date`, `km`, `cost`, `note`, `kind` |
| POST | `/api/maintenance/log/{id}/void` · `/restore` | annulla / ripristina (anche le righe dello stesso gruppo del tagliando) |
| POST | `/api/maintenance/log/{id}/attachments?name=` | corpo **grezzo** (PDF/JPEG/PNG/WebP/HEIC, max 12 MB, 12 per intervento); contenuto riconosciuto dai primi byte; 201; `400` file non valido, `503 attachments_disabled` |
| GET | `/api/maintenance/attachments/{id}` | file, `nosniff`; immagini con CSP `sandbox`; `404` se annullato o mancante |
| POST | `/api/maintenance/attachments/{id}/void` | annulla l'allegato (il file resta su disco) |
| POST / PATCH | `/api/maintenance/items?device`, `/api/maintenance/items/{id}` | nuova voce o modifica (`name`, `interval_km`, `interval_months`, `baseline_km`, `baseline_date`, `enabled`, `info`) |
| GET | `/api/maintenance/tyres?device` | gomme, sperimentale (WI-166, ADR-0152): `state` `not_calibrated`/`calibrating`/`waiting`/`ok`/`check`, `calibration` (`base_km`, `complete`, `base_ratios`), `wheels` [`position`, `deviation_ppt`, `uncertainty_ppt`, `reliability`], `flagged_wheel`, `recent`, `trips` (ultimi 10, rapporti e deviazioni), `thresholds`, `calibrations`, `pending_trips`; costruisce al massimo 2 riassunti mancanti [C] |
| POST | `/api/maintenance/tyres/calibrate?device` | «Ho controllato le gomme»: `{note?}` (≤ 200), salva data e odometro, risponde `201` con lo stato [C] |
| POST | `/api/maintenance/settings` | `warn_km` 0–20000, `warn_days` 0–180, `registration_date`, `odometer_manual {km, at_ms}`, `notify` |

Errori di validazione → `400 invalid_maintenance_request`. `/api/costs/summary` aggiunge `maintenance` (§3.0ter).

### 3.1 Notifiche (`/api/notifications…`) — `notification_api.py` [C]

| Metodo | Percorso | Note |
|---|---|---|
| GET | `/api/notifications` | `limit` (1..200), `after_id`, `unread=1` → `{items, unread_count, last_id}` (più recenti prima) |
| POST | `/api/notifications/read` | `{ids:[…]}` (1..200) oppure `{all:true}` → `{unread_count}` |
| GET | `/api/notifications/metrics` | catalogo valori (id, etichetta, unità, gruppo), operatori, importanze |
| GET/POST | `/api/notifications/rules` | elenco / creazione (201) di una regola |
| PATCH/DELETE | `/api/notifications/rules/{id}` | modifica parziale (cambiare le condizioni riavvia lo stato) / eliminazione (la cronologia resta) |

| GET | `/api/notifications/channel` | stato del canale Telegram: `enabled`, `pending`, `sent`, `failed`, `dropped`, `last_sent_ms`, `last_error`, `public_link`, `lan_link` (mai token né chat id) (WI-131) |
| POST | `/api/notifications/channel/test` | `{}` → 202 `{delivery_id}` mette in coda un messaggio di prova; 409 `channel_disabled` se mancano token/chat id |

| GET | `/api/notifications/system` | impostazioni degli eventi di sistema: `kind`, `label`, `description`, `severity`, `enabled`, `in_app`, `telegram`, `push` (WI-145), `switches`, `params` (WI-131) |
| PATCH | `/api/notifications/system/{kind}` | modifica parziale di `enabled`/`in_app`/`telegram`/`params`; 404 `unknown_event` |
| GET | `/api/notifications/push` | notifiche sul telefono (WI-145): `{enabled, public_key (VAPID, base64url), subscriptions:[{id, label, service, created_at_ms, last_ok_ms, last_error, failures}], pending, sent, failed, dropped, last_error}` |
| POST | `/api/notifications/push/subscriptions` | `{subscription:{endpoint, keys:{p256dh, auth}}, label?, origin?}` → 201 `{item}` (stesso endpoint = aggiornato; solo servizi push di Apple/Google/Mozilla/Microsoft; max 20); 409 `push_unavailable` |
| (push) | messaggio al service worker | `{title, body, url, next, tag, severity}`: `url` è l'indirizzo per la webapp classica (`/app#…`), `next` la rotta di Next (ADR-0146) |
| DELETE | `/api/notifications/push/subscriptions/{id}` | 200 / 404 `subscription_not_found` |
| POST | `/api/notifications/push/test` | `{id?}` → 202 `{queued}` (prova a tutti o a un dispositivo); 409 `no_subscriptions` |
| POST | `/api/auth/login` | `{username, password, remember}` → 200 `{user}` + `Set-Cookie: wave_session` (`HttpOnly; SameSite=Lax; Path=/`, `Secure` se `X-Forwarded-Proto: https`, `Max-Age` 30 giorni solo con `remember`); 401 `invalid_credentials`; 429 `too_many_attempts` (5 errori in 15 min per username, 20 per indirizzo) |
| POST | `/api/auth/logout` | 200, cookie cancellato (anche senza sessione) |
| GET | `/api/auth/me` | 200 `{user:{username, first_name, last_name, email, role, created_at_ms, last_login_at_ms, password_changed_at_ms, remember}}` / 401 `unauthorized` |
| PATCH | `/api/auth/profile` | `{first_name?, last_name?, email?}` → 200 `{user}`; 400 `invalid_profile`/`invalid_email` |
| POST | `/api/auth/password` | `{current_password, new_password}` (6–256 caratteri) → 200 `{closed_sessions}` (chiude le altre sessioni); 403 `wrong_password`; 400 `weak_password` |
| GET | `/api/auth/sessions` | `{items:[{id (12 hex), remember, created_at_ms, last_seen_ms, expires_at_ms, user_agent, current}]}` |
| POST | `/api/auth/sessions/revoke-others` | 200 `{closed_sessions}` |

### Link condivisi (WI-149, ADR-0140)

Gestione (con sessione; POST/DELETE solo dalla stessa origine):

| Metodo | Percorso | Note |
|---|---|---|
| GET | `/api/shares` | `{items:[{id, kind, trip_id, title, created_at_ms, expires_at_ms, opens, last_open_ms}]}`, solo attivi, mai il token |
| POST | `/api/shares` | `{kind:'trip', device_id, trip_id, expires_hours: 24/168/720/null}` o `{kind:'live', device_id}` → 201 `{item, path, url}` (`url` se c'è `WAVECAR_PUBLIC_URL`; il token si vede solo qui); 409 `no_live_session`, `trip_in_progress`, `too_many_links`; 404 `unknown_trip`; 400 `invalid_request` |
| DELETE | `/api/shares/{id}` | disattiva subito; 404 `share_not_found` |

Pubblico (solo GET, decide il token; `no-store`, `no-referrer`, `noindex`). Link non valido → 404 `unknown`; finito → **410** `ended` (Live), `expired`, `revoked`, `removed`:

| Percorso | Note |
|---|---|
| `/s/{token}` | pagina `next-share.html` (CSP, non incorporabile) |
| `/s/{token}/data` | viaggio: `{kind, title, expires_at_ms, start_ms, duration_s, distance_km, speed_mean_kmh, speed_max_kmh, l_per_100km, paths:[[[s, lat, lon, km/h]]]}` (tratti spezzati sui buchi, al massimo 1500 punti); Live: `{kind, title}` |
| `/s/{token}/charts` | solo link di viaggio: le serie di `/charts` senza `trip_id` e `version` (GUI-100, ADR-0162); Live → 404 `unknown` |
| `/s/{token}/live`, `/s/{token}/track` | solo Live: `{online, age_ms, speed, rpm, gear, position, duration_s}` (cache 1 s) e `{points, distance_km}` (cache 8 s) |
| `/s/{token}/tiles/{z}/{x}/{y}.png` | tile della mappa finché il link vale; 404 `tile_outside` (viaggio: oltre 8 riquadri dal percorso, zoom > 8), 429 `too_many_tiles` (400 non in cache per link, +1 al secondo) |
### Zone (WI-150, ADR-0141)

| Metodo | Percorso | Note |
|---|---|---|
| GET | `/api/geofences?device=&limit=30` | `{items:[{id, name, latitude, longitude, radius_m, notify_enter, notify_exit, enabled, created_at_ms, updated_at_ms, states:[{device_id, inside, since_ms}]}], events:[{id, zone_id, zone_name, device_id, kind:'enter'\|'exit', at_ms, latitude, longitude, stay_ms}], car:{latitude, longitude, at_ms}\|null, limits}`; `since_ms` null se lo stato è stato registrato in silenzio |
| POST | `/api/geofences` | `{name (1–60), latitude, longitude, radius_m (100–20000), notify_enter?, notify_exit?, enabled?}` → 201 `{item}`; 400 `invalid_geofence` (anche oltre 50 zone) |
| PATCH | `/api/geofences/{id}` | stessi campi, parziali → 200 `{item}`; spostare, ridimensionare o riattivare azzera lo stato (si riparte in silenzio); 404 `zone_not_found` |
| DELETE | `/api/geofences/{id}` | 200; i passaggi restano; 404 `zone_not_found` |
| GET | `/api/engine-health?device=&limit=30` | spia motore e guasti (WI-165): `{device_id, status:{level:'ok'\|'warn'\|'bad'\|'unknown', lamps:{mil:{state:'off'\|'on'\|'blink', since_ms}, service:{…}}, checked_ms, seen_ms, odometer_km, obd_error}, faults:[{code, raw, first_ms, last_ms, count, notified, odometer_km, area}], events:[{id, kind, lamp, code, at_ms, odometer_km, latitude, longitude, notified, area}], params:{lamp_s}}`; sotto login; `odometer_km`/`seen_ms` null finché l'auto non invia dati dopo un riavvio del backend |

| GET | `/api/app/car?device` | schermata Auto della webapp: `{device_id, now_ms, last_seen_ms, age_ms, online, driving, trip:{id, state, started_ms}, parking:{latitude, longitude, trip_id}\|null, fuel:{litres, percent, range_km, as_of_ms}\|null}` |
| GET | `/api/app/weather?device` | meteo di adesso per la scena 3D della scheda Auto (WI-147, ADR-0133): `{device_id, position:{latitude, longitude (2 decimali), source:'parking'\|'live'}\|null, weather:{code, label, kind:'clear'\|'partly'\|'cloudy'\|'overcast'\|'fog'\|'drizzle'\|'rain'\|'storm'\|'snow', intensity 0..1, cloud_cover, precipitation_mm, recent_precipitation_mm (3 h), wet, wind_kmh, wind_dir_deg (da dove soffia), gust_kmh (raffiche, mai sotto wind_kmh; null se Open-Meteo non le dà, GUI-101), is_day, temperature_c, observed_at}\|null, reason:null\|'no_position'\|'unavailable'}`; posizione = ultima del viaggio più recente; cache 15 min per zona [C] |
| GET | `/api/app/weather?trip=<id>&at=<ms>` | meteo storico dell'ora di `at` per la scena del Replay (WI-157, ADR-0133): `weather` come nella rotta sopra, più `trip_id`, `at_ms`; il client non manda coordinate: posizione = ultima del viaggio, ~1 km (un'area per viaggio [D]); `device` facoltativo; 400 `bad_request`/`bad_time` (`at` oltre 1 h prima dell'inizio o nel futuro oltre 60 s), 404 `unknown_trip`; ore fino a 85 giorni da forecast, più vecchie dall'archivio Open-Meteo; cache per area e ora [C] |

Le regole hanno il campo booleano `telegram` (default `false`): se vero, la notifica viene inoltrata anche su Telegram.

Errori: `400 invalid_notification_request` (JSON/regola non valida), `404 rule_not_found`. Pagina: `GET /notifications`.

### Coppe (WI-161, ADR-0147) — `backend/trips/achievements_api.py` [C]

| Metodo | Percorso | Note |
|---|---|---|
| GET | `/api/achievements` · `/api/achievements/devices/{device}` | bacheca (senza device: il primo dispositivo): `{device_id, items:[{code, name, description, tier:'bronzo'\|'argento'\|'oro', group, kind:'standard'\|'custom', rule_id?, count, first_trip_id, last_trip_id, last_ms, progress (0..1: 1 = vinta, altrimenti il viaggio più vicino, max 0,99; null senza dati; GUI-086)}], by_trip:{"<trip_id>":[code]}, totals:{won, unlocked, available, by_tier, trips}, groups, digests_missing, rules, metrics}`; costruisce al massimo 3 riassunti mancanti; 404 `unknown_device` |
| GET | `/api/achievements/devices/{device}/trips/{id}` | `{trip_id, items:[{code, name, description, tier, group, kind}]}` (prima le più preziose) |
| GET | `/api/achievements/rules` | `{rules:[{id, name, note, tier, conditions:[{metric, op, value}], enabled, description, created_at_ms, updated_at_ms}], metrics:[{key, label, unit, min, max}]}` |
| GET | `/api/trips/calendar` | `?device=&days=` (default 365, 1..800): `{device_id, since_ms, days, trips:[{trip_id, start_ms, day (AAAA-MM-GG, Europe/Rome), weekday (0 = lunedì), hour, km, minutes, title}], digests_missing}`; solo `physical_trips`, titoli e `trip_digests` già salvati (km/minuti nulli se manca il riassunto); 404 `unknown_device`, 400 `invalid_days` (WI-172) **[C]** |
| POST | `/api/achievements/rules` | `{name (2–40), tier, conditions (1–4, op gte\|lte\|eq, valore nei limiti della grandezza), note? (≤120), enabled?}` → 201 `{rule}`; 400 `invalid_achievement` (anche oltre 50 regole) |
| PATCH | `/api/achievements/rules/{id}` | stessi campi, parziali → 200 `{rule}`; 404 `rule_not_found` |
| DELETE | `/api/achievements/rules/{id}` | 200; 404 `rule_not_found` |

`POST /api/insights/ask` risponde anche `model` (il modello Gemini che ha letto la domanda; assente se l'assistente è spento o non risponde).

## 4. Driving (`/driving/...`) — `driving_api.py`

> **[DEPRECATO — ADR-0090]** le rotte v2 della tabella seguente (`feed`, `changes`, `events…`, `live`, `quality`, `history`, `trends`, `*comparison`, `rescore`, `trips/{id}/(analytics|score|score-v2|episodes|breakdown|quality|insights|recommendations|events|track)`) funzionano ancora sui dati salvati, ma non sono usate dalla GUI e loggano un warning una tantum. Usare §4.1. `GET /driving/capabilities` espone `deprecated`.

| Metodo | Path | Parametri | Note |
|---|---|---|---|
| GET | `/driving/capabilities` | — | schema, detector, profilo, gruppi, unità, tipi evento, segnali, reason, flag feature; chiave `maneuvers_v3` con tipi, severità, flag qualità, canali traccia |
| GET | `/driving/scoring-versions` | — | modelli score salvati + attivo |
| GET | `/driving/devices` | — | device da `devices ∪ driving_packets`, meno nascosti, max 500 |
| GET | `/driving/devices/{d}/feed` | type(1..23), severity(1..3), boot_id, trip_id, transport, analytics (`true/false`), group, q, limit≤100, cursor | `{items, next_cursor, watermark, counts, projection_version}` · 404 se `events_v2` disabilitato |
| GET | `/driving/devices/{d}/changes` | stessi filtri, after, limit≤100 | `{items:[{change_id, id, matches, item}], after, has_more, watermark}` |
| GET | `/driving/devices/{d}/events` \| `/live` | type, severity, boot_id, limit 1..500, offset, score_version | `live` aggiunge `health` e `physical_trips` (10) |
| GET | `/driving/devices/{d}/quality` | boot_id, limit, offset | health ingest/reassembly, gap sequenza, job, worker |
| GET | `/driving/devices/{d}/trips` | limit, offset | viaggi fisici attivi (non merged/removed) con segmenti |
| GET | `/driving/devices/{d}/history` \| `/trends` | limit≤100, offset, score_version | sintesi per viaggio (v2 se abilitato) |
| GET | `/driving/devices/{d}/comparison` (`route-comparison`, `segment-comparison`) | **left, right** | confronto percorsi/tassi |
| GET | `/driving/devices/{d}/events/{pk}` | — | dettaglio evento normalizzato |
| GET | `/driving/devices/{d}/events/{pk}/context` \| `/raw` | limit≤200, offset | + `packets` decodificati, `signal_metadata` |
| GET | `/driving/devices/{d}/events/{pk}/replay` | limit, offset | + `observation_replay` (frame/contesto ordinati; replay deterministico **non** disponibile) |
| GET | `/driving/devices/{d}/trips/{id}/{kind}` | kind ∈ analytics, score, score-v2, episodes, breakdown, quality, insights, recommendations, fuel, events, track | 202 `pending` se non ancora calcolato |
| GET | `/driving/devices/{d}/jobs/{id}` | — | riga `driving_jobs` |
| POST | `/driving/devices/{d}/rescore` | `{}` | 202 `{job_id, status:'queued'}` |
| POST | `/driving/devices/{d}/trips/{id}/rescore` | `{}` | 202 |
| POST | `/driving/devices/{d}/trips/{id}/fuel` | `{distance_km, consumption_l100km, fuel_l?, covers_capture:bool, source?}` | 202 |
| POST | `/driving/devices/{d}/trips/{id}/boundaries` \| `/merge` | — | **409** `trip_preview_required` (usare trip-operations) |

Il parametro `score_version` non esistente → 400 [C].

### 4.1 Manovre Driving v3 (`/driving/devices/{d}/maneuvers…`) — `driving_api.maneuver_get`

Una riga per manovra (non per evento): le componenti fuse dall'arbitro del firmware sono in `components`. Specifica: `wave_firmware/docs/driving-v3/`, ADR-0088.

| Metodo | Path | Parametri | Risposta |
|---|---|---|---|
| GET | `/driving/devices/{d}/maneuvers` | `type` 1..4, `severity` 1..3, `boot_id`, `limit` 1..500 (100), `offset` | `{items:[proiezione], limit, offset}`, ordine id decrescente |
| GET | `/driving/devices/{d}/maneuvers/{pk}` | — | proiezione: identità, tipo/severità (id e nome), `start_us`, `duration_ms`, `utc_start_ms`, posizioni, `components`, `peaks`, `quality{flags,flag_names,data_incomplete,missed_samples}`, `trace{status,expected/received_chunks,missing_chunks,...}`, `config_hash` · 404 |
| GET | `/driving/devices/{d}/maneuvers/{pk}/trace` | — | traccia 20 Hz in unità fisiche: `t_ms` (relativo all'inizio, negativo = pre-roll), `channels{nome:{unit,values}}` con `null` per campione non valido o chunk mancante, `present`, `missing_chunks` · 404 |
| GET | `/driving/devices/{d}/maneuvers/health` | `boot_id`, `limit`, `offset` | pacchetti per tipo, manovre, tracce complete, ultimo Health (con `channel_name`), configurazioni per `config_hash`, contatori, gap di `packet_sequence` |
| GET | `/driving/devices/{d}/trips/{id}/maneuvers` | `limit` (200, max 500), `offset` | manovre dentro gli intervalli dei segmenti del viaggio fisico, ciascuna con `timeline{start_ms,end_ms}` sull'orologio del replay (`null` se il boot non ha offset) + `summary{total,by_type,data_incomplete,missed_samples,trace_complete,score:null,score_status:'not_evaluated'}`, `clock`, `version` · 404 se il viaggio non esiste. Servita da `trip_api` → `TripReplayService.maneuvers` |
| GET/POST | `/driving/devices/{d}/trips/{id}/style` | POST `{style: calm\|normal\|sporty\|null, note?≤500}` | `{style, note, updated_at_ms}` · POST con viaggio sconosciuto → 400 |
| GET | `/driving/devices/{d}/score-calibration` | — | viaggi con giudizio: `items[{trip_id, style, score, rate_per_100km, categories,…}]`, `by_style{min,median,max}`, `monotonic` |

`trips/{id}/detail` include `driving_style` e `statistics.drive_score` (`score`, `label`, `status`, `categories`, `rate_per_100km`, `confidence`, `reason` se non valutabile). Errori di parametro → `ValueError` → 400 `invalid_driving_request`. `/driving/devices` include anche i dispositivi visti solo su `maneuver_packets`.

Storico viaggi (ADR-0089): nella **lista** `statistics.episodes` è `null` (si calcola solo nel dettaglio, ADR-0118). `GET /driving/trips` e `…/trips/{id}` espongono `statistics.maneuvers` (stesso `summary` di `…/trips/{id}/maneuvers`: `total`, `by_type`, `data_incomplete`, `missed_samples`, `trace_complete`, `score: null`). Il filtro `with_events=true|false` significa **con/senza manovre v3**. `statistics.events` (v2) resta per compatibilità. `…/overview` aggiunge `maneuvers_total` accanto a `events_total`.

## 5. Storico viaggi — `trip_api.py`

| Metodo | Path | Parametri | Risposta |
|---|---|---|---|
| GET | `/driving/trips` | device_id, name, status(active/archived/removed/all), order(recent/old), with_events, from_utc_ms, to_utc_ms, data_category(all/with_can/incomplete), favorites(true/false, dal database, ADR-0120), favorite_ids (csv), limit≤100, cursor | `{items:[{…trip, management, segments, display_name, favorite, version, statistics, sort_key}], total, next_cursor}` |
| GET/POST | `/driving/trip-favorites` | POST: `{add:[ids], remove:[ids]}` (≤500 interi positivi per lista; id sconosciuti ignorati) | `{ids:[…], ignored?}`; i preferiti dei viaggi sono nel database (ADR-0120) |
| GET | `/driving/devices/{d}/captures` | — | boot osservati + viaggi (per creazione manuale) |
| GET | `/driving/devices/{d}/trip-operations` | trip_id, limit≤100, offset | audit operazioni |
| GET | `/driving/devices/{d}/trips/{id}/detail` | — | viaggio + `statistics` + `operations` (50) + `operations_total` |
| GET | `/driving/devices/{d}/trips/{id}/overview` | — | medie e picchi velocità/RPM (`speed_max_kmh`, `rpm_max`), eventi totali, `fuel` (modello utente, con `peak_l_per_100km`), `brake` (WI-151: `status` measured/unavailable, `applications`, `per_100km`, `gentle`/`firm`/`hard`, `gentle_percent`, `peak_bar`, `peak_median_bar`, `peak_p90_bar`, `mean_bar`, `braking_s`, `braking_percent`, `wear_index`, `observed_km`, `points` delle frenate forti), `route.paths` |
| GET | `/driving/devices/{d}/trips/{id}/replay` | from_ms, to_ms (default +30 s), limit 1..2000, cursor, `vehicle=1` | campioni con segnali e GPS, `gap_before`, `clock`, `version`; con `vehicle=1` ogni campione ha `vehicle[]` (`can_id`, `signal_name`, `value`, `quality`, `t_ms`) per il modello 3D, decodificati dai frame degli snapshot con il DBC attuale (`VEHICLE_SIGNALS`, ADR-0099; dal 2026-11-27 anche `973 BRAKE_PRESSURE` grezzo, WI-155) e `fuel_rate_lh` (L/h, stima di `trip_overview.fuel_rate` dai frame 0x208/0x38D/0x468 dello snapshot visti entro 2 s; `null` senza snapshot o dati, GUI-076) e `speed_limit` (`{kmh, state: limit\|end\|none\|fault, robust}` dall'ultimo 0x5F2 del viaggio fino al campione, `null` se mai arrivato, WI-173) |
| GET | `/driving/devices/{d}/trips/{id}/speed-limits` | — | linea dei limiti del viaggio (GUI-099, ADR-0161): `{items:[{t_ms, kmh, state, robust}], truncated, source:'camera', version, duration_ms}`, solo i cambi, ≤ 5000, sul tempo del Replay; in cache come le altre letture del viaggio |
| GET | `/driving/devices/{d}/trips/{id}/charts` | — | serie della scheda Grafici (GUI-100, ADR-0162) dalla panoramica salvata: `{status:'ok'|'empty'|'error', trip_id, version, duration_ms, bucket_ms, t[], km[], lanes:{nome:[media[],min[],max[]]}, cats:{gear, mode, limit}, flags:{esp, tcs, abs, stt}, samples:{keys, rows}, gaps:[[ms, ms]], start_ms, end_ms}`; ≤ 601 intervalli, ≤ 3000 campioni, `null` = assente, nessuna posizione; `/overview` non contiene più `signals.charts` |
| GET | `/driving/devices/{d}/trips/{id}/replay-events` | limit≤500, cursor | eventi con `timeline` ms |
| GET | `/driving/devices/{d}/trips/{id}/replay-diagnostics` | limit≤500, offset | eventi senza tempo (stesso boot) |
| GET | `/driving/devices/{d}/trips/{id}/replay-signals` | from_ms, to_ms, limit, cursor | evidenze segnali da pacchetti driving |
| GET | `/driving/devices/{d}/trips/{id}/ghosts` | — | fantasma del replay (WI-171, ADR-0157) **[C]**: `this` (durata, km, l/100 km del viaggio), `items[]` (altri viaggi con partenza e arrivo entro ~3 km e lunghezza entro il 30 %: `trip_id`, `start_ms`, `duration_min`, `distance_km`, `l_per_100km`, `usable`; i 30 più recenti), `fastest_id` (durata minima), `thriftiest_id` (consumo stimato minimo, solo con copertura CAN ≥ 50 %), `route` (false = il viaggio non ha estremi), `digests_missing`. Dai riassunti, nessun frame CAN; in cache come `replay` |
| GET | `/driving/devices/{d}/trips/{id}/ghost-track` | — | traccia GPS leggera (WI-171) **[C]**: `points[]` = `[t_ms, lat, lon, distance_m, new_line]` (tempo dall'inizio del viaggio come `/replay`, distanza cumulata in linea retta, max ~1200 punti con tempo vero), `distance_m`, `duration_ms`, `sampled`; solo `driving_trip_observations` (stesse regole GPS della mappa di calore). `points: []` se senza GPS. In cache come `replay` |
| GET | `/driving/devices/{d}/trips/{id}/can-frames` | source(snapshot/evidence), can_id (hex), limit≤1000, cursor | frame CAN grezzi paginati per debug: `{items:[{boot_id, acquired_us, t_ms, can_id, can_id_hex, extended, dlc, data_hex, message}], next_cursor, total_matching, skipped_unrepresentable, complete_bus_capture:false, scope}`; stesse fonti dell'export CAN, non è un log completo del bus; `message` = nome DBC corrente (informativo) [C] |
| GET | `/driving/devices/{d}/trips/{id}/export` | format ∈ metadata, events-json, events-csv, track-geojson, signals-csv, can-snapshot-csv, can-evidence-csv; limit; cursor | `{filename, content_type, content, next_cursor, scope}` (export paginato; CAN in formato SavvyCAN/GVRET per boot) |
| POST | `/driving/devices/{d}/trip-operations/preview` | `{operation, trip_id?, expected_version, name?, notes?, segments?, transfer_from_trip_ids?, boot_id?, at_us?, source_trip_id?, source_expected_version?, operation_id?}` | `{preview_token, expires_in_seconds:600, operation, impact, warning}` |
| POST | `/driving/devices/{d}/trip-operations/apply` | `{preview_token}` | `{status:'applied'|'already_applied', operation_id, trip_ids, new_trip_ids}` · 409 `trip_conflict` · 503 `trip_storage_busy` |
| GET | `/driving/devices/{d}/boot-merge?max_gap_minutes=` | anteprima dei viaggi che condividono il boot (WI-136, ADR-0114) | `groups[]`: `target_id`, `source_ids`, `trips`, `longest_gap_s` |
| POST | `/driving/devices/{d}/boot-merge` | `{target_ids?, max_gap_minutes?}`: una operazione `merge` (audit, undo) per viaggio unito | `groups_merged`, `trips_merged`, `groups`, `errors` |

Validazione trip: `trip_id` in `(0, 2^63)`; limit 1..2000; offset ≤ 1 000 000 [C].


## 6. MQTT (ingresso)

| Topic | QoS sub | Payload | Limite |
|---|---|---|---|
| `TELEMETRY_MQTT_TOPIC` (default `wavecar/v1/devices/+/telemetry`) | 0 | Protobuf binario (se topic `wavecar/v1/devices/…/telemetry`), altrimenti HEX ASCII legacy | 4096 B binari / 8192 HEX |
| derivato `…/diagnostics/radio` (o `<topic>/radio` legacy) | 1 (binario) / 0 | `RadioDiagnosticsEnvelope` | 512 B / 1024 HEX |
| `wavecar/v1/devices/+/driving/events` | 0 | `DrivingEventBatch` binario (Driving v2, storico: il firmware ≥ v3 non lo pubblica più) | 1100 B |
| `wavecar/v1/devices/+/driving/maneuvers` | 0 | `driving_v3.DrivingPacket` (riepilogo manovra, chunk traccia o Health) | 1100 B |

Il backend non pubblica nulla su MQTT [C]. SUBACK deve confermare tutte le
sottoscrizioni, altrimenti health `subscribe_failed`.

## 6bis. Metriche Prometheus (`/metrics`, porta separata) — `metrics.py` [C]

| Cosa | Dettaglio |
|---|---|
| Endpoint | `GET /metrics` su `--metrics-host:--metrics-port` (env `WAVECAR_METRICS_HOST/PORT`; default spento, immagine Docker `0.0.0.0:9464`); ogni altro percorso 404; **nessun login**: la porta non va pubblicata né messa dietro Caddy |
| Formato | testo Prometheus 0.0.4 (`text/plain; version=0.0.4`) |
| Dirette | `wave_http_requests_total{method,route,status}`, `wave_http_request_duration_seconds{method,route}` (SSE esclusi; bucket fino a 60 s, con 15 e 60 = limiti di Caddy), `wave_ingest_messages_total{stream,outcome}`, `wave_live_transit_seconds` (età del pacchetto all'arrivo: ricezione − UTC del dispositivo, solo con UTC valido, sotto zero = 0), `wave_live_emit_delay_seconds` (dal pacchetto salvato allo snapshot inviato allo stream), `wave_live_snapshot_seconds` (costruzione dello snapshot dello stream) (WI-178), `wave_ingest_duration_seconds{stream}`, `wave_auth_logins_total{outcome}` |
| Cache delle risposte (WI-156) | `wave_response_cache_lookups_total{cache,outcome=hit\|miss\|shared}`, `wave_response_cache_entries{cache}`, `wave_response_cache_bytes{cache}` (`cache="trips"`: lista, detail, overview, replay) |
| Di stato (allo scrape) | prefissi `wave_process_*`, `wave_mqtt_*`, `wave_db_*`, `wave_disk_*`, `wave_device_*`, `wave_vehicle_*` (segnali DBC e semantici validi), `wave_trips_*`, `wave_last_trip`, `wave_refuel*`, `wave_maintenance_items`, `wave_odometer_km`, `wave_fuel_price_*`, `wave_telegram_*`, `wave_push_*`, `wave_gemini_*`, `wave_analytics_*`, `wave_live_streams`, `wave_auth_*`, `wave_notifications*`, `wave_metrics_collector_*` |
| Rotte | pagine per percorso, statici = `static`, segmenti non alfabetici = `{id}`, `/devices/{id}/<parte>`, 404 = `unmatched` |

## 7. Integrazioni esterne

| Servizio | Uso | Configurazione |
|---|---|---|
| api.telegram.org | notifiche e bot (`telegram.py`); `WAVECAR_TELEGRAM_TOPICS` instrada i messaggi nei topic di un supergruppo (ADR-0135) | `WAVECAR_TELEGRAM_TOKEN`, `WAVECAR_TELEGRAM_CHAT_ID`, `WAVECAR_TELEGRAM_TOPICS` |
| Broker MQTT | ingest | env `TELEMETRY_MQTT_*`; profilo TLS locale via `tools/start_backend.py` + `config/mqtt.local.json` (gitignored) |
| unpkg.com (MapLibre GL 5.6.0) | mappa interattiva | hardcoded in `backend/static/live-map.js` |
| generativelanguage.googleapis.com | API Gemini (via SDK `google-genai`, API v1beta), solo in uscita e solo con `WAVECAR_GEMINI_API_KEY`; modelli da `WAVECAR_GEMINI_MODELS` (default `gemini-4-hydrogen,gemini-3.8-flash,gemini-3.6-flash,gemini-3.1-flash-lite`), `WAVECAR_GEMINI_THINKING` (default `medium`, vuoto = spento), `WAVECAR_GEMINI_LIMITS` (`modello:rpm:rpd,…`). Si inviano **solo digest pubblici** (nessun id né orario esatto; coordinate di partenza e arrivo solo arrotondate a ~1 km, ADR-0110) — `gemini.py`, ADR-0107 |
| api.open-meteo.com | meteo della zona di arrivo per l'assistente (cache 30 min) e meteo di adesso per la scheda Auto (`/api/app/weather`, cache 15 min) e storico per il Replay (forecast + `archive-api.open-meteo.com`, WI-157), senza chiave, solo in uscita; `WAVECAR_WEATHER=0` lo spegne; un errore lo lascia fuori — `weather.py`, ADR-0110 | nessuna | chiave da ambiente |
| tile.openstreetmap.org | tile raster (mappe statiche) | `driving-tile.js`, `trip-replay-model.js` |
| www.mimit.gov.it (`images/exportCSV/prezzo_alle_8.csv`, `anagrafica_impianti_attivi.csv`) | prezzi e impianti dei carburanti (dati aperti, IODL 2.0), solo in uscita, senza chiave, una volta al giorno; non parte alcun dato dell'utente | `fuel_prices.py` (WI-135) |
| tiles.openfreemap.org | stile vettoriale Liberty, tile, font e sprite; solo dal **backend** tramite `/map/ofm` con cache su disco (ADR-0122); edifici 3D (mappa Live, ADR-0094) | `vector_map_proxy.py`, `live-map.js` |
| Overpass API (overpass-api.de, overpass.private.coffee) | strade OSM lungo il viaggio per il mondo 3D del replay (GUI-055), **solo per le celle fuori dall'estratto locale** (`/osm/roads`, ADR-0105): POST dal browser per celle z15, cache IndexedDB `wave-osm` 30 giorni; dati © OpenStreetMap (ODbL, credito nella card 3D). Dal 2026-11-10 risponde 502/timeout alle richieste da `127.0.0.1` [C] | `gui/wave/src/osmroads.js` (`ENDPOINTS`) |
| download.geofabrik.de | estratto OSM `.pbf` scaricato **a mano** per `tools/osm_extract.py` (WI-130); il backend non lo chiama | — |

| tile.openstreetmap.org | tile raster scaricate **dal backend** con User-Agent identificativo, cache su disco e al massimo 2 download contemporanei (`tile_proxy.py`, ADR-0108) | — |
| www.mimit.gov.it (`images/exportCSV/prezzo_alle_8.csv`, `anagrafica_impianti_attivi.csv`) | prezzi e impianti dei carburanti (dati aperti, IODL 2.0), solo in uscita, senza chiave, una volta al giorno; non parte alcun dato dell'utente | `fuel_prices.py` (WI-135) |
| api.telegram.org | Bot API, solo in uscita (`sendMessage`, `editMessageText`, `editMessageReplyMarkup`, `answerCallbackQuery`, `getUpdates` in long polling con `message` e `callback_query`; i bottoni sotto il messaggio di fine viaggio salvano lo stile calmo/normale/sportivo (ADR-0110); comandi `/stato`, `/ultimoviaggio`, `/aiuto` solo dalla chat configurata), solo se `WAVECAR_TELEGRAM_TOKEN` e `WAVECAR_TELEGRAM_CHAT_ID` sono impostate (opzionali `WAVECAR_PUBLIC_URL`, `WAVECAR_LAN_URL` per i link) — `backend/notify/telegram.py`, ADR-0106 (WI-131) | token da ambiente |

Nessun webhook; unica API esterna server-side oltre al broker: Telegram [C]. Overpass è chiamato solo dal browser.

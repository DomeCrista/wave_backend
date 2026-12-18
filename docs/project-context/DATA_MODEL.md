# Data Model — SQLite

> Legenda: **[C]** confermato dal codice · **[D]** dedotto · **[V]** da verificare.
> Unico database della telemetria SQLite (default `telemetry.sqlite3` nella root, gitignored). A parte, in sola lettura, le celle
> stradali OSM `osm/roads.sqlite3` (§9).
> Schema corrente: `PRAGMA user_version = 9` (`STORAGE_SCHEMA_VERSION`, `backend/core/storage.py`).
> Modalità: `journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON` [C].

## 1. Convenzioni di persistenza

- **uint64 come TEXT** (boot_id, snapshot_id, tutti i `*_us`, sequence driving):
  ordinamento lossless con `ORDER BY length(x), x`; alcuni campi zero-padded a 20
  cifre (`radio_diagnostics.created`, `driving_sequence_gaps`) [C].
- **Raw immutabile**: `messages.raw_payload`, `driving_packets.payload`;
  tutto il resto è derivato [C].
- **Proiezioni JSON** in TEXT: `driving_events.projection`,
  `driving_analytics.result`, `driving_v2_runs.result`, `physical_trip_operations.*`,
  `physical_trip_previews.plan_json` [C].
- Tempi wall-clock in ms (`received_at_ms`, `created_at_ms`), tempi device in
  uptime monotono (`uptime_ms`, `*_us`) [C].

## 2. Diagramma relazioni (principale)

```mermaid
erDiagram
  messages ||--o{ measurements : message_id
  messages ||--o{ dbc_samples : message_id
  dbc_signal_definitions ||--o{ dbc_samples : definition_id
  messages ||--o| driving_trip_observations : message_id
  messages ||--o{ can_snapshot_parts_v5 : message_id
  can_snapshots_v5 ||--o{ can_snapshot_parts_v5 : "device,boot,snapshot"
  can_snapshot_parts_v5 ||--o{ can_snapshot_frames_v5 : "device,boot,snapshot,part"
  trip_stats ||--o{ radio_diagnostics : "device,boot,trip"
  driving_packets ||--|| driving_evidence : packet_id
  driving_events ||--|| driving_event_feed : event_pk
  driving_events ||--o{ driving_event_changes : event_pk
  physical_trips ||--o{ physical_trip_segments : trip_id
  physical_trips ||--o| physical_trip_management : trip_id
  physical_trips ||--o{ driving_analytics : trip_id
  physical_trips ||--o{ driving_v2_runs : trip_id
  physical_trips ||--o{ driving_fuel_references : trip_id
  physical_trips ||--o{ driving_jobs : trip_id
  physical_trips ||--o{ physical_trip_merges : "source/target"
  physical_trip_operations ||--o{ physical_trip_previews : operation_id
```

Le associazioni **evento ↔ viaggio fisico** e **osservazione ↔ segmento** non
sono FK: sono calcolate per sovrapposizione di intervalli sullo stesso
`(device_id, boot_id)` [C].

## 3. Tabelle

### 3.1 Telemetria core (schema 0–2)

| Tabella | Chiave | Campi principali | Note |
|---|---|---|---|
| `messages` | `id` | device_id, boot_id(TEXT), trip_number, sequence_number, uptime_ms, utc_timestamp_ms (NULL se UTC invalido), firmware_version, dbc_sha256 (dichiarato), decoder_dbc_sha256 (usato dal server), raw_payload BLOB, received_at_ms | UNIQUE `idx_messages_trip_sequence(device_id,boot_id,trip_number,sequence_number)` |
| `measurements` | (message_id, signal_id) | value, quality, source, age_ms | 5 segnali semantici; FK cascade |
| `dbc_signal_definitions` | `id` | can_id, signal_name, unit; UNIQUE(can_id,signal_name,unit) | dizionario (ADR-0027); can_id esteso con bit `0x80000000` |
| `dbc_samples` | (message_id, definition_id) | value, quality, age_ms | WITHOUT ROWID |
| `dbc_measurements` | **VIEW** | join samples+definitions | INSERT tramite trigger `INSTEAD OF` `insert_dbc_measurement` |
| `devices` | device_id | last_message_id, last_boot_id, last_sequence_number, last_seen_ms | una riga per device |
| `trip_metadata` | (device_id, boot_id, trip_number) | name | rename trip legacy (max 80) |
| `trip_number_counters` | device_id | next_trip_number | numerazione trip legacy |
| `trip_stats` | (device_id, boot_id, trip_number) | started/ended_at_ms (ricezione), message_count, first/last_sequence | mantenuta dal trigger `insert_trip_stats` AFTER INSERT ON messages |

Indici: `idx_messages_device_id`, `idx_messages_replay`, `idx_messages_time`,
`idx_messages_trip_time`, `idx_devices_seen`, `idx_trip_stats_end` [C].

### 3.2 Radio legacy (schema 4) — `radio_storage.py`

`radio_diagnostics` PK (device_id, boot_id, diagnostic_id) WITHOUT ROWID;
FK (device,boot,trip) → `trip_stats` ON DELETE CASCADE; `created` uptime
zero-padded. Ingest rifiutato (`unknown_trip`, 409) se il boot non ha ancora telemetria [C].

### 3.3 CAN v5 (additivo) — `can_v5.py`

| Tabella | Chiave | Note |
|---|---|---|
| `can_snapshots_v5` | (device, boot, snapshot) | trip, part_count, frame_count, metadata = sha256 di header/health |
| `can_snapshot_parts_v5` | (device, boot, snapshot, part) | digest frame canonico, message_id → messages (cascade) |
| `can_snapshot_frames_v5` | (device, boot, snapshot, extended, can_id) | rtr, dlc, data, last_seen (uptime) |

Regole [C]: metadati in conflitto → errore; parte duplicata con digest
diverso → errore; stessa chiave CAN in parti diverse → errore; ultima parte deve
completare la cardinalità.

### 3.4 Driving (schema 6) — `driving_storage.migrate`

| Tabella | Scopo |
|---|---|
| `driving_packets` | pacchetti `DrivingEventBatch` immutabili; `identity` UNIQUE; UNIQUE(device,boot,batch_sequence) |
| `driving_evidence` | contesto e source frame JSON per pacchetto |
| `driving_diagnostics` | invalid/duplicate/conflict; UNIQUE(kind,digest); purge `duplicate` dopo 30 gg |
| `driving_events` | proiezione evento riassemblato; UNIQUE(device,boot,session,event_id); colonne indicizzabili + `projection` JSON |
| `driving_streams` / `driving_sequence_gaps` | primo/ultimo `batch_sequence` e intervalli non osservati |
| `driving_ingest_stats` | contatori per device (accepted/duplicate/invalid/conflict, ms elaborazione) |
| `driving_trip_observations` | proiezione per-messaggio: acquired_us, utc_us, speed, rpm, wheel_m, lat/lon, gps_acquired_us (FK messages cascade) |
| `physical_trips` | viaggio fisico: state, capture_status, name, boundary_version |
| `physical_trip_segments` | (trip_id, device, boot, start_us, end_us, origin automatic/manual, legacy_trip_number); UNIQUE(device,boot,start_us) |
| `physical_trip_merges` | source→target (merge legacy/preview) |
| `driving_analytics` | risultato score v1 per (trip_id, score_version) |
| `driving_jobs` | coda job analytics persistita (queued/running/done/failed) |
| `driving_fuel_references` | riferimenti carburante esterni (es. MyPeugeot) |
| `driving_models` | configurazioni score versionate (immutabili per versione) |

### 3.5 Driving v2 (schema 7) — `driving_events_v2.migrate`

| Tabella | Scopo |
|---|---|
| `driving_v2_runs` | risultati calcolo per trip con `input_sha256`; si tengono le ultime `RUNS_KEPT`=2 per viaggio (`prune_runs`, dopo ogni calcolo e all'avvio se in eccesso): i lettori usano solo l'ultima |
| `driving_event_feed` | metadati ricezione per evento (first/last received, first_packet_id, change_seq) |
| `driving_event_changes` | log monotono delle modifiche (cursore `changes?after=`) |

### 3.7 Manovre Driving v3 (schema 9) — `driving_v3_storage.migrate`

Pacchetti grezzi immutabili + proiezione ricostruibile. uint64 sempre come stringa. Nessun DELETE tranne i diagnostici `duplicate` oltre la retention.

| Tabella | Scopo |
|---|---|
| `maneuver_packets` | ogni `DrivingPacket` valido (`kind` maneuver/trace/health, `maneuver_id`, `chunk_index`); `identity` UNIQUE; UNIQUE(device,boot,`packet_sequence`) |
| `maneuvers` | proiezione per manovra (UNIQUE device,boot,maneuver_id): tipo, severità, flag, `start_key`/`end_key` (uint64 a 20 cifre per ordine/intervalli), JSON `projection` con stato traccia |
| `maneuver_configs` | configurazione detector completa per `(device, config_hash)`, da Health |
| `maneuver_health` | Health ricevuti (JSON), UNIQUE(device,boot,packet_sequence) |
| `maneuver_diagnostics` | payload rifiutati/duplicati/conflitti, UNIQUE(kind,digest) |
| `maneuver_streams`, `maneuver_sequence_gaps` | continuità di `packet_sequence` per boot (gap = valori non osservati, non perdita provata) |

Contatori in `driving_ingest_stats` con prefisso `v3_`. Indice `maneuver_time(device,boot,start_key)` per i viaggi fisici.

### 3.9 Snapshot CAN parziali (WI-129) [C]

`TelemetryEnvelopeV5.can_snapshot_mode` (tag 28): `FULL` = tutti gli ID osservati (`snapshot_frame_count == store_health.stored_ids`); `PARTIAL` = solo gli ID sempre inviati (`backend/ingest/can_policy.py`, 26) più quelli cambiati (`snapshot_frame_count <= stored_ids`). Nessuna tabella nuova: `can_snapshot_frames_v5` contiene i frame inviati; lo stato corrente per ID si ricava dalla proiezione `live_projection` (ultimo frame per ID del trip).

### 3.7ter Assistente Gemini (additivo) — `gemini.py`, `ai_insights.py` [C]

| Tabella | Contenuto |
|---|---|
| `gemini_usage` | `(day, model)` giorno **Pacifico**: chiamate fatte, ultima chiamata, `exhausted` (quota 429 per oggi); tetto all'80 % delle richieste giornaliere |
| `gemini_disabled` | modelli non più usabili (404) con motivo |
| `gemini_calls` | una riga per chiamata reale a Google: `at_ms`, `model`, `outcome` (`ok`, `rejected` o il tipo di errore), `latency_ms`, `input_tokens`/`output_tokens` (vuoti se non dichiarati), `detail`; 35 giorni; additiva, creata anche su DB esistenti (ADR-0117) |
| `ai_preferences` | scelte della pagina `/assistant`: `key` (`model`, `thinking`) → `value`; creata all'avvio |
| `ai_insights` | testi generati (`kind` = `trip_report` o `week_report`, ADR-0124), unici per `(kind, subject, input_hash)`: gli stessi dati non costano mai una seconda chiamata; ultime 200 righe |

### 3.7bis Digest dei viaggi (additivo, `user_version` invariato) — `trip_digest.py` [C]

> **`trip_overviews`** (2026-12-02, WI-175, ADR-0160; `backend/trips/overview_store.py`, creata solo se manca, `user_version` invariato): panoramica del viaggio `COMPLETED` salvata per non rileggere il grezzo. `trip_id` (PK), `device_id`, `boundary_version`, `calc_version` (`OVERVIEW_VERSION` + `signals.versions()`), `built_at_ms`, `payload` (JSON zlib). Vale se confini e versione combaciano e il numero di manovre è lo stesso del DB; proiezione ricalcolabile, scritta con `neutral_write` (non svuota la cache dei viaggi), mai per viaggi in corso o parziali [C]. Dimensione sui dati reali **[V]**. Dal 1.50.0 il payload contiene anche `signals.charts.series` (serie della scheda Grafici, 150–250 KB per viaggio prima della compressione, GUI-100, ADR-0162): la nuova versione degli accumulatori fa ricalcolare panoramiche e riassunti dal backfill.

| Tabella | Contenuto |
|---|---|
| `trip_digests` | (`schema_version` **4** dal 2026-11-26: `brake` (uso dei freni, WI-151) e `brake_points` (posizioni delle frenate forti, 4 decimali, max 40, tolte dal digest pubblico), ADR-0142; il 3 dal 2026-11-12: `eco`, `ambient_c` e `route` (coordinate ~1 km, ADR-0110); il 2 era il punteggio 1.1.0; i digest vecchi si ricostruiscono. `user_style` si rilegge dalla tabella delle valutazioni a ogni lettura) cache ricalcolabile del riassunto compatto di un viaggio fisico: `trip_id` (PK), `device_id`, `boundary_version` (si ricalcola se il viaggio cambia), `schema_version`, `built_at_ms`, `digest` JSON |

### 3.8 Notifiche (additivo, `user_version` invariato) — `notifications.py` [C]

| Tabella | Contenuto |
|---|---|
| `notification_rules` | regola: nome, `metric`, `operator` (`>`,`>=`,`<`,`<=`), `threshold`, `severity` (info/warning/critical), `device_id` (NULL = tutti), `cooldown_s` (0 = una volta per superamento), `enabled`; max 100 |
| `notification_rule_state` | (rule, device) → `active`, `last_fired_ms`: sopravvive al riavvio, evita notifiche doppie |
| `notification_rules.telegram` | colonna aggiunta da WI-131 (`ALTER TABLE` solo se manca, default 0): inoltro su Telegram |
| `notification_settings` | impostazioni per evento di sistema (`system_events.py`): `kind`, `enabled`, `in_app`, `telegram`, `params` JSON; senza riga valgono i default (tutto acceso) |
| `notification_settings.push`, `notification_rules.push` | colonne aggiunte da WI-145 (`ALTER TABLE` solo se mancano): invio sul telefono; default 1 per gli eventi di sistema, 0 per le regole |
| `push_subscriptions` | telefoni iscritti alle push (WI-145): `endpoint` (UNIQUE, solo servizi push dei produttori), `p256dh`, `auth`, `origin`, `label`, `created_at_ms`, `last_ok_ms`, `last_error`, `failures`; righe tolte su 404/410 o dopo 10 errori |
| `auth_users` | utenti dell'interfaccia Next (WI-146, ADR-0132; tabella creata da `AuthService` se manca, `user_version` invariato): `username` UNIQUE NOCASE, `first_name`, `last_name`, `email`, `role` (`admin`/`user`), `password_hash` (`pbkdf2_sha256$iter$sale$hash`), `created_at_ms`, `updated_at_ms`, `password_changed_at_ms`, `last_login_at_ms`. Si crea solo da riga di comando (`python -m backend.web.auth`) |
| `auth_sessions` | sessioni: `token_hash` (SHA-256 del token del cookie; il token non è salvato), `user_id`, `remember`, `created_at_ms`, `last_seen_ms`, `expires_at_ms` (30 giorni con «ricordami», 12 h senza; scorre, aggiornata al massimo una volta l'ora), `user_agent` (≤ 300). Scadute cancellate a ogni login; max 20 per utente |
| `share_links` | link condivisi (WI-149, ADR-0140; creata da `ShareService` se manca, `user_version` invariato): `token_hash` UNIQUE (SHA-256), `kind` (`trip`/`live`), `device_id`, `trip_id`, `created_by`, `created_at_ms`, `expires_at_ms`, `closed_at_ms` + `closed_reason` (`ended`, `expired`, `revoked`, `removed`: definitiva), `opens`, `last_open_ms`; righe chiuse tolte dopo 30 giorni |
| `achievement_rules` | coppe personali (WI-161, ADR-0147; creata da `AchievementService` se manca, `user_version` invariato): nome, nota, livello, condizioni JSON, `enabled`, date; le coppe vinte non si salvano (calcolate dai `trip_digests`) |
| `geofences`, `geofence_state`, `geofence_events` | zone (WI-150, ADR-0141; create da `GeofenceService` se mancano, `user_version` invariato): cerchio e interruttori; stato per zona e dispositivo (`inside`, `since_ms`, `known` = 0 se registrato in silenzio); passaggi `enter`/`exit` con posizione e `stay_ms`, ultimi 1000 |
| `engine_health_state`, `engine_health_events`, `engine_health_faults` | spia motore e guasti (WI-165, ADR-0151; create da `EngineHealthService` se mancano, `user_version` invariato): stato per dispositivo (`mil`, `service` = `off`/`on`/`blink` con `since_ms`; `checked_ms` = ultimo controllo a motore avviato, scritto al massimo ogni 10 min); cronologia `lamp_on`/`lamp_blink`/`lamp_off`/`fault` con km e posizione, ultimi 500; codici visti (`code` `U1213-81`, `raw`, `first_ms`, `last_ms`, `count`, `notified`), ultimi 200 |
| `push_state` | `vapid_private` (chiave VAPID generata al primo uso, se non c'è `WAVECAR_VAPID_PRIVATE_KEY`) |
| `notified_events` | dedup `(kind, event_key)`: ogni evento di sistema parte una sola volta, anche se un viaggio viene ricalcolato; `delivery_id` del messaggio Telegram |
| `system_event_state` | stato del monitor (`trips_baseline`: al primo avvio i viaggi esistenti sono storia, non notizie) |
| `trip_favorites` | viaggi con la stella (ADR-0120): `trip_id` (PK, FK `physical_trips`), `created_at_ms`; un elenco unico per il sito, additiva e creata anche su DB esistenti |
| `system_samples` | un campione al minuto della salute del backend (ADR-0123): `at_ms` (PK), `process_start_ms`, `db_bytes`, `wal_bytes`, `disk_free_bytes`, `disk_total_bytes`, `rss_bytes`, `load1`, `messages_total`, `last_seen_ms`, `mqtt_*`, `queue_*`, `lag_ms`, `storage_errors`, `outbox_*`; 14 giorni, additiva, creata anche su DB esistenti |
| `trip_titles` | titolo dinamico del viaggio scritto dall'assistente (ADR-0111): `trip_id` (PK, FK `physical_trips`), `title`, `source` (`auto` senza modello, `ai`), `created_at_ms`; il nome dell'utente in `physical_trips.name` vince sempre. Tabella additiva creata all'avvio |
| `notification_deliveries` | outbox Telegram (`notification_outbox.py`): `kind`, `text`, `sent_text`, `buttons` (JSON della tastiera inline, additiva dal 2026-11-12, rimandata a ogni modifica del testo), `status` (pending/sent/failed), `attempts`, `next_attempt_ms`, `telegram_message_id`, `last_error`; max 200 in attesa, ultime 500 righe |
| `notifications` | cronologia con snapshot di nome/messaggio/valore/soglia, `read_at_ms`; ultime 500 (taglio automatico) |

Create all'avvio solo se mancano (database già pronto aperto senza scritture).

### 3.9 Rifornimenti e prezzi (additivo, `user_version` invariato) — `refuels.py`, `fuel_prices.py` [C]
| Tabella | Scopo |
|---|---|
| `fuel_refuels` | rifornimento rilevato o inserito a mano: `occurred_ms`, `level_before_l`/`level_after_l`, `litres`, posizione, distributore, `price_eur_l` + `price_source` (`mimit`/`manual`), `origin`, `confidence`, `status` (`auto`/`confirmed`/`dismissed`), `locked`; unico per ciclo e istante (`device,boot,trip_number,occurred_ms`: più rifornimenti nello stesso ciclo) |
| `fuel_stations` | impianti MIMIT con prezzo (id, marchio, nome, indirizzo, coordinate) |
| `fuel_prices` | prezzi per `(impianto, carburante, is_self, communicated_ms)`: solo i cambi; 120 giorni più l'ultimo di ogni serie |
| `cost_state` | chiave/valore: impostazioni, cursore e stato per dispositivo della scansione, ultimo import |

Create all'avvio solo se mancano.

### 3.10 Manutenzione (additivo, `user_version` invariato) — `maintenance.py` [C]
| Tabella | Scopo |
|---|---|
| `maintenance_items` | voce per dispositivo: `code` (predefinita) o libera, `part` (componente 3D), `kind` `service`/`fixed`, `interval_km`, `interval_months`, `first_months` + `from_registration`, base `baseline_km`/`baseline_ms`, `children` (JSON), `enabled` |
| `maintenance_log` | intervento o spesa: `item_id?`, `title`, `kind`, `occurred_ms`, `km?`, `cost?`, `group_id` (tagliando e voci figlie), `status` `active`/`voided` (mai DELETE) |
| `maintenance_attachments` | metadati: `log_id`, `filename`, `mime`, `size`, `sha256`, `stored_name` (hash del contenuto + estensione), `status` |
| `tyre_calibrations` | tarature delle gomme (WI-166, sperimentale): `device_id`, `created_at_ms`, `odometer_km?`, `note`; solo inserimenti, la più recente vale [C] |
| `maintenance_state` | chiave/valore: impostazioni (avvisi, immatricolazione, lettura km manuale, notifiche) |

I file stanno in `attachments/` accanto al database (in Docker `/data/attachments`). Chiave di deduplica delle notifiche: `notified_events` kind `maintenance_due`. Create all'avvio solo se mancano.

### 3.6 Storico viaggi (schema 8) — `trip_history.migrate`

| Tabella | Scopo |
|---|---|
| `physical_trip_management` | revision, status (`active/archived/removed`, CHECK), notes |
| `trip_driving_style` | PK trip_id, device_id, style (`calm/normal/sporty`/NULL), note, updated_at_ms; creata senza bump di `user_version` (`trip_history.migrate`); non segue merge/split |
| `physical_trip_operations` | audit append-only: kind, before_json, after_json, undo_of, detail (`trip_ids`) |
| `physical_trip_previews` | token, scadenza, fingerprint sorgente, piano, operation_id applicato; purge dopo 24 h |

## 4. Migrazioni

`TelemetryStorage._initialize_schema` [C]:

1. `user_version > 9` → errore. `== 9` → solo `validate_schema` driving, history e manovre.
2. Altrimenti: `integrity_check` + `foreign_key_check`; se esiste `messages`
   crea backup con Backup API nella stessa cartella. Prefisso per versione:
   0→`.pre-wi040-`, 1→`.pre-wi042-`, 3→`.pre-wi062-`, 5→`.pre-wi115-`,
   6/7→`.pre-wi118-`, 8→`.pre-wi122-`, altri (2,4)→`.pre-wi040-` (fallback del codice).
3. `foreign_keys=OFF`, `BEGIN IMMEDIATE`, step condizionali:
   `version==0` schema base/trip_number · `<2` storage query (dizionario DBC, trip_stats, indici) ·
   `<4` radio · sempre `can_v5.initialize` (IF NOT EXISTS) · `<6` driving · `<7` events v2 · `<8` history · `<9` manovre v3.
4. Validazione, integrità, `user_version=9`, commit; rollback in caso di errore.

Le migrazioni sono **additive**; rollback = ripristino del file di backup [C].
I backup `telemetry.sqlite3.pre-wi*` restano nella root e sono gitignored.

## 5. Flussi di scrittura

| Scrittore | Tabelle | Transazione |
|---|---|---|
| `storage.ingest` | messages, measurements, dbc_measurements(view), devices, trip_number_counters, can_* | una transazione per publish (`with self.connection`) |
| `EventReassemblyService.ingest` | driving_packets, evidence, streams, gaps, events, feed, changes, stats, diagnostics | una per pacchetto |
| `ManeuverService.ingest` | maneuver_packets, maneuvers (riassemblaggio), maneuver_health/configs, streams, gaps, diagnostics, stats | una per pacchetto |
| `DrivingAnalyticsService` | driving_trip_observations (batch 250), physical_trips/segments, driving_v2_runs/analytics, jobs | piccole transazioni, lock rilasciato tra batch |
| `TripHistoryService.preview/apply` | previews, trips, segments, management, merges, operations, jobs, event_changes, fuel_refs | `BEGIN IMMEDIATE` esplicito |
| `rename_trip` | trip_metadata | singola |
| `radio_storage.ingest` | radio_diagnostics | singola |

`TelemetryStorage.delete_trip` esiste ma **non è più esposto via HTTP** (410) [C].

## 6. Flussi di lettura principali

| Lettore | Fonte |
|---|---|
| Live `/devices/{id}/live` | trip_stats (ultimo trip), messages, measurements, dbc_measurements, current_trip (dbc_samples + raw), v5 frames |
| Legacy archivio (`/debug`) | trip_stats+trip_metadata, messages, track da raw_payload |
| Driving feed | driving_events + driving_event_feed/changes + physical_trip_segments |
| Storico `/driving/trips` | physical_trips + management + segments + **stats ricalcolate on-the-fly** da driving_trip_observations/messages/driving_events |
| Replay | driving_trip_observations, measurements, driving_packets |

## 7. Caching

- `IngestionService._decoded_cache`: LRU 64 risultati di decodifica per raw ≤ 4096 byte (mai le decisioni accepted/duplicate) [C].
- `CurrentTripProjection.cache`: LRU 32 trip legacy [C].
- `label_config._last_good`: ultima configurazione label valida [C].
- `DeviceVisibility.last_good`: ultima lista nascosti valida [C].
- Nessuna cache HTTP lato server; statici serviti con `Cache-Control: no-cache` [C].

## 8. Modelli/DTO

- Protobuf: `proto/telemetry.proto` (`TelemetryEnvelope`, `V4`, `V5`),
  `mobile_network.proto`, `device_health.proto` (`TelemetryEnvelopeV5.device_health`, tag 27, schema 1: ESP32 + SIM7670G; nessuna tabella dedicata, il raw resta la fonte e `device_health` è proiettato da `backend/ingest/device_health.py`) [C], `radio_diagnostics.proto`, `driving_events.proto`
  (sorgente esterna `wave_firmware/proto/driving_events.proto`, sha in `proto/driving-source.json`).
- DTO Python: dataclass `DecodedDbcMeasurement`, `DbcFrameDiagnostic`,
  `DbcDecodeResult`, `IngestionOutcome`, `ScoreConfiguration`; per il resto dict JSON costruiti a mano.

## 9. Celle stradali OSM — `osm/roads.sqlite3` (WI-130)

File separato, gitignored, scritto solo da `tools/osm_extract.py` (sostituzione atomica `*.tmp` → finale) e letto in sola lettura
(`mode=ro`) da `backend/osm_roads.OsmRoads` a ogni richiesta `/osm/roads` [C]. Nessuna migrazione: si ricostruisce dal `.pbf`.

| Tabella | Colonne | Contenuto |
|---|---|---|
| `meta` | `key` PK, `value` JSON | `format` (1), `zoom` (15), `name`, `bbox` [w,s,e,n], `cells` [x0,x1,y0,y1] celle interamente nel riquadro (= copertura), `source` (nome del `.pbf`), `osm_timestamp`, `built_at`, `ways`, `stored_cells` |
| `cells` | `key` PK `15/x/y`, `data` BLOB zlib(JSON) | `{ways:[{id, nodes, pts:[lon,lat,…], tags}], nodes:[{id, lon, lat, kind}]}`, lo stesso formato di `WaveOsmRoads.parse`; una via sta in ogni cella toccata dal suo riquadro; celle senza strade non salvate |

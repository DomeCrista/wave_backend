# Project Overview — WAVE Car Telemetry (Backend + Frontend)

> Ambito: solo **backend Python** e **frontend web**. Firmware ESP32/embedded è
> escluso da questa knowledge base (vedi `docs/hardware/`, `src/`, `lib/`).
> Legenda affidabilità usata in tutta la cartella:
> **[C]** confermato leggendo il codice · **[D]** dedotto dal codice/docs ·
> **[V]** da verificare (non verificabile staticamente).
> Ultima analisi: 2026-11-03, branch `develop`, commit `9cf3142` + modifiche non committate.

## Cosa è

WAVE è una piattaforma di telemetria automotive. Un dispositivo ESP32-S3
installato in auto (Peugeot, DBC PSA AEE2010) legge in modo passivo il bus CAN,
GNSS e stato modem, e pubblica via MQTT payload Protobuf binari. Questo
repository contiene anche il **backend locale** che riceve, valida, decodifica,
persiste e analizza quei dati, e la **GUI web** (basata sul template CoolAdmin)
che li presenta in tempo reale e in archivio.

## Problema che risolve

- Rendere osservabili segnali CAN reali del veicolo (velocità, RPM, carburante,
  cinture, modalità guida, …) senza trasmettere sul bus.
- Conservare dati grezzi **lossless** (protobuf raw) per poter ri-decodificare
  con un DBC diverso senza riflashare il dispositivo [C] (`backend/ingest/dbc_decoder.py`, `TELEMETRY_DBC_PATH`).
- Ricostruire viaggi, eventi di guida (Driving Events) e statistiche
  dichiarando sempre qualità, freschezza, gap e limiti dei dati.

## Funzionalità principali (backend+frontend)

| Area | Descrizione | Stato |
|---|---|---|
| Ingest telemetria | MQTT binario / HTTP HEX, schema v3/v4/v5, dedup atomica | [C] operativo |
| Decodifica DBC lato server | cantools su 20 CAN ID selezionati (v3/v4) o snapshot variabili (v5) | [C] |
| Live dashboard `/` | stato ESP online/offline (2 s), trip corrente, widget, mappa, grafici, catalogo segnali, diagnostica | [C] |
| Driving Events | eventi di guida dal firmware (DrivingEventBatch v1, 23 tipi), riassemblaggio chunk, feed incrementale | [C] |
| Drive Score | v1 euristico (legacy) e v2 **sempre "Non valutabile"** (modello non calibrato) | [C] |
| Storico Viaggi `/trips`, `/trip` | viaggi fisici, ricerca, preferiti, modifiche logiche con preview/apply/undo, replay, export | [C] |
| Carburante stimato | modello utente `user_puretech_warm_v1` (non validato fisicamente) in overview e Live | [C] |
| Debug/Backup `/debug` | vecchia UI completa (archivio/replay legacy, radio) mantenuta come fallback | [C] |
| Radio diagnostics v1 | stream legacy, mantenuto compatibile ma producer firmware OFF | [C]/[D] |
| Autenticazione | **assente**; bind default 127.0.0.1 (servizio di laboratorio) | [C] |

## Stack tecnologico

| Livello | Tecnologia | Versione / fonte |
|---|---|---|
| Backend | Python (stdlib `http.server` ThreadingHTTPServer, `sqlite3`, `threading`) | CI 3.10; locale venv 3.14 [D] (`docs/development/toolchain.md`) |
| Protobuf | `protobuf` 7.36.2, bindings generati in `backend/generated/` | `backend/requirements.txt` |
| DBC | `cantools` 44.1.0 | idem |
| MQTT | `paho-mqtt` 2.1.0 (CallbackAPIVersion.VERSION2) | idem |
| DB | SQLite, WAL, `synchronous=FULL`, schema `user_version=8` | `backend/core/storage.py` |
| Frontend | HTML/CSS/JS vanilla (IIFE, nessun framework/SPA) | — |
| Template UI | CoolAdmin 3.4.0 (Bootstrap 5.3.8, Font Awesome 7.3.1, Chart.js 4.5.1, Poppins) | `gui/cooladmin-upstream/`, `cooladmin/` |
| Build GUI | Node ≥ 22.12, `pug` 3, `sass` 1.x via `gui/wave/build.mjs` | `gui/wave/package.json` |
| Mappe | MapLibre GL 5.6.0 (caricato da unpkg a runtime), stile vettoriale OpenFreeMap Liberty (Live), tile raster OSM (mappe statiche) | `backend/static/live-map.js` |
| Test | `unittest` Python, `node --test` (`*.test.cjs`), script browser Edge/Python | `test/` |
| CI | GitHub Actions `.github/workflows/ci.yml` (job frontend + test/firmware) | — |

## Architettura in breve

```
ESP32 ──MQTT (Protobuf binario)──► MqttSubscriber ─► coda bounded ─► IngestionService
HTTP POST /ingest (HEX) ─────────────────────────────────────────────┘      │
                                                                             ▼
                          decoder.py (validazione v3/v4/v5) + DbcRawDecoder (cantools)
                                                                             │
                                                         TelemetryStorage (SQLite unico)
                                                                             │
             DrivingAnalyticsService (thread) ◄── notify ──┘                 │
                                                                             ▼
             ThreadingHTTPServer (api.py) ── JSON API + file statici ──► Browser (CoolAdmin GUI)
```

Dettaglio: [ARCHITECTURE.md](ARCHITECTURE.md).

## Stato attuale (2026-11-03)

- Ultimi item completati: GUI-031..033, WI-120 (visibilità dispositivi),
  WI-121 (carburante Live). **Modifiche non ancora committate** sul branch
  `develop` (vedi `git status`) [C].
- Secondo `docs/project-status.md`: HTTP sano, **MQTT non connesso** al broker
  configurato (timeout TCP) al 2026-11-02 [V].
- Validazione fisica del detector eventi, dello score e del modello carburante
  **non eseguita** [C] (codice marca tutto `experimental`/`unscorable`).

Dettaglio: PROJECT_STATUS.md.

## Glossario

| Termine | Significato |
|---|---|
| **device_id** | Identità ESP, es. `wc-<mac>`; regex `^[a-z0-9][a-z0-9._-]{2,31}$` [C] |
| **boot_id** | uint64 generato a ogni avvio firmware; conservato come TEXT per losslessness [C] |
| **trip_number (legacy)** | Numerazione locale per device: un nuovo `boot_id` apre un nuovo trip (ADR-0029). Usato da Live e Debug |
| **Viaggio fisico** (`physical_trips`) | Viaggio ricostruito da sessionizzazione (quadro spento o sosta ≥15 min) o modificato manualmente; usato da Storico/Driving |
| **Segmento** | Intervallo `[start_us,end_us]` di un boot assegnato a un viaggio fisico |
| **Envelope / publish** | Un messaggio `TelemetryEnvelope` (v3/v4/v5) = una riga `messages` |
| **v3 / v4 / v5** | Versioni contratto: v3 = 20 frame raw; v4 = + rete mobile/batteria; v5 = snapshot CAN multipart variabile |
| **Snapshot v5** | Insieme di frame CAN spezzato in `part_count` parti, riassemblato in SQLite |
| **Semantic measurement** | 5 segnali "verificati" (RPM, velocità, throttle, marcia, pedale) da `config/telemetry-signals.csv` |
| **DBC measurement** | Valore fisico per (can_id, signal_name) decodificato col DBC del server |
| **quality** | 0 non osservato, 1 valido, 2 stale (età ≥2000 ms), 3 fuori range [C] |
| **DrivingEventBatch** | Protobuf eventi di guida dal firmware, QoS0, max 1100 byte, a chunk |
| **Detector / profile** | Versione algoritmo firmware (1,2) e profilo segnali `psa-d281a178-openleo-v1` |
| **analytics_usable** | Evento riassemblato, coerente, revisione 2, senza reason critiche |
| **Drive Score v2** | Struttura a dimensioni, sempre `unscorable` ("Non valutabile") |
| **Preview token** | Token 48 hex per applicare un'operazione su viaggio (valido 600 s) |
| **etag / version viaggio** | `"<boundary_version>:<management.revision>"`, usato per concorrenza ottimistica |
| **Debug/Backup** | UI legacy `/debug` (`backend/static/index.html` + `app.js`) |
| **CoolAdmin** | Template admin obbligatorio per la GUI (ADR-0049) |
| **WI-NNN / GUI-NNN / ADR-NNNN** | Work item backend/firmware, work item GUI, decisione architetturale |

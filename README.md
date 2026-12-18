# WAVE — car telemetry backend & web app

**WAVE turns the raw CAN bus of a car into a live cockpit, a trip diary and a driving coach.**
An ESP32-S3 sits passively on the vehicle's CAN bus, adds GNSS and LTE, and publishes compact
Protobuf snapshots over MQTT. This repository is everything that happens *after* the car:
ingestion, lossless storage, decoding, trip reconstruction, analytics, notifications and a
mobile-first web app with a 3D scene of the car on the road.

> Companion project: **[wave_firmware](https://github.com/DomeCrista/wave_firmware)** — the ESP32-S3 firmware, hardware list and wiring.
>
> The UI and most internal documentation are in Italian (the project was built for a Peugeot 208 on a PSA "AEE2010" CAN network).
> Every screenshot below is generated from **synthetic demo data** (see [Try it without a car](#try-it-without-a-car)) — no real trips, locations or vehicle identifiers are included in this repository. The 3D car and city models seen in them are not redistributed (see [3D assets](#3d-assets-are-not-included)).

<p align="center">
  <img src="docs/screenshots/desktop-live.png" alt="Live cockpit on desktop" width="78%">
  <img src="docs/screenshots/mobile-live.png" alt="Live cockpit on mobile" width="20%">
</p>

---

## Highlights

| | |
|---|---|
| **Passive by design** | The device only listens to the CAN bus: nothing is ever transmitted to the vehicle. |
| **Lossless, raw-first storage** | Every Protobuf payload is stored untouched. Signals, trips, scores and statistics are *projections* that can be recomputed with a different DBC, without re-flashing anything. |
| **Single-process backend** | One Python process hosts the HTTP server, the MQTT client, the ingest worker, the analytics worker and SQLite. No queue, no cache server, no ORM. |
| **Real-time + history** | Server-sent events for the live cockpit, a 3D replay of any past trip, charts, calendar, heat map, usual routes, critical spots. |
| **Driving coach** | Manoeuvre detection (braking, acceleration, steering, jerk) comes from the firmware; the backend adds trip digests, trophies, coaching and comparisons with *your own* baseline. |
| **Costs & maintenance** | Fuel use estimated from engine signals, refuel detection, price import, month forecast, service schedule with a 3D view. |
| **Notifications** | Telegram (topics) and Web Push, geofence zones, rules, trip-end reports. |
| **Assistant (optional)** | Gemini writes trip comments and answers questions about your data; the *numbers* are always computed by the backend, the model only plans the query. |
| **Observable** | Prometheus metrics + provisioned Grafana dashboards and alerts. |

---

## Screenshots

### Desktop

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/desktop-home.png" alt="Home"><br><sub><b>Home</b> — car status, fuel, parking, next service, last trip, system health</sub></td>
    <td width="50%"><img src="docs/screenshots/desktop-replay.png" alt="Trip replay"><br><sub><b>Replay</b> — the trip replayed as a 3D scene: gauges, pedals, steering, weather and lights</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/desktop-trip.png" alt="Trip summary"><br><sub><b>Trip summary</b> — route, distance, speed, fuel, manoeuvres</sub></td>
    <td><img src="docs/screenshots/desktop-charts.png" alt="Trip charts"><br><sub><b>Trip charts</b> — speed, RPM, gear, pedals, consumption over time or distance</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/desktop-trips.png" alt="Trips list"><br><sub><b>Trips</b> — search, favourites, per-trip trophies</sub></td>
    <td><img src="docs/screenshots/desktop-calendar.png" alt="Calendar"><br><sub><b>Calendar</b> — the year in squares, plus "when do you drive" by weekday and hour</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/desktop-trophies.png" alt="Trophies"><br><sub><b>Trophies</b> — 32 cups earned from trips (early bird, marathon, smooth coasting, …)</sub></td>
  </tr>
</table>

### Mobile (installable PWA)

<table>
  <tr>
    <td width="20%"><img src="docs/screenshots/mobile-home.png" alt="Home"></td>
    <td width="20%"><img src="docs/screenshots/mobile-live.png" alt="Live"></td>
    <td width="20%"><img src="docs/screenshots/mobile-replay.png" alt="Replay"></td>
    <td width="20%"><img src="docs/screenshots/mobile-trip.png" alt="Trip"></td>
    <td width="20%"><img src="docs/screenshots/mobile-charts.png" alt="Charts"></td>
  </tr>
  <tr>
    <td align="center"><sub>Home</sub></td>
    <td align="center"><sub>Live</sub></td>
    <td align="center"><sub>Replay</sub></td>
    <td align="center"><sub>Trip</sub></td>
    <td align="center"><sub>Charts</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/mobile-trips.png" alt="Trips"></td>
    <td><img src="docs/screenshots/mobile-trophies.png" alt="Trophies"></td>
    <td colspan="3"></td>
  </tr>
  <tr>
    <td align="center"><sub>Trips</sub></td>
    <td align="center"><sub>Trophies</sub></td>
    <td colspan="3"></td>
  </tr>
</table>

---

## Architecture

### The whole system

```mermaid
flowchart LR
  subgraph CAR["Vehicle"]
    CAN[(CAN bus<br/>500 kbit/s)]
    ESP["ESP32-S3<br/>MCP2515 · GNSS · LTE modem<br/>passive, receive-only"]
    CAN --> ESP
  end

  ESP -- "Protobuf snapshots<br/>MQTT (TLS) QoS 0/1" --> BRK[(MQTT broker)]

  subgraph SRV["Backend — one Python process"]
    direction TB
    MQ["MQTT subscriber<br/>bounded queues"]
    ING["Ingestion service<br/>validate · dedupe · decode (DBC)"]
    DB[("SQLite · WAL<br/>raw payloads + projections")]
    AN["Analytics worker<br/>trips · digests · score"]
    NOT["Notifications<br/>Telegram · Web Push · geofence"]
    API["HTTP API + SSE<br/>auth · static GUI"]
    MQ --> ING --> DB
    ING -. notify .-> AN --> DB
    DB --> API
    AN --> NOT
  end

  BRK --> MQ
  HTTP["POST /ingest (HEX)"] --> ING
  API --> WEB["Web app<br/>desktop + mobile PWA"]
  NOT --> PHONE["Phone"]
  API -. "/metrics" .-> PROM["Prometheus → Grafana"]
  AN -. optional .-> LLM["Gemini API"]
```

### Inside the backend

| Package (`backend/`) | Responsibility |
|---|---|
| `main.py` | CLI, wiring, worker start-up and orderly shutdown |
| `core/` | SQLite storage and migrations, configuration, response cache, paths |
| `ingest/` | MQTT subscriber/adapter, Protobuf validation (wire v3/v4/v5), DBC decoder, CAN snapshot reassembly, signal policy, battery/mobile-network sections |
| `live/` | Server-sent-events bus, live projection, current-trip summary, app API |
| `driving/` | Manoeuvre packets from the firmware, trip sessionisation, score, brake usage, hotspots, coaching |
| `trips/` | Trip history (edit with preview/apply/undo), overview, replay, digests, usual routes, heat map, trophies, calendar, share links |
| `costs/` | Fuel costs, refuel detection, price import, month forecast, maintenance |
| `notify/` | Notification rules and outbox, Telegram bot, Web Push, geofence zones |
| `assistant/` | Trip comments, "ask your data", weekly summary, weather |
| `system/` | Health, status page, Prometheus collectors |
| `maps/` | Tile proxy and cache, vector-map proxy, road cells from OpenStreetMap |
| `web/` | Threaded HTTP server, routing, authentication (sessions, rate limiting) |
| `generated/` | Protobuf bindings (generated, never edited by hand) |

### Telemetry path

```mermaid
sequenceDiagram
  participant E as ESP32-S3
  participant B as MQTT broker
  participant S as Subscriber thread
  participant I as Ingest thread
  participant D as SQLite
  participant A as Analytics worker
  participant W as Web app
  E->>B: TelemetryEnvelope (raw CAN frames + GNSS)
  B->>S: message
  S->>I: bounded queue (drops are counted, never blocking)
  I->>I: validate schema · reject unknown fields · DBC decode
  I->>D: atomic insert: raw payload + signals (duplicate = no-op)
  I-->>A: notify(device)
  A->>D: sessionise trips · digests · trophies
  I-->>W: SSE snapshot (coalesced, 4 Hz)
```

### Design decisions worth reading

* **Raw-first.** `messages.raw_payload` is immutable; everything else is derived and recomputable. Trip edits (merge, split, rename) never touch acquired data and are fully undoable.
* **Bounded everything.** HTTP bodies, MQTT payloads, queues, pagination, caches, job counts and trace points all have explicit limits, with counters for what was dropped.
* **Versioned migrations with backup.** `PRAGMA user_version` + a consistent backup (SQLite backup API, integrity-checked) before each migration.
* **Lossless 64-bit values.** Boot IDs and microsecond clocks are stored as text and compared by length then value; the frontend uses `BigInt`.
* **Optimistic concurrency.** Trip edits carry an `etag` and a preview token that is re-verified inside `BEGIN IMMEDIATE`.
* **Passive CAN, honest data.** Every value carries quality (valid / stale / out of range / not observed); the UI says "not available" rather than guessing.
* **The model never does arithmetic.** The assistant turns a question into a query plan; costs, averages and comparisons are computed by the backend.
* **More than 150 architecture decision records** in [`docs/adr/`](docs/adr/README.md) document why things are the way they are.

### Frontend

Plain HTML/CSS/JavaScript (no SPA framework) built from Pug + SCSS by `gui/wave/build.mjs`, on top of the CoolAdmin template.
Maps use Leaflet and MapLibre GL; the car, the road, the buildings and the weather are rendered with a small WebGL layer
(the car model, a city model and a day/night sky). The mobile interface is an installable PWA with a service worker and push.

---

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3.13, `http.server` (threaded), `sqlite3` (WAL), `paho-mqtt`, `protobuf`, `cantools`, `cryptography` (Web Push), `google-genai` (optional) |
| Contracts | Protocol Buffers (`proto/`), versioned wire formats v3 → v5, golden test vectors |
| Data | SQLite, schema migrated automatically with backups |
| Frontend | Vanilla JS, Pug, SCSS, Leaflet, MapLibre GL, Chart.js, WebGL |
| Operations | Docker, Prometheus, Grafana (dashboards and alerts generated from code), GitHub Actions |
| Tests | `unittest` (~1,150 tests), `node --test` (~550 tests) |

---

## Try it without a car

You can run the whole stack on synthetic data. Requirements: Python 3.13+ (Node only if you want to rebuild the GUI).

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r backend/requirements.txt

# 1. create a demo database: 12 invented trips around a city centre
.venv\Scripts\python tools/demo_seed.py --database demo.sqlite3

# 2. create a user for the web app
.venv\Scripts\python -m backend.web.auth --database demo.sqlite3 add-user --username demo --role admin

# 3. start the backend
.venv\Scripts\python -m backend.main --database demo.sqlite3 --host 127.0.0.1 --port 8080
```

Open <http://127.0.0.1:8080/next/login>. (On Linux/macOS use `.venv/bin/python`.)

To see a car *on the road right now*, stream a synthetic trip in real time into the running backend:

```powershell
.venv\Scripts\python tools/demo_seed.py --live http://127.0.0.1:8080/ingest
```

The pages build their trip summaries lazily, so give the history pages a few seconds the first time you open them.
`tools/capture_screenshots.cjs` (headless Edge/Chrome) regenerates the screenshots in this README.

## 3D assets are not included

The Live and Replay scenes use a 3D car and a low-poly city. Those binary models are **not** part of this repository because their redistribution
terms are not clear, so without them the scene stays empty (gauges, maps, charts and everything else work normally).
The screenshots above were rendered with them. To get the scene back, build your own models:

* car: `node gui/wave/build-car-model.mjs <model.obj> [--plate AB123CD]` writes `backend/static/gui/models/car208.bin` (the plate is baked into the asset, never into the sources);
* city: `node gui/wave/build-city-model.mjs` turns a low-poly city kit (see `gui/wave/src/city-catalog.mjs`) into `city.bin` + `city-palette.jpg`.

## Use it with a real device

1. Flash the ESP32-S3 with [wave_firmware](https://github.com/DomeCrista/wave_firmware) and point it to your own MQTT broker.
2. Configure the backend through environment variables (names only — never commit values):

| Variable | Purpose |
|---|---|
| `TELEMETRY_MQTT_HOST` `_PORT` `_TLS` `_USERNAME` `_PASSWORD` `_TOPIC` `_CLIENT_ID` | Broker connection (start the backend with `--mqtt`) |
| `TELEMETRY_DBC_PATH` | Use a different DBC without touching the code |
| `WAVECAR_TELEGRAM_TOKEN` `WAVECAR_TELEGRAM_CHAT_ID` `WAVECAR_TELEGRAM_TOPICS` | Telegram notifications |
| `WAVECAR_VAPID_PRIVATE_KEY` `WAVECAR_VAPID_SUBJECT` | Web Push |
| `WAVECAR_GEMINI_API_KEY` `WAVECAR_GEMINI_MODELS` `WAVECAR_GEMINI_LIMITS` | Optional assistant |
| `WAVECAR_PUBLIC_URL` `WAVECAR_LAN_URL` | Links used in notifications |
| `WAVECAR_METRICS_HOST` `WAVECAR_METRICS_PORT` | Prometheus endpoint (or `--metrics-port`) |

3. Run with Docker (see the `Dockerfile`) behind a reverse proxy that terminates TLS. Monitoring configuration is in `deploy/monitoring/`.

The sign-in page is required for every page and API except the device ingest endpoints and `/health`; the metrics port is intended for an internal network only.

## Repository layout

```
backend/        Python backend (see the table above) and the generated static GUI
gui/wave/       GUI sources (Pug, SCSS, JS) and the build script  →  backend/static/gui
gui/cooladmin-upstream/  vendored template sources (MIT)
dbc/            CAN database used for server-side decoding
proto/          Protobuf contracts shared with the firmware
config/         Signal catalogue, labels, driving-analytics parameters
deploy/         Prometheus + Grafana provisioning
docs/adr/       Architecture decision records
docs/project-context/   Architecture, data model, API reference, business rules
test/           Python and frontend tests
tools/          Generators, analysis scripts, demo data and screenshot capture
```

Start with [`docs/project-context/ARCHITECTURE.md`](docs/project-context/ARCHITECTURE.md), then
[`API_REFERENCE.md`](docs/project-context/API_REFERENCE.md) and [`DATA_MODEL.md`](docs/project-context/DATA_MODEL.md).

## Tests

```powershell
.venv\Scripts\python -B -m unittest discover -s test -p "test_*.py"
node --test test/frontend/*.test.cjs
npm --prefix gui/wave ci; npm --prefix gui/wave run build    # rebuild the GUI after changing gui/wave/src
```

## Status and honesty notes

* Fuel use, the driving score and several detectors are **estimates calibrated on one car**; they are labelled experimental in the UI and docs.
* The CAN layer is receive-only. Do not add transmit features without a safety review.
* This is a personal/learning project, not a certified product. Use it at your own risk.

## Credits

* [CoolAdmin](https://colorlib.com/polygon/cooladmin/) by Colorlib (MIT) — UI template, plus Bootstrap, Font Awesome, Chart.js, FullCalendar, Leaflet and MapLibre GL under their own licences (`backend/static/gui/licenses/`).
* Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors; vector style by OpenFreeMap.
* CAN signal knowledge builds on community reverse-engineering work on PSA vehicles, such as [PSA-RE](https://github.com/prototux/PSA-RE).

## Licence

[MIT](LICENSE) for the code in this repository; third-party components keep their own licences.

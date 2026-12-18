# Backend

Python backend of WAVE: MQTT/HTTP ingest, lossless SQLite storage, DBC decoding, trip analytics, notifications and the web API.

Start it with `python -m backend.main --database telemetry.sqlite3 --host 127.0.0.1 --port 8080 [--mqtt]`
(see the root [README](../README.md) for configuration and the demo-data workflow).

One package per topic; a new module goes in the package of its topic, with absolute imports.

| Package | Topic |
|---|---|
| `main.py` | start-up, wiring, shutdown (`python -m backend.main`) |
| `core/` | storage and migrations, configuration, response cache, project paths |
| `ingest/` | MQTT, validation, DBC decoder, CAN v5 snapshots, signal policy |
| `live/` | live stream (SSE), current trip, app API |
| `driving/` | manoeuvres, trip sessionisation, score, brake usage, hotspots, coaching |
| `trips/` | trip history, overview, replay, digests, routes, heat map, trophies, calendar, sharing |
| `costs/` | fuel costs, refuels, prices, forecast, maintenance |
| `notify/` | notifications, Telegram, Web Push, geofence |
| `assistant/` | AI comments, questions about your data, weekly summary, weather |
| `system/` | status and Prometheus metrics |
| `maps/` | tile and vector-map proxies, road cells |
| `web/` | HTTP server, routing, authentication (`python -m backend.web.auth`) |
| `generated/`, `static/`, `releases.json` | generated files, built GUI, release notes |

Architecture and API: [`docs/project-context/`](../docs/project-context/ARCHITECTURE.md).

# ADR-0144 — Backend in pacchetti per argomento

Data: 2026-11-26. Stato: accettato (richiesta dell'utente: «raggruppa il backend in cartelle per argomento»). Lavoro: WI-154.

## Contesto
`backend/` conteneva 85 moduli piatti, circa 19 000 righe. Trovare il posto di un modulo nuovo, o capire che cosa toccava un argomento, voleva dire leggere CODEBASE_MAP.

## Decisione
- **Pacchetti**: un pacchetto per argomento. I confini seguono le sezioni dell'interfaccia dove possibile, per esempio `costs/` = Spese.

| Pacchetto | Argomento | Moduli |
|---|---|---|
| `backend/main.py` | avvio, wiring, arresto (resta in cima: `python -m backend.main`) | — |
| `core/` | fondamenta condivise | `storage`, `config`, `errors`, `deprecation`, `version`, `response_cache`, `label_config`, `device_visibility`, `paths` (cartelle del progetto: `BACKEND_DIR`, `ROOT`, `STATIC_DIR`) |
| `ingest/` | telemetria in arrivo | `mqtt`, `mqtt_adapter`, `service`, `decoder`, `dbc_decoder`, `can_v5`, `can_policy`, `signal_policy`, `vehicle_signal_extensions`, `battery`, `device_health`, `mobile_network`, `mobile_network_contract`, `radio`, `radio_storage`, `human_friendly`, `csv_replay` |
| `live/` | tempo reale e webapp | `live_stream`, `live_fuel`, `current_trip`, `app_api` |
| `driving/` | stile di guida | `driving_*` (analytics, api, contract, events_v2, score_v2, score_v3, service, storage, v3_contract, v3_storage), `score_lab`, `brake_usage`, `hotspots`, `coaching` |
| `trips/` | viaggi | `trip_api`, `trip_boot_merge`, `trip_digest`, `trip_history`, `trip_overview`, `trip_replay`, `usual_routes`, `share` |
| `costs/` | spese (come la sezione «Spese» di Next) | `cost_api`, `cost_service`, `fuel_costs`, `fuel_prices`, `refuels`, `month_forecast`, `maintenance`, `maintenance_api` |
| `notify/` | avvisi | `notifications`, `notification_api`, `notification_outbox`, `system_events`, `telegram`, `telegram_bot`, `web_push`, `geofence`, `geofence_api` |
| `assistant/` | assistente | `ai_insights`, `gemini`, `insight_api`, `data_questions`, `weekly_summary`, `weather` |
| `system/` | stato e metriche | `system_api`, `system_status`, `metrics`, `metrics_collectors` |
| `maps/` | mappe | `tile_proxy`, `vector_map_proxy`, `osm_roads` |
| `web/` | server HTTP e accesso | `api`, `auth` (utenti: `python -m backend.web.auth`) |
| `generated/`, `static/`, `releases.json` | file generati e note di rilascio, invariati | — |

- **Nomi dei file**: restano gli stessi, così una ricerca per nome trova ancora il file. Niente moduli `api.py` doppi.
- **`__init__.py`**: contengono solo la descrizione del pacchetto. Niente re-export: niente cicli nuovi, e ogni import dice da dove viene.
- **Import**: sempre assoluti (`from backend.trips.trip_history import …`), come prima.
- **Cartelle del progetto**: si leggono da `backend/core/paths.py`. Nessun modulo conta più i livelli di `__file__` da sé.
- **Cosa non cambia**: `backend/main.py`, `generated/`, `static/`, `releases.json`, `requirements.txt` restano in `backend/`. Il comando di avvio e il `Dockerfile` sono gli stessi.

## Conseguenze
- Un modulo nuovo va nel pacchetto del suo argomento. Se non ne ha uno, va prima deciso il pacchetto, non aggiunto in cima.
- Cambiano due comandi:
  - creare utenti: `python -m backend.web.auth`;
  - rigiocare CSV: `python -m backend.ingest.csv_replay`.
- I nomi dei logger che usano `__name__` cambiano, per esempio `backend.assistant.gemini`. Nessuna configurazione dipendeva da quei nomi.
- ADR, work item e CHANGELOG passati restano con i percorsi di allora: sono storia.

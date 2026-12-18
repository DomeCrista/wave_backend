# ADR-0118 — Letture sui lettori in sola lettura e statistiche della lista viaggi solo per la pagina

Data: 2026-11-13. Stato: accettato (richiesta dell'utente: debiti P1 e P3 di `KNOWN_ISSUES`). Estende [ADR-0103](0103-sqlite-read-connections.md).

## Contesto

- **P3**: l'unica connessione SQLite con il suo `RLock` serviva ingest MQTT, analytics e molte letture: una query lunga di lettura fermava l'ingestione.
- **P1**: `GET /driving/trips` calcolava le statistiche complete di **ogni** viaggio a ogni richiesta, anche se ne mostra 25. Misurato su una copia del database (25 viaggi attivi): 0,80 s di calcolo, di cui il 60 % per contare gli «episodi» Driving v2, un campo deprecato ([ADR-0090](0090-driving-v2-deprecated.md)) che nessuna pagina legge.

## Decisione

- Le letture **pure** passano da `storage.reader()` (connessioni `query_only` in pool, WAL, fuori dal lock): `storage.py` (`get_can_snapshot`, `count`, `list_sessions`, `list_trip_messages`, `get_trip_message`, `list_measurements`, `list_dbc_measurements`), `driving_service.py` (`observations`, `trips`, `location`, `result`, `source_revision`, `fuel_references`, `history`, `health`), `driving_storage.py` e `driving_v3_storage.py` (`list`, `detail`, `health`, `trace`, `for_trip`), `trip_digest.py` (`known_device`, `_stored`, `completed_trip_ids`, `digests`). Logica e risposte invariate; un lettore vede l'ultimo commit.
- **Restano sul lock condiviso** `get_live_snapshot` (e con esso `/live`) e le scritture: `/live` aggiorna lo stato interno (`CurrentTripProjection`, `LiveProjection`) che l'ingest modifica nella stessa sezione, quindi spostarlo su un lettore (che vede solo l'ultimo commit) darebbe un'istantanea incoerente. Resta un debito dichiarato.
- **Lista viaggi**: `TripHistoryService.list` calcola per ogni viaggio solo l'orologio (serve a ordinare e a filtrare per data); le statistiche complete solo per la **pagina restituita**, salvo che un filtro le legga (`data_category`, `with_events`), nel qual caso servono per tutti. `stats(..., clock=, episodes=False)`: nella lista `statistics.episodes` è `null`; il dettaglio di un viaggio lo conserva.

## Conseguenze

Una lettura lunga non ferma più l'ingest (test: `test_pure_reads_do_not_wait_for_the_write_lock_that_ingest_holds`). La lista costa meno e cresce con la pagina, non con l'archivio (con filtri sulle statistiche resta lineare). Un consumatore esterno di `statistics.episodes` nella lista vedrebbe `null`: la GUI non lo usa.

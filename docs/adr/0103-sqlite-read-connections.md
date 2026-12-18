# ADR-0103 — Letture storiche su connessioni SQLite di sola lettura

Data: 2026-11-10. Stato: accettato (prima fase). Aggiorna la parte "una connessione con RLock" di ADR-0027.

## Contesto

Una sola `sqlite3.Connection` con `RLock` serializzava ingest MQTT, `/live` e tutte le letture storiche. Su x86-64 (4 core)
replay, overview e notifiche da ~1 s ciascuna accodavano `/live` fino a 60 s (pagina Live in errore).

## Decisione

- `TelemetryStorage.reader()`: connessione `query_only` con `busy_timeout`, da un piccolo pool (4), senza `_lock`. In WAL non blocca
  l'ingest né altre letture e vede l'ultimo commit. Per DB in memoria (test) ricade sulla connessione principale sotto lock.
- Prima fase: `trip_replay` (samples, events, maneuvers, diagnostics, evidence_signals, can_frames, export CAN), `trip_overview.calculate`,
  `notifications.list` (in una transazione di lettura per tenere coerenti items/unread/last_id).
- Seconda tranche (anche `list_devices`, `/driving/devices`, `/driving/scoring-versions`): `trip_history` (`list`, `detail`, `captures`, `score_calibration`), `trip_api` (trip-operations, style), `list_trip_track`.
- Resta sul lock: scritture, `/live` (proiezione incrementale in memoria, già con cache per publish), altri servizi.
- Solo letture pure: mai scritture o cache mutabili condivise dentro `reader()`.

## Conseguenze

`synchronous=FULL` e un commit per publish invariati. Prossimi passi **[V]**: cache breve di overview/lista viaggi; export e analytics ancora sul lock.

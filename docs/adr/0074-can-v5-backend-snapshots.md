# ADR-0074: ricezione e persistenza degli snapshot CAN v5

Data: 2026-10-30. Stato: accettata, richiesta utente di eseguire le attivita
mancanti in `backend_migration/`. Implementazione: WI-114.

Il producer di riferimento e `../wave_firmware`; questa migrazione riguarda il
backend. Il firmware e i binding C di wave_backend restano nella loro
serie di lavoro. La patch cumulativa e applicabile alla base locale verificata
con tutti gli hash di `backend_migration/source_manifest.json`.

Il backend accetta v3/v4/v5 con dispatch sul tag comune schema_version. Le
regole legacy rimangono rigorose; v5 usa raw_frames al tag20, qualsiasi ID
Classic CAN standard/extended valido e parti dimensionate per byte, fino a
4096 byte binari (8192 HEX nell'adapter interno e HTTP). Topic e formato MQTT
binario rimangono quelli di ADR-0073. Non viene introdotta trasmissione CAN.

SQLite schema5 conserva immediatamente ogni parte e ricompone lo snapshot
per `(device, boot, snapshot_id)`, indipendentemente dalla sequence envelope.
Deduplica, conflitti e cardinalita sono verificati nella transazione ingest;
non si mantiene un accumulatore RAM di snapshot incompleti. La migrazione
additiva conserva lo storico e produce un backup SQLite consistente anche
con WAL. Il codice precedente non apre DB5: il rollback richiede il backup
precedente, con gestione esplicita degli eventuali dati acquisiti dopo.

Gli RTR e gli ID sconosciuti rimangono nel raw. Il decoder distingue mappe
DBC standard/extended; nelle misure legacy gli extended usano il bit31 per
evitare collisioni. Formule, unita e mapping semantici verificati restano
quelli esistenti; nessuna semantica core e dedotta da un ID extended.

La Live unisce i campioni ricevuti per tempo di osservazione, ricalcola le
eta sull'uptime corrente e conserva le misure stale senza rinnovarle. Le API
espongono complete/missing_parts e ID uint64 come stringhe. La GUI esistente
consuma queste proiezioni senza modifiche ai sorgenti o agli asset generati.
La scansione con funzioni window richiede benchmark sui volumi effettivi:
la prova WI-114 non certifica prestazioni su anni di storico.

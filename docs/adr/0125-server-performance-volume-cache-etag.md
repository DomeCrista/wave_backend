# ADR-0125 — Prestazioni sul home server: database su volume nativo, pragma SQLite, cache esatta dei viaggi, ETag

Data: 2026-11-13. Stato: accettato (richiesta dell'utente: sfruttare il home server per rispondere prima). Estende [ADR-0118](0118-read-pool-and-paged-trip-stats.md).

## Contesto
Misura sul home server (x86-64, 4 core, 16 GB, SSD) con il backend quasi a riposo (2 % CPU, 67 MB): `/data` era un bind mount `runtime\data` visto dal container come **9p** (file system di rete di WSL2). Stessa lettura del DB (130 MB): ~4 s su 9p, 0,03 s su disco nativo. Il DB è piccolo rispetto alla RAM ma SQLite usava la cache di default (~2 MB).

## Decisione
- **Dati su named volume** `wave_data` (ext4 in WSL2) al posto del bind mount: nessun cambio di codice; procedura e rollback in DEPLOYMENT.
- **Pragma** su connessione di scrittura e lettori (`storage._tune`): `cache_size` 64 MiB / 32 MiB per lettore, `mmap_size` 512 MiB, `temp_store=MEMORY`. `synchronous=FULL` e WAL restano: durabilità invariata.
- **Cache delle risposte** `backend/response_cache.py` per lista viaggi, `detail`, `overview`, `replay`: esatta, non a tempo. Una voce vale finché `PRAGMA data_version` (connessione dedicata) non cambia, cioè finché nessun commit ha toccato il DB; un risultato calcolato mentre arriva un commit non viene conservato. Limiti: 64 voci, 64 MiB. Disattivata sui DB in memoria. Con il campionatore di sistema che scrive ogni minuto (ADR-0123) la cache vive al più un minuto: serve alle raffiche di richieste ravvicinate (apertura viaggio, cambio scheda, replay). Dal 2026-11-27 (GUI-077) due richieste con la stessa chiave nello stesso momento fanno un solo calcolo: la seconda aspetta la prima e ne riceve il risultato (anche il secondo tentativo dopo un 504 del proxy si aggancia al calcolo in corso).
- **Statici**: `ETag` (mtime+dimensione) e `304` su `If-None-Match`; resta `Cache-Control: no-cache`, quindi nessun rischio di pagine vecchie dopo un deploy.

## Conseguenze
Misurato dopo il solo cambio di volume (codice invariato): lista viaggi 1,5 → 0,46 s, `overview` 1,0–1,7 → 0,4 s, `replay` 0,36 → 0,10 s, prima chiamata a `/api/system/status` 5,3 → 0,01 s. Il DB non è più visibile dall'host: backup e analisi passano dal container (vedi DEPLOYMENT §2). Non cambiati: `/live` (resta sul lock, ADR-0118), schema, API, risposte.

## Nota 2026-11-28 (WI-156): commit neutri
La cache resta esatta rispetto ai dati che legge. I commit fatti con `TelemetryStorage.neutral_write` (campione di sistema al minuto, rinnovo della sessione) toccano solo tabelle che lista, `detail`, `overview` e `replay` non leggono: sotto il lock di scrittura si registra il passaggio di `data_version` prima/dopo e `ResponseCache` lo attraversa senza svuotarsi. Ogni altro commit la svuota come prima; un nuovo scrittore non marcato resta quindi dalla parte sicura. Marcare un altro scrittore solo dopo aver verificato che nessuna lettura in cache usi le sue tabelle.

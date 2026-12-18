# ADR-0160 — Panoramica del viaggio salvata su disco e preparata a fine viaggio

Data: 2026-12-02. Stato: accettato (richiesta dell'utente). Lavoro: WI-175.

## Contesto
`trip_overview.calculate` rilegge e decodifica tutto il grezzo di un viaggio: 0,3–0,65 s sui viaggi più lunghi del PC di sviluppo, fino a 17 s sul home server, +38 % dopo gli accumulatori di ADR-0149 (KNOWN_ISSUES F26, P8). Il risultato non si salvava: la `ResponseCache` (ADR-0125) è in memoria e si svuota a riavvio e a ogni commit non neutro. Lo stesso viaggio si ricalcolava per l'endpoint `overview`, per il riassunto (`trip_digests`), per il link condiviso e, indirettamente, per coppe, Coach, Spese, `ghosts`, `coverage`.

## Decisione
- **Tabella `trip_overviews`** (`trip_id` PK, `device_id`, `boundary_version`, `calc_version`, `built_at_ms`, `payload` JSON compresso zlib), creata con `CREATE TABLE IF NOT EXISTS` solo se manca (come `trip_digests`; nessuna istruzione di schema all'avvio su un DB aggiornato, `user_version` invariato). Codice: `backend/trips/overview_store.py`.
- **Validità.** Una voce vale se coincidono `boundary_version` del viaggio e `calc_version` (= `OVERVIEW_VERSION` + `signals.versions()` in forma canonica, quindi alzare la `VERSION` di un accumulatore ricalcola, come per i riassunti) **e** il numero di manovre nel payload è uguale a quello del DB (gli ultimi pacchetti di manovre arrivano dopo la chiusura e non cambiano `boundary_version`; il controllo è un `SELECT id` per segmento, senza decodificare le proiezioni). Si salvano solo i viaggi `COMPLETED`: in corso e parziali si calcolano sempre. Il campo `version` (ETag con la revisione di gestione) si riscrive alla lettura: nome e note non cambiano il contenuto.
- **Un solo punto di lettura:** `trip_overview.calculate_cached(history, store, device, trip_id)`; lock per `trip_id` (chi aspetta rilegge dallo store), salvataggio che fallisce = risultato restituito e errore nel log. Passano da lì `trip_api` (resta dentro la `ResponseCache`), `HistorySource.overview` e `share.py`; `store=None` = comportamento di prima. `replay` non si tocca.
- **Scrittura con `storage.neutral_write()`**: nessuna lettura in cache dipende da questa tabella (il contenuto servito è lo stesso calcolato o salvato), quindi il commit non svuota la cache dei viaggi.
- **Fine viaggio.** `SystemEvents._ai_later`, dopo il tempo di assestamento delle manovre (`ai_settle_s`) e dopo il report numerico, in un thread daemon (mai in quello di ingest), calcola e salva la panoramica e costruisce il riassunto; poi partono titolo, coppe e commento dell'assistente, che lo trovano pronto. Errori solo nel log; rispetta `_stop`.
- **Backfill** (`OverviewBackfill`, thread `overview-backfill`): dopo 90 s dall'avvio, un viaggio `COMPLETED` alla volta (panoramica o riassunto non aggiornati), dal più recente, con 2 s di pausa; aspetta 30 s se la coda MQTT è oltre i limiti di `backend_overloaded` o se è arrivato un messaggio negli ultimi 15 s (auto in marcia); un viaggio che fallisce non si ripete finché non cambia. A riposo riscansiona ogni 15 min. Si spegne con `WAVECAR_OVERVIEW_BACKFILL=0`.
- **Metriche** (`wave_overview_*`): calcolate, letture dal disco, errori per tipo, byte della tabella, viaggi mancanti.

## Alternative scartate
- Allungare la `ResponseCache` (disco o persistenza): resta una cache di risposte HTTP svuotata dai commit; non serve ai lettori interni.
- Salvare dentro `trip_digests`: il riassunto è pubblico/ridotto e a schema versionato (ricostruire il riassunto non deve rileggere il grezzo, e viceversa).
- Chiave solo `boundary_version`: lascia vecchie le manovre arrivate dopo il calcolo.
- Calcolare in `poll_trips` appena `COMPLETED`: prima del tempo di assestamento si salverebbe un conteggio di manovre incompleto (con il controllo sulle manovre verrebbe ricalcolato, quindi lavoro doppio).

## Conseguenze
- Aprire un viaggio chiuso costa una lettura e una decompressione invece del calcolo; il primo avvio dopo il deploy ricalcola i viaggi vecchi in background (e i riassunti: `trip_digests` schema 5 sono già ricostruiti dal 1.47.0).
- La tabella cresce di qualche decina di KB compressi per viaggio **[V]** (misurare sul home server); è una proiezione ricalcolabile, si può svuotare senza perdere dati.
- Ogni commit del backfill sui riassunti (`trip_digests`) svuota la cache dei viaggi (la tabella è letta da `ghosts`): accettato perché avviene a auto ferma.
- Un cambio di `OVERVIEW_VERSION` o di un accumulatore ricalcola tutto in background, senza picchi di richieste.

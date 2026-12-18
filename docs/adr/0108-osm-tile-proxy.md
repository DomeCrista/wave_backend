# ADR-0108 — Tile raster OSM tramite il backend, con cache

Data: 2026-11-12. Stato: accettato. Richiesta esplicita dell'utente (WI-134, scelta «B» fra tre opzioni). Conferma ADR-0083
(cartografia raster OSM, senza WebGL); ritocca ADR-0105 («il backend non chiama servizi esterni»: ora ne chiama due, Telegram e questo).

## Contesto

Le mappe statiche del percorso (riga espansa dello Storico, «Ultimo viaggio» della Live), le mini mappe delle tile Driving e la pagina
`/debug` caricavano le tile direttamente da `tile.openstreetmap.org` nel browser. Sul dominio pubblico il server OSM ha risposto
`403 Access blocked: App is not following the tile usage policy`: l'app non rispettava la policy (client non identificato, nessuna
cache, tante richieste per vista). La Live e il replay non erano toccati perché usano OpenFreeMap con MapLibre.

Alternative scartate: cambiare provider raster (nuova dipendenza con regole proprie, stesso problema in prospettiva) e passare a
MapLibre ovunque (contraddice ADR-0083, aspetto diverso, un contesto WebGL per mappa, mini mappe non risolte).

## Decisione

- **`GET /map/tiles/{z}/{x}/{y}.png`** (`backend/tile_proxy.py`): stessa origine del sito, quindi stessa Basic Auth del proxy e nessun
  cambiamento visibile per l'utente. La GUI chiede le tile al backend; il backend le scarica dall'OSM.
- **Rispetto della policy OSM**: `User-Agent` che identifica l'app (`WaveCarTelemetry/1.0 (personal vehicle telemetry, tile cache)`,
  contatto facoltativo da `WAVECAR_TILE_CONTACT`, **nessun dato personale di default**); cache su disco valida 14 giorni (la policy
  chiede almeno 7); al massimo 2 download contemporanei; una sola richiesta per tile anche con più browser in attesa; dopo un errore la
  tile non si richiede per 5 minuti; se l'OSM fallisce si serve la copia vecchia invece di un buco.
- **Sicurezza e limiti**: l'URL a monte si costruisce solo da tre interi validati (z 0..19, x e y dentro il mondo), mai da testo
  dell'utente; risposta accettata solo se è un PNG sotto 512 KB; cache limitata (default 300 MB, `WAVECAR_TILE_CACHE_MB`) con
  eliminazione delle tile più vecchie.
- **Dove sta la cache**: `tile-cache/` accanto al database (in Docker `/data/tile-cache`, sul volume), opzione `--tile-cache <dir>|off`.
  Se la cartella non è scrivibile le tile si servono comunque, senza cache.
- Attribuzione «© OpenStreetMap» invariata nella GUI. La GUI non cambia, salvo le tre URL.

## Conseguenze

- Il traffico verso l'OSM passa da molti browser a un solo client identificato e con cache: molto meno carico e conforme alla policy.
- Le tile sono un dato derivato e ricalcolabile: la cache si può cancellare in qualsiasi momento.
- Resta una dipendenza dall'OSM (se blocca anche il backend, le tile non si scaricano e si vede «Cartografia non disponibile» con il
  percorso tracciato). Serve uscita HTTPS dal container verso `tile.openstreetmap.org` (come per Telegram).
- Quando si vorrà cambiare l'aspetto delle mappe, l'opzione resta MapLibre con OpenFreeMap (nuovo ADR che sostituisca ADR-0083).

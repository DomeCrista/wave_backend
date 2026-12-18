# ADR-0122 — Mappa vettoriale OpenFreeMap tramite la cache del backend

Data: 2026-11-13. Stato: accettato (richiesta dell'utente, debito A7 di `KNOWN_ISSUES`, seconda parte). Segue lo schema di [ADR-0108](0108-osm-tile-proxy.md); completa [ADR-0119](0119-map-libraries-served-by-the-site.md).

## Contesto

Dopo ADR-0119 le librerie delle mappe sono locali, ma lo **stile** Liberty, i **tile vettoriali**, i **font** e gli **sprite** arrivavano ancora dal browser a `tiles.openfreemap.org`: con rete mobile debole le mappe restavano vuote e ogni coordinata guardata andava a un terzo.

## Decisione

- Nuovo `backend/vector_map_proxy.py` e rotta `GET /map/ofm/{percorso}` (`api.py`): il backend scarica da `https://tiles.openfreemap.org` (host fisso) e tiene una **cache su disco** in `<tile-cache>/ofm` (stesso interruttore `--tile-cache off` e stesso limite `WAVECAR_TILE_CACHE_MB` per ciascuna cache, 300 MB di default, si può cancellare in ogni momento).
- **Solo percorsi di forma nota** (lista bianca di espressioni regolari): `styles/liberty`, `planet` (TileJSON), `planet/{versione}/{z}/{x}/{y}.pbf`, `natural_earth/ne2sr/{z}/{x}/{y}.png`, `sprites/ofm_*/ofm[@2x].json|png`, `fonts/{stack}/{da}-{a}.pbf`. Nient'altro raggiunge l'upstream (nessun indirizzo fornito dall'utente, niente `..` né `//`). Tipo di contenuto deciso dal backend, mai copiato dall'upstream.
- **Riscrittura**: lo stile e il TileJSON contengono indirizzi assoluti dell'upstream; si salvano com'erano (decompressi se arrivano in gzip, con un limite di dimensione) e si riscrivono a ogni risposta verso `{schema}://{Host}/map/ofm/...` (schema da `X-Forwarded-Proto`, host solo se plausibile). Tile, font e sprite binari non si toccano; il gzip dei tile si conserva e si ripropone con `Content-Encoding`.
- **Freschezza**: stile e TileJSON 1 giorno (il TileJSON porta la versione del tile, che cambia ogni settimana circa), tutto il resto 30 giorni. Se l'upstream non risponde si serve la copia vecchia (`X-Tile-Cache: stale`); dopo un errore non si richiede lo stesso percorso per 5 minuti; al massimo due download insieme; richieste identificate con lo stesso `User-Agent` del proxy OSM.
- Il client punta a `/map/ofm/styles/liberty` (`live-map.js`, `waveMapStyle()`, un solo punto per tutte le mappe).

## Conseguenze

Le zone già viste si caricano anche con rete debole o assente; le coordinate restano tra browser e backend. Con `--tile-cache off` la mappa vettoriale non è disponibile (come già per i tile OSM). Il primo caricamento di una zona nuova richiede l'upstream. La cache cresce solo con le aree guardate. Provato con la rete reale: stile, TileJSON, tile, font e sprite passano dal proxy e MapLibre disegna la mappa senza altre richieste a terzi.

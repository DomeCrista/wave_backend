# ADR-0105 — Strade OSM da un estratto locale servito dal backend

Data: 2026-11-10. Stato: accettato. Richiesta esplicita dell'utente (WI-130, per GUI-055). Aggiorna l'aggiornamento di ADR-0104 sulla
fonte delle strade.

## Contesto

ADR-0104 faceva chiedere le strade dal browser all'Overpass pubblico. Alla prova (2026-11-10, due reti diverse) `overpass-api.de` ha
risposto `502` o è andato in timeout a ogni richiesta da `127.0.0.1`; da overpass-turbo.eu, nel browser dell'utente, sì. Le regole del
servizio (testo nelle impostazioni di overpass-turbo) chiedono alle app di identificarsi con User-Agent o Referer, cosa che un `fetch` del
browser non può fare, e fissano limiti 100 volte più bassi per le app: meno di 100 query e meno di 10 MB al giorno. Le stesse regole
consigliano cache, limiti e, per molti dati, estratti.

## Decisione

- **Estratto Geofabrik** scaricato a mano in `osm/` (ignorato da git). Si sceglie l'estratto regionale più piccolo che contiene la zona in cui si guida e se ne tiene
  solo un **riquadro** (`--bbox`: è un riquadro, non il confine amministrativo).
- **`tools/osm_extract.py`** (solo stdlib, `backend/osm_roads.py`) legge il `.pbf` e scrive `osm/roads.sqlite3`: celle z15 già nel formato
  compatto del browser (`WaveOsmRoads`), stessi filtri su strade, tag e nodi. È un file separato dal DB della telemetria, aperto in sola
  lettura.
- **`GET /osm/roads?cells=15/x/y,…`** (al massimo 64 celle) restituisce le celle coperte e elenca quelle fuori copertura. Senza il file
  risponde 404 e la pagina si comporta come prima.
- **Browser**: chiede prima al sito; Overpass solo per le celle fuori copertura, con la cache IndexedDB di prima. Le celle del sito non si
  mettono in cache nel browser, così un estratto nuovo si vede subito.
- Il backend continua a non chiamare servizi esterni.

## Conseguenze

- Dentro la provincia le strade non dipendono più da Overpass; fuori, nulla cambia.
- L'aggiornamento è manuale: riscaricare il `.pbf` e rilanciare lo strumento (vedi WI-130). Il file mostra la data dei dati OSM
  (`source.osm_timestamp`).
- Docker: il file va montato nel container o costruito lì, altrimenti `/osm/roads` risponde 404 (vedi DEPLOYMENT).
- Licenza ODbL: il credito «© OpenStreetMap contributors» resta nella card 3D.

# ADR-0119 — Librerie delle mappe servite dal sito, non da CDN

Data: 2026-11-13. Stato: accettato (richiesta dell'utente, debito A7 di `KNOWN_ISSUES`).

## Contesto

Live, Storico e dettaglio viaggio caricavano MapLibre GL JS da `unpkg.com` a ogni apertura (con 8 s di attesa, poi mappa assente); la pagina Debug / Backup caricava Leaflet da `cdnjs` o `jsdelivr`. Con rete mobile debole o assente il sito perdeva le mappe anche se i dati erano arrivati.

## Decisione

- **MapLibre GL JS 5.6.0** (BSD-3-Clause) e **Leaflet 1.9.4** (BSD-2-Clause, solo pagina legacy) sono dipendenze di build **con versione fissa** di `gui/wave/package.json`; `build.mjs` copia file e licenze in `backend/static/gui/vendor/{maplibre-gl,leaflet}/` e `gui/licenses/` (come già per three.js e Chart.js), registrati in `asset-manifest.json` e serviti dal backend.
- `live-map.js` e `app.js` puntano a `/gui/vendor/...`; spariti i ripieghi su altri CDN.
- Il test `no-cdn.test.cjs` vieta `unpkg`, `cdnjs` e `jsdelivr` in pagine e script serviti e controlla manifest, file, versioni e licenze.

## Conseguenze

Le librerie si caricano anche offline e senza terze parti. **Restano esterni** lo stile vettoriale e le tile di OpenFreeMap (`tiles.openfreemap.org`, Live e Storico): sono dati, non si possono includere; le tile raster OSM passano già dalla cache del backend ([ADR-0108](0108-osm-tile-proxy.md)). La cache del backend anche per OpenFreeMap è in [ADR-0122](0122-vector-map-proxy.md). Il bundle cresce di circa 1,2 MB sul disco (cache del browser dopo la prima visita).

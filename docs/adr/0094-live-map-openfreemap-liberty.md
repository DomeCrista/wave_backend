# ADR-0094 — Mappa Live con stile OpenFreeMap Liberty

Data: 2026-11-06. Stato: accettata su richiesta utente (aspetto e dettaglio più vicini a Google Maps; traffico escluso).

**Decisione.** `live-map.js` carica lo stile vettoriale `https://tiles.openfreemap.org/styles/liberty` (nessuna chiave, nessun costo) invece del raster OSM. Gli edifici 3D sono il livello `building-3d` dello stile: visibili solo in navigazione 3D, nascosti in 2D e panoramica; se il livello manca la mappa resta 2D ("edifici 3D non disponibili"). Rotta e rotta ricostruita sono inserite prima del primo livello `symbol`, quindi sotto le etichette. Errori di sorgente prima del `load` → schema GPS 2D (ADR-0057 invariato).

**Fuori ambito.** Mappe statiche (`static-route.js`, `driving-tile.js`, `trip-replay-model.js`) restano raster OSM: OpenFreeMap non offre tile raster e passarle a MapLibre è una riscrittura. Traffico live non disponibile nei tile gratuiti. Google Maps scartato (API con chiave, fatturazione, termini d'uso).

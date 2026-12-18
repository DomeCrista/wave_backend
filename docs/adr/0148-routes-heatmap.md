# ADR-0148 — Mappa di calore dei percorsi come proiezione in memoria delle posizioni osservate

Data: 2026-11-30. Stato: accettato (richiesta dell'utente). Lavoro: WI-162, GUI-087.

## Contesto
L'utente vuole in Guida → Percorsi una mappa di calore «stile Strava» di tutti i viaggi. I riassunti (`trip_digests`) tengono solo partenza e arrivo; la traccia completa nasce dalla panoramica del viaggio, che rilegge tutto il grezzo ed è costosa.

## Decisione
- Le tracce si leggono da `driving_trip_observations` (solo `acquired_us`, `latitude`, `longitude`, `gps_acquired_us`), segmento per segmento, con le **stesse regole della panoramica**: fix fresco (≤ 3 s), dentro il segmento, mai ripetuto, linea nuova dopo 3 s senza fix; in più linea nuova se due fix implicano più di 250 km/h. Nessuna linea sui buchi.
- Semplificazione Douglas–Peucker a 12 m, coordinate a 5 decimali, al massimo 60 000 punti per risposta (riduzione proporzionale).
- Le tracce sono una **proiezione in memoria** (LRU di 4000 viaggi), chiave = viaggio + versione (`etag`: confini e revisione), ricostruite su richiesta; al massimo 2,5 s di costruzione per richiesta, il resto è riportato in `tracks_missing` e arriva alle aperture successive. Nessuna tabella nuova.
- Il disegno è nel browser: ogni viaggio è un tratto quasi trasparente su canvas, la densità (alfa) diventa colore con una tavolozza dai token del tema (trasparente → accento → bianco nei temi scuri, colore del testo in quelli chiari).

## Alternative scartate
- Traccia dentro il riassunto: cambiare lo schema dei riassunti li ricostruirebbe tutti (panoramica completa per ogni viaggio).
- Tabella `trip_tracks`: persistente ma da migrare e tenere allineata a unioni e divisioni, per un dato che si ricalcola in pochi secondi dalle osservazioni.
- Densità calcolata sul server (griglia): legata a uno zoom; il canvas segue lo zoom della mappa.
- Linee Leaflet semitrasparenti: si sommano verso il colore della linea, non verso una scala di calore.

## Conseguenze
La prima apertura dopo un riavvio legge le posizioni di tutti i viaggi del periodo (tempo da misurare sul home server, log `heatmap: N tracks built`). Endpoint `GET /api/insights[/devices/{d}]/heatmap?range=30d|90d|365d|all`.

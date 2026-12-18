# ADR-0157 — Fantasma del replay: stesso tempo, distacco alla stessa frazione di percorso

Data: 2026-12-01. Stato: accettato (richiesta dell'utente). Lavoro: WI-171, GUI-095.

## Decisione
- I viaggi confrontabili sono quelli con gli stessi estremi (regola di `similar_routes`, ~3 km) e lunghezza entro il 30 %: senza il secondo criterio due giri con le stesse estremità ma strade diverse darebbero un distacco senza senso. Predefinito «il più veloce» (durata minima); alternativa «il più parsimonioso» (l/100 km stimato minimo, solo con copertura CAN ≥ 50 %); scelta manuale dall'elenco.
- Il backend dà solo candidati (dai riassunti) e una traccia GPS leggera `[t_ms, lat, lon, distanza, nuova_linea]` letta dalle sole osservazioni, nessun frame CAN, con le regole GPS della mappa di calore e al massimo ~1200 punti (tempi veri, solo il passo si dirada). Nessuna tabella nuova; cache esatta dei viaggi.
- Il fantasma si muove con lo stesso tempo dalla partenza; il distacco si misura alla stessa **frazione** del percorso (distanza cumulata / totale GPS di ciascuna traccia): così lunghezze GPS leggermente diverse (rumore, partenze entro 3 km) arrivano insieme e il distacco finale coincide con la differenza di durata.
- Tutta la logica è nel browser (`ghost.js`, parte pura provata in Node); il replay (`replay.js`) ha solo l'aggancio.

## Alternative scartate
- Distanza assoluta: l'ultima parte diventerebbe un distacco artificiale quando le tracce differiscono di qualche centinaio di metri.
- Allineamento per tempo di percorrenza a tratti (DTW): complessità senza un guadagno percepibile.
- Fantasma disegnato dal server (tracce lunghe nel replay): peserebbe come `/replay` (F26).

## Conseguenze
Il fantasma non c'è sui viaggi caricati solo in parte (oltre 12 000 campioni). La prima apertura di `/ghost-track` rilegge l'orologio del boot come `/replay`.

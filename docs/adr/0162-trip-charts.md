# ADR-0162 — Scheda «Grafici» del viaggio: serie nella panoramica salvata, lettura dedicata

Data: 2026-12-02. Stato: accettato (scelte dell'utente il 2026-12-02). Lavoro: WI-177, GUI-100. Base: [ADR-0149](0149-trip-signal-accumulators.md), [ADR-0160](0160-overview-store.md), [ADR-0138](0138-next-trip-replay.md).

## Contesto
Il dettaglio del viaggio in Next ha Riepilogo e Replay. Mancava un posto dove vedere insieme tutti i valori registrati dall'auto, confrontarli sullo stesso tempo e incrociarli (giri e velocità, coppia, consumo). I dati veri sono nei frame CAN del viaggio: rileggerli dal browser a blocchi (come fa il Replay con `vehicle=1`) costerebbe minuti sui viaggi lunghi.

## Decisione
- **Backend**: nuovo accumulatore `charts` (`backend/trips/signals/charts.py`, `charts-1.0.0`) nella passata unica di `trip_overview.calculate`, quindi salvato con la panoramica (ADR-0160). Lavora sull'orologio del Replay (`Sample.t_ms`, stesso calcolo di `TripReplayService.time_ms`): un punto del grafico apre il Replay a quel secondo.
  - Intervalli di almeno 1 s (secondi interi), al più 600 per viaggio: media/min/max per 15 grandezze, categoria più frequente per marcia, modalità e limite, frazione di tempo per ESP/TCS/ABS/Stop&Start, distanza a fine intervallo. Assente = `null`, mai zero; buchi > 2 s elencati.
  - Al più 3000 campioni grezzi a passo regolare (velocità, giri, coppia, l/h, pedale, marcia, freno, accelerazione) per dispersioni e distribuzioni: le medie mescolerebbero due marce.
  - Tutto sotto `series`: non entra nel riassunto; la parte pubblica è solo `status` ed è comunque esclusa da Gemini (`GEMINI_HIDDEN_SIGNALS`). Nessuna posizione.
- **API**: `GET /driving/devices/{d}/trips/{id}/charts` restituisce solo quelle serie (in cache come le altre letture); `/overview` le toglie (`without_charts`, copia), così il Riepilogo non le scarica. Link condivisi: `GET /s/{token}/charts` per i soli link di viaggio (scelta dell'utente: chi riceve il link vede anche i grafici; senza posizioni né id del dispositivo).
- **Frontend**: motore `trip-charts.js` senza dipendenze dal resto di Next (lo usa anche la pagina dei link condivisi), modello puro `trip-charts-model.js` provato in Node, vista `trip-charts-view.js` con una griglia propria (`id:'charts'`). Un «tavolo» condivide dati, asse (tempo o distanza), tratto ingrandito e cursore: la cronologia a corsie (un asse per corsia, mai due scale sullo stesso grafico; acceleratore e freno a specchio sopra/sotto lo zero) e i grafici congiunti calcolati sul tratto ingrandito. Clic = Replay a quell'istante (al tocco: pulsante «Apri il Replay»); nel link condiviso il clic porta il cursore del viaggio sulla mappa.

## Alternative scartate
- Leggere `/replay?vehicle=1` per tutto il viaggio dal browser: lento sui viaggi lunghi, F26.
- Serie dentro `/overview`: il Riepilogo pagherebbe ~200 KB in più a ogni apertura.
- Una libreria di grafici: Next disegna già in SVG con i propri token (ADR-0131), nessuna dipendenza nuova.

## Conseguenze
- La nuova versione degli accumulatori rende vecchie panoramiche e riassunti salvati: il backfill li ricalcola poco alla volta; finché non è passato, la prima apertura dei Grafici di un viaggio vecchio calcola la panoramica (il browser riprova sui 502-504 del proxy).
- Risposta tipica 150–250 KB (21 min ≈ 194 KB).
- Coppia, marcia e serbatoio sono decodifiche del DBC non ancora confrontate con l'auto [V].

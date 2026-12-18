# ADR-0149 — Accumulatori dei segnali del viaggio nella panoramica e nel riassunto

Data: 2026-12-01. Stato: accettato (richiesta dell'utente). Lavoro: WI-163.

## Contesto
L'utente ha chiesto insieme sette funzioni costruite su segnali CAN e GPS già acquisiti: clima, gomme, aderenza (ESP/ASR), modalità di guida, copertura della rete, altimetria e limiti di velocità. Ognuna ha bisogno di scorrere le acquisizioni di un viaggio, come già fa la panoramica (`trip_overview.calculate`) per carburante, Stop&Start e freni (ADR-0142). Sette scansioni separate del grezzo moltiplicherebbero il costo del primo calcolo, già al limite (KNOWN_ISSUES F26). Sette modifiche indipendenti allo stesso ciclo e allo schema del riassunto sarebbero entrate in conflitto, e ogni salto di schema ricostruisce tutti i riassunti.

## Decisione
- **Una sola scansione.** `trip_overview.calculate` passa ogni acquisizione (`Sample`: tempo, frame freschi ≤ 2 s, cache dei frame del segmento, velocità, giri, consumo stimato, odometro ruota, posizione ≤ 3 s, buste wire già decodificate) a tutti gli accumulatori registrati in `backend/trips/signals/__init__.py` (`MODULES`). I frame tenuti in cache sono l'unione dei `CAN_IDS` dei moduli.
- **Contratto del modulo:** `NAME`, `VERSION`, `CAN_IDS`, `Accumulator.new_scope()/add(sample)/result()`. `add` è O(1), senza SQL né rete. Un'eccezione spegne solo quell'accumulatore per quel viaggio (`{'status': 'error'}` nel risultato) e la panoramica resta leggibile.
- **Uscita:** `overview['signals'][NAME]`. Nel riassunto (`trip_digests`, schema 5) entra la parte pubblica in `signals`. Le posizioni (solo sotto `points`) vanno nella parte privata `signal_points`. Le serie per i grafici (`series`) restano solo nella panoramica. Un modulo che espone `lat`/`lon` altrove viene sostituito da `{'status': 'error'}`: il riassunto pubblico va a Gemini (ADR-0110) e non deve mai contenere coordinate precise.
- **Versioni:** il riassunto salva `signal_versions` (privato). Un riassunto con versioni diverse da quelle del codice si ricostruisce, come un cambio di confini. Cambiare la `VERSION` di un modulo quindi non richiede di alzare `SCHEMA_VERSION`. Il controllo in `ensure` è un confronto di testo, senza decodificare il JSON.

## Alternative scartate
- Una scansione per funzione, con endpoint propri: più semplice da isolare, ma moltiplica il costo del primo calcolo.
- Tabelle dedicate per ogni funzione: ricalcolabili ma da migrare e da tenere allineate a unioni e divisioni dei viaggi, mentre i riassunti già seguono i confini (`boundary_version`).

## Conseguenze
- La panoramica cresce di poco per acquisizione: misurata con `bench_overview` sui viaggi più lunghi della copia di analisi.
- Il primo deploy ricostruisce tutti i riassunti (schema 5), al massimo 3–5 per richiesta come per lo schema 4.
- Le funzioni fra più viaggi (mappe, tarature, consumi per modalità) leggono `signals` e `signal_points` dai riassunti salvati, senza rileggere il grezzo.

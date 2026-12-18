# ADR-0020 — Pedale, qualità e compatibilità degli ID storici

Stato: accepted  
Data: 2026-10-03  
Work item: WI-039  
Sostituisce la sola associazione P002→farfalla di ADR-0004.

## Decisione e migrazione

P002_Com_rAPP (0x208) descrive nel DBC la posizione pedale ricalcolata
("P002 rueckgerechnete PWG-Stellung"), non l'apertura farfalla. Il catalogo v2
mantiene formula/unità e stato verified numerico, corregge semantic_key e
disabilita la destinazione throttle_position_pct. P002 resta misura DBC
identificata da CAN ID e nome, senza trasferirlo automaticamente a un altro ID.

I nuovi ingest v3 non producono più ID 3 da P002. L'ID pubblico 3 conserva
nome e numero originali: non viene riassegnato al pedale. Gli envelope v1/v2,
fixture e righe SQLite esistenti rimangono immutati. Il loro valore ID 3 non
certifica la provenienza: alcuni producer storici hanno usato P002, altri OBD.
Non riclassificare quelle righe come pedale o come farfalla fisicamente verificata.
La correzione interessa gli ingest successivi; nessuna migrazione/backfill del DB.
Le viste dello storico mantengono gli ID legacy; la segnalazione della
provenienza ambigua è affidata al lavoro UI WI-044.

ID 5 resta GAS_PEDAL di 0x56E: nessun fallback silenzioso a P002, nessuna
collisione di due segnali sotto lo stesso ID. P002 e GAS_PEDAL sono esposti
separatamente come misure DBC, non dichiarati sensori equivalenti.
P334 di 0x228 resta unobserved e disabilitato. Catalogo C++ rigenerato v2 con
quattro destinazioni attive; il decoder firmware legacy segue la stessa scelta.
Il fallback OBD PID 0x11 rimane farfalla: è un percorso distinto.

## Interpretazione e qualità

Velocità semantica ID 2 resta un proxy della ruota anteriore sinistra, dichiarato
nelle etichette. Marcia ID 4 resta un codice rilevato dal rapporto
velocità/regime, senza inventare traduzioni 0–15 in folle, retromarcia o rapporti.

verified certifica il confronto numerico DBC/cantools/corpus, non il significato
fisico convalidato sul veicolo. Riferimento e catalogo API distinguono
formula_validation (cross_checked/dbc_only) e vehicle_validation (pending).
Etichette con semantica provvisoria lo dichiarano; 0x5F8 resta raw.

La soglia stale comune di 2.000 ms resta fallback esplicito, non derivata dai
timestamp uniformi CSV né certificata dai commenti di periodicità del DBC.
OUT_OF_RANGE prevale su STALE per un campione fuori limiti; zero è valido.
Non sostituire un campione fuori range con l'ultimo buono fingendolo fresco.
Non aggiungere validazione di checksum/counter senza algoritmo e golden.

# ADR-0062 — Campo raw della modalità selezionata

Data: 2026-10-06. Stato: accettata. Riferimenti: WI-091, ADR-0059.

## Decisione

L'utente conferma e autorizza la promozione del candidato Trip56 su 0x56E,
byte1 (secondo byte), bit7..6. Identità pubblica:
`0x56E:DRIVER_SELECTED_DRIVE_MODE`, chiave semantica
`vehicle.driver_selected_drive_mode`. Enum:0 NORMAL,1 SPORT,2 ECO;
3 non definito/fuori intervallo. Non introdurre un nuovo ID Protobuf: il campo
viaggia nelle misure CAN identificate da CAN ID e nome, già supportate.

L'estrazione è (data[1] >>6)&3, equivalente a start14 length2 little-endian,
scala1 offset0, senza unità. Il DBC originale non contiene questo campo:
si usa un'estensione esplicita del decoder backend applicata solo al checksum
DBC attualmente verificato. Formule originali, DBC su disco e registry firmware
generato rimangono invariati. Metadati dichiarano origine raw confermata
dall'utente e verifica Trip56, senza attribuire la formula al DBC sorgente.

## Conseguenze

Il firmware acquisisce già il frame; nessun aggiornamento firmware necessario.
Ingestion backend archivia il campo nei nuovi publish e lo espone tramite le
API esistenti. Catalogo405, acquisibili151. Label nel JSON principale;
enum e formula sono metadati del decoder e non testi liberamente modificabili.
Live usa questo campo nel riepilogo trip, conservando qualità stale/offline
e distinguendo assenza, fuori intervallo e NORMAL. MODE_ECO/MODE_CONF_VEH
rimangono segnali separati e non determinano questa modalità.

Nessun backfill delle righe storiche: l'audit WI-088 disattiva le estensioni
per confrontare il raw con il vecchio decoder. Il ritorno a0 dopo3701 nel
Trip56 coincide con l'uscita dallo stato motore in funzione; non prova un
nuovo comando manuale NORMAL. Il campo riporta il codice pubblicato dal veicolo,
non un registro degli interventi del guidatore. Un diverso DBC richiede
una revisione della disposizione prima di abilitare l'estensione.

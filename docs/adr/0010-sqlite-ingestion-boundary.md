# ADR-0010 — Confine di ingestione e storage SQLite locale

Stato: accettato

Data: 2026-09-26

## Contesto

Il backend deve poter verificare il contratto firmware e la deduplicazione prima di scegliere infrastruttura cloud, broker gestito o database distribuito.

## Decisione

- una singola pipeline decodifica HEX, Protobuf e regole del contratto v1;
- MQTT e HTTP sono adapter sottili che invocano lo stesso servizio;
- SQLite è lo storage locale autorevole della baseline backend;
- un vincolo univoco su `(device_id, boot_id, sequence_number)` rende la deduplicazione atomica;
- il boot ID `uint64` è conservato come testo decimale per evitare il limite signed-64 di SQLite;
- messaggi raw, misure normalizzate e ultimo stato device sono scritti nella stessa transazione.

## Conseguenze

- test e sviluppo non richiedono servizi esterni;
- un futuro storage di produzione dovrà preservare le stesse transazioni e chiavi di idempotenza;
- SQLite serializza gli accessi attraverso il repository thread-safe e non è presentato come soluzione distribuita.

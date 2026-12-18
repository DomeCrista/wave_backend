# ADR-0006 — Envelope telemetrico v1 versionato

Stato: accettato

Data: 2026-09-26

## Contesto

Il payload legacy pubblicava l'intero registro DBC mediante indici interni, confondeva uptime e tempo assoluto e non permetteva di identificare o deduplicare una sessione firmware.

## Decisione

- il contratto pubblico è `TelemetryEnvelope`, con `schema_version = 1`;
- i segnali pubblici usano l'enum `SignalId`, indipendente dall'ordine del DBC;
- il payload contiene soltanto i cinque segnali semantici selezionati, ciascuno con valore, qualità, sorgente ed età;
- `boot_id` e `sequence_number` identificano e ordinano i messaggi della sessione;
- uptime e UTC sono campi distinti e `utc_valid` dichiara se il tempo assoluto è disponibile;
- firmware e DBC sono identificati mediante versione firmware e SHA-256 del DBC;
- GPS e salute CAN sono sottostrutture opzionali;
- i binding C Nanopb e Python sono generati e committati; il fixture golden garantisce l'interoperabilità.

## Conseguenze

- il limite codificato scende a 431 byte invece di includere 430 slot DBC;
- aggiungere o reinterpretare un segnale pubblico richiede un'evoluzione compatibile del contratto;
- il trasporto resta temporaneamente HEX su MQTT e non fa parte di questa decisione;
- finché il modem non fornisce un tempo verificato, `utc_valid` resta falso senza impedire la pubblicazione.

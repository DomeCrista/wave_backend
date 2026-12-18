# ADR-0013 — Snapshot raw CAN e decodifica DBC nel backend

Stato: accettato

Data: 2026-10-02

## Contesto

L'envelope v2 trasporta misure DBC nominate e convertite nel firmware, aumentando il payload e legando i calcoli del backend alla versione DBC compilata nel dispositivo. È richiesta una singola pubblicazione con l'ultimo dato per ciascuno dei 20 CAN ID selezionati, incluso `0x5F8` che non ha ancora una definizione DBC.

## Decisione

- lo schema v3 aggiunge fino a 20 record `RawCanFrame` con CAN ID, byte, età e indicatore di osservazione;
- il firmware mantiene e invia lo snapshot più recente per ogni ID selezionato; non trasmette le misure DBC v2 in v3;
- il trasporto modem resta Protobuf codificato come HEX ASCII finché il supporto binario/Base64 del modem non è validato;
- il backend conserva l'envelope raw, decodifica i frame con il DBC configurato lato server e persiste le misure fisiche risultanti;
- il backend ricalcola i cinque mapping semantici verificati dal catalogo condiviso;
- in v3 il firmware non dichiara un hash DBC perché non decodifica; i risultati registrano l'hash del DBC usato dal decoder backend;
- frame senza definizione DBC sono accettati e conservati raw senza inventare valori decodificati;
- gli envelope v1 e v2 restano supportati.

## Conseguenze

- cambiare formule DBC per i messaggi noti richiede aggiornare il DBC del backend, non riflashare il firmware;
- il payload include i byte raw una sola volta per ID, ma checksum e counter restano nei byte del frame;
- i raw persistiti possono essere rielaborati con un decoder futuro; l'aggiornamento retroattivo dei valori non è automatico;
- mapping non presenti nel DBC, come i segnali di `0x5F8`, restano disponibili come raw finché non viene definita una decodifica autorevole.

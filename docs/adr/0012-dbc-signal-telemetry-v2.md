# ADR-0012 — Segnali DBC osservati nell'envelope v2

Stato: accettato

Data: 2026-09-27

## Contesto

L'envelope v1 pubblica cinque misure semantiche selezionate. Il firmware decodifica inoltre segnali presenti nei frame DBC e mantiene il valore più recente nel registro generato, ma quei valori non raggiungono il backend.

## Decisione

- introdurre `schema_version = 2` mantenendo invariato il campo v1 `measurements`;
- aggiungere `dbc_measurements`, limitato ai 430 segnali del registro DBC;
- includere soltanto segnali effettivamente osservati dalla ricezione CAN;
- identificare ogni misura con hash DBC, CAN ID, nome segnale e unità;
- includere valore, qualità e anzianità; oltre la soglia di freschezza firmware il valore è marcato stale;
- continuare ad accettare envelope v1 nel backend;
- persistere le misure DBC separatamente dalle misure semantiche e renderle interrogabili dall'API.

## Conseguenze

- l'envelope può essere più grande e il carico HEX dipende dal numero di segnali osservati;
- i segnali DBC restano distinti anche quando hanno nomi uguali su CAN ID diversi;
- i client v1 continuano a funzionare; i client che richiedono tutti i segnali devono supportare v2;
- il nome/unità provengono dal DBC versionato e non sostituiscono la validazione semantica; solo il catalogo verificato alimenta i cinque segnali pubblici.

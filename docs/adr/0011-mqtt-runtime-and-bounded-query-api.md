# ADR-0011 — Runtime MQTT configurato da ambiente e query bounded

Stato: accettato

Data: 2026-09-26

## Contesto

La pipeline backend era testabile via HTTP e adapter, ma mancavano un subscriber MQTT eseguibile e API read-only per consumatori futuri.

## Decisione

- Eclipse Paho MQTT 2.1 usa callback API v2 e reconnessione esponenziale integrata;
- host, porta, topic, client ID, TLS e credenziali provengono esclusivamente dall'ambiente;
- callback MQTT e endpoint HTTP condividono lo stesso `IngestionService`;
- le query per device, sessioni boot e misure impongono `limit` tra 1 e 1000 e offset non negativo;
- SQLite resta protetto da lock per callback MQTT e richieste HTTP concorrenti.

## Conseguenze

- il backend può essere avviato con `--mqtt` senza configurazione sensibile nel repository;
- reconnessione e sottoscrizione non duplicano la logica di ingestione;
- il modello di viaggio applicativo resta distinto dalle sessioni tecniche di boot e richiede un work item dedicato.

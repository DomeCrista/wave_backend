# ADR-0021 — Contratto corrente v3 e producer compatto

Stato: accepted  
Data: 2026-10-03  
Work item: WI-035  
Sostituisce: requisito di accettazione v1/v2 degli ADR-0006/0012/0013 e handoff legacy di ADR-0020, limitatamente al supporto del protocollo.

## Contesto

Il producer ESP32 pubblica soltanto envelope v3 raw CAN. Il binding completo
allocava comunque cinque misure semantiche e 431 misure DBC: l'envelope
occupava 28.528 B nell'ELF, inizializzati a ogni publish senza dati utili.
Durante WI-035 l'utente ha richiesto esplicitamente di usare soltanto l'ultima
versione, eliminando il requisito di retrocompatibilità del piano iniziale.

## Decisione

Mantenere un solo contratto attivo: v3. Rimuovere `measurements` e
`dbc_measurements` dall'envelope canonico e riservare nomi/tag 11 e 15;
non rinumerare i campi v3. Rimuovere il messaggio DbcMeasurement inutilizzato.
Il messaggio Measurement resta soltanto modello delle misure semantiche
calcolate nel backend; non è incluso nell'envelope trasmesso.

Rigenerare C++ Nanopb e Python dallo stesso schema, senza opzioni separate o
callback. Il builder richiede schema 3 a compile time. Il backend accetta solo
schema 3 e rifiuta campi wire ritirati o sconosciuti, anche annidati, senza
reinterpretare payload vecchi. Lo storage riceve esplicitamente i risultati
DBC e semantici; l'envelope raw non viene mutato per aggiungerli.

Il formato dei payload v3 validi resta invariato: già richiedeva tutti i 20 ID
raw e vietava misure predecodificate. Si elimina il supporto operativo v1/v2,
non si introduce un diverso payload sotto il numero v3.

Il bound statico generato `telemetry_TelemetryEnvelope_size` dimensiona buffer
binario e HEX. Assert sul limite modem di 3.800 caratteri e sulla dimensione
RAM impediscono crescita silenziosa. Nessuna allocazione dinamica aggiuntiva.

## Conseguenze e verifiche

Firmware e backend devono usare il contratto corrente. Niente adapter o
conversioni v1/v2. Le vecchie fixture restano solo per testare il rifiuto; il
generatore golden produce esclusivamente v3. I database utente non vengono
cancellati o riscritti; non si promette supporto ai payload storici ritirati.
Le migrazioni strutturali SQLite esistenti non sono decoder di protocollo.

Test di generazione C++/Python in due directory temporanee, fixture v3
JSON/HEX, rifiuto v1/v2 e tag ritirati. Payload del builder C++ con 20 ID da
8 byte, GPS e contatori massimi verificato con binding Python indipendente:
712 B / 1.424 caratteri HEX. Massimi dei contatori sono un test wire,
non una simulazione della durata operativa o di persistenza SQLite.

ELF: envelope 28.528 → 840 B; RAM statica complessiva 59.460 → 28.836 B.
I risultati completi sono in WI-035. RAM statica non sostituisce misure
heap/stack e collaudo fisico WI-049. Evoluzioni del protocollo richiedono
contratto versionato e rigenerazione/verifica dei bound.

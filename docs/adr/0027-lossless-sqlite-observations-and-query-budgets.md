# ADR-0027 — Osservazioni SQLite lossless, WAL e budget query

Stato: accettato

Data: 2026-10-03

## Contesto

WI-042/B03: serie con LIMIT ordinavano comunque grandi insiemi; elenco trip
aggregava tutti i publish. Nomi/unità DBC ripetuti per ogni osservazione e
commit DELETE journal per publish aumentavano crescita e latenza. Si misura
su dataset sintetici, preservando ogni raw, misura e metadato utente.

## Decisione

- Storage schema **2**, contratto wire sempre v3. Migrazione atomica 0/1→2
  con controlli integrità/FK, backup preventivo e rollback di ADR-0024.
  Da v1 non si riesegue il backfill trip. Backup v1 con suffisso
  `.pre-wi042-<univoco>.sqlite3`; da schema iniziale resta `.pre-wi040-*`.
  Non vengono rinumerati trip, riscritti raw o ricalcolate formule DBC.
- `dbc_signal_definitions` conserva una sola copia di can_id, nome e unità
  per combinazione. `dbc_samples` WITHOUT ROWID conserva **una riga per
  osservazione**, con message_id, definition_id, valore, qualità ed età.
  Unità diverse restano definizioni distinte; hash decoder resta nel messaggio.
  Nessuna deduplicazione temporale di campioni, clamp o perdita di qualità.
- `dbc_measurements` diventa view con gli stessi campi. Il trigger INSERT
  mantiene l'interfaccia di scrittura storage e le verifiche NOT NULL,
  unicità per messaggio/CAN ID/nome e foreign key. SELECT e API restituiscono
  ancora una misura per publish, stessi timestamp, età, unità e paginazione.
  DELETE trip elimina i campioni tramite cascade. UPDATE/DELETE SQL diretti
  sulla vecchia tabella non sono un'interfaccia mantenuta: usare lo storage.
- `trip_stats` mantiene count, estremi di tempo e sequence per trip.
  Backfill solo in migrazione; trigger INSERT aggiorna nella transazione del
  messaggio, anche per arrivi fuori ordine. Replay scartati non incrementano
  count. delete_trip elimina statistiche e metadati insieme ai messaggi.
  Le query dell'indice trip non leggono tutti i raw. Modifiche SQL dirette
  ai messaggi fuori dai metodi storage richiedono ricostruzione/verifica delle
  statistiche; non sono una nuova API di manutenzione automatica.
- Indici messaggi per device/id, replay device/boot/sequence, device/tempo
  e device/boot/trip/tempo; devices per last_seen e trip_stats per ended_at.
  Serie iniziano dai messaggi filtrati per device/tempo (CROSS JOIN), quindi
  lookup PK delle osservazioni. Sort residuo limitato alla parte finale
  dell'ordine, senza cambiare il risultato API. Indice trip/sequence esistente
  serve dettaglio, replay publish e track. EXPLAIN giustifica ogni percorso.
- Database su file usa **WAL + synchronous=FULL**, un commit per publish;
  nessun batching o finestra aggiuntiva di dati non committati. SQLite
  in-memory mantiene il proprio journal memory. Rimane una connessione con
  RLock: WAL non introduce un pool di lettori API concorrenti, ma riduce
  costo commit e consente snapshot indipendenti durante il writer.
  Il microbenchmark batch 20 avrebbe 9,5 s di dati non committati a 2 Hz:
  viene misurato ma non adottato. Non si promette resistenza a guasti del
  supporto/alimentazione oltre le garanzie effettive di SQLite/filesystem.

## Campioni, qualità e retention

Un valore uguale non è necessariamente lo stesso campione CAN: può essere
una nuova osservazione, una copia latest-state o un dato stale. Per questo
si separano **definizioni condivise** e **osservazioni temporali complete**.
Qualità stale, valore invariato e age_ms restano distinti e interrogabili;
il contratto non offre una generazione CAN verificata con cui eliminare
copie senza ambiguità. Nessuna serie viene deduplicata sulla sola uguaglianza.


## Applicazione, recupero e limiti

Prima di aprire il DB reale col nuovo backend: fermare tutti i writer,
conservare un backup indipendente e validare una copia. L'apertura esegue
la migrazione una tantum; v2 parte senza scansioni dei messaggi o DDL,
con i PRAGMA di versione/FK/journal/synchronous. Ripristino/downgrade segue
ADR-0024: conservare DB/WAL/SHM correnti, ripristinare il backup su un percorso
pulito, controllare integrità/FK e riavviare la versione coerente del backend.
Non abbassare user_version sul DB reale. Il backend v1 versionato rifiuta v2.

Il backup include WAL committato. Migrare richiede spazio per backup,
compattazione logica e indici temporaneamente insieme. Le pagine liberate
rimangono nel file e vengono riusate: **nessun VACUUM automatico** e nessuna
garanzia di riduzione immediata del file preesistente. Nomi/unità non usati
non vengono cancellati; sono un dizionario, non campioni personali aggiuntivi.
Un lettore WAL mantenuto a lungo può impedire checkpoint e far crescere WAL;
la dimensione osservata nel benchmark non è un cap. Copiare il solo file DB
aperto in WAL può perdere commit: usare backup SQLite o fermare il servizio.

Offset resta compatibile e costa O(offset); query di intervalli molto ampi
o segnali assenti possono scansionare più messaggi. I budget sono verificati
sul dataset dichiarato, non limiti universali di tempo CPU. Keyset, sampling
UI e tracciati lunghi restano WI-045; nessun decoder/firmware/frontend cambia.

## Verifica

Report e artefatti: benchmark.
Quattro trip sintetici di 3 h, 86.500 messaggi, 1.557.000 misure DBC:
178,39→93,86 MB per nuovi DB; ingest p95 10,57→1,39 ms; serie DBC
84,18→0,53 ms. Avvio mediano 1,71→10,84 ms per gestione WAL, entro 100 ms.
Migrazione di copia v1 4,63 s, hash di tutti i dati logici uguali e FK valide.
110/110 test Python PASS, otto nuovi casi storage, verifier C++→Python PASS
su fixture esistenti. Nessun DB utente, broker, CI remota o collaudo fisico.

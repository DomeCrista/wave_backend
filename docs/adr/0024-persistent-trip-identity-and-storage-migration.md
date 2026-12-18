# ADR-0024 — Identità trip persistenti e migrazione storage una tantum

Stato: accettato

Data: 2026-10-03

## Contesto

Il backfill eseguito a ogni apertura ricalcolava la numerazione dai messaggi
rimasti. Dopo delete e riavvio poteva rinumerare trip e scollegarne i nomi.
WI-040 corregge la persistenza, mantenendo il confine di sessione esistente.
Questo ADR integra ADR-0014 per migrazione e numerazione.

## Decisione

- `PRAGMA user_version=1` identifica lo schema storage WI-040; non è la
  versione del contratto telemetrico, che resta v3. Versioni future vengono
  rifiutate prima di scritture. Un DB già a versione 1 non esegue DDL,
  backfill, scansioni dei messaggi o verifiche integrità complete all'avvio.
- La migrazione 0→1 crea schema, colonne, indice e contatori in una sola
  transazione `BEGIN IMMEDIATE`; la versione viene salvata solo dopo
  `integrity_check` e `foreign_key_check`. Un errore annulla tutta la transazione.
- I DB senza colonna trip vengono ricostruiti mantenendo ID, payload, misure,
  hash decoder e riferimenti devices. Le foreign key vengono temporaneamente
  disabilitate per il rebuild e riabilitate dopo commit o rollback.
- Numeri esistenti sono autorevoli quando esiste l'indice trip, almeno un
  contatore/metadato o un numero non zero. Non si tenta di ricostruire un
  ordine contiguo: i buchi possono rappresentare cancellazioni deliberate.
- Solo gli schemi iniziali con tutti i numeri zero e privi di questi indizi
  ricevono backfill una tantum, per ordine di inserimento e per device.
  Cambio boot e seq0 non duplicato aprono un nuovo trip, inclusi trip con
  sola seq0, coerentemente con il producer/backend corrente. La gestione
  runtime dei duplicati e dei messaggi fuori ordine non cambia.
- I contatori vengono inizializzati/rialzati sopra il massimo tra messaggi
  e metadati; un contatore più alto viene conservato, anche con zero messaggi.
  Delete non abbassa il contatore. Non vengono recuperati numeri già persi
  da precedenti avvii del codice difettoso.

## Backup, applicazione e recupero

Prima della migrazione di un DB su file con tabella messages si verificano
integrità e foreign key, poi si crea un backup SQLite nella stessa directory:
`<database>.pre-wi040-<suffisso-univoco>.sqlite3`. L'API backup include dati
committati nel WAL. Il backup viene verificato e chiuso prima delle scritture;
non sovrascrive copie precedenti. Il percorso è disponibile sull'istanza come
`migration_backup_path`; le copie sono ignorate da Git. DB nuovi e in-memory
non richiedono backup. Se la copia non può essere creata, non si migra.

Per applicare al DB reale, fermare backend e ogni altro writer, conservare
una copia indipendente e verificare su una copia temporanea il passaggio a
versione 1, payload/misure, trip/nomi e foreign key. Solo successivamente
aprire il DB reale con il backend aggiornato (per il live usare `--mqtt`).
La prima apertura applica la migrazione con il backup descritto; questa
sessione di sviluppo non ha aperto né migrato il DB utente.

In caso di rollback SQL il DB resta alla versione precedente e il backup
resta disponibile. Per recupero/downgrade, fermare tutti gli accessi SQLite,
archiviare separatamente DB e relativi file WAL/SHM correnti e ripristinare il
backup su un percorso pulito. Controllare `integrity_check=ok` e assenza di
righe in `foreign_key_check` prima di riavviare. Ripristinare perde le scritture
successive al backup: conservarle per recupero separato. Non abbassare
`user_version` manualmente sul DB reale e non avviare il vecchio backend sul
DB migrato: il vecchio codice ignora la versione e ripete il backfill difettoso.

## Verifica e limiti

Test su DB temporanei: tre boot/rename/delete/restart, delete totale e
contatore, seq0 consecutive e messaggi tardivi, schema pre-trip con raw/misure
/device FK, conservazione completa degli schemi con identità, contatore basso,
backup WAL, rollback, FK invalide e rifiuto di versione futura. Un trace SQL
verifica che gli avvii successivi eseguano solo i due PRAGMA di apertura.

La migrazione iniziale è O(N) e può richiedere spazio per backup e rebuild;
non è una pulizia storage né un budget di crescita (WI-042). Schemi ambigui
con identità persistenti vengono conservati; eventuali identità già danneggiate
richiedono recupero esplicito da evidenze/backup. Nessuna nuova inferenza di
confine di guida, nessun reset del DB e nessuna migrazione del contratto.

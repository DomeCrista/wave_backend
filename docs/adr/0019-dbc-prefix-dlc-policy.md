# ADR-0019 — DLC reali e prefisso DBC completo

Stato: accepted  
Data: 2026-10-03  
Work item: WI-038

## Evidenza

Nel corpus di 210.367 righe, 0x50D compare 1.849 volte con DLC 8 contro
lunghezza DBC 7; 0x56E compare 1.861 volte con DLC 7 contro DBC 6.
0x2F5 ha 18.484 frame DLC 7 e un frame DLC 3 contro DBC 7.
Il confronto esatto del DLC scartava anche frame che contenevano il prefisso
DBC completo. Le formule sorgente non richiedono i byte finali extra.

## Decisione

- Per frame observed, verificare DLC classico 1–8 e presenza del CAN ID nel DBC.
- Rifiutare la decodifica se DLC ricevuto è inferiore alla lunghezza DBC,
  anche quando alcuni singoli segnali sarebbero disponibili. Nessun padding.
- Se DLC è uguale o maggiore, decodificare solo il prefisso della lunghezza DBC,
  con allow_truncated=False e allow_excess=False espliciti.
- Verificare che tutti i segnali del messaggio siano contenuti nel prefisso;
  i bit Motorola sono convertiti da numerazione sawtooth a offset MSB-first.
  Una definizione fuori dai limiti non può sfruttare byte extra per diventare
  apparentemente valida. La verifica è conservativa anche per multiplex.
- Conservare integralmente i byte, DLC effettivo e protobuf originali;
  non modificare formule, unità, catalogo o DBC. Zero resta un valore valido.
- Qualità stale/out-of-range e semantic mapping seguono la policy esistente.
  La correzione di significato pedale/farfalla resta in WI-039.

Riferimento API: [cantools Message.decode](https://cantools.readthedocs.io/en/stable/_modules/cantools/database/can/message.html),
con supporto esplicito a messaggi lunghi/corti. La scelta conservativa sopra
è policy del progetto, non una prova del significato dei trailing byte.

## Diagnostica

Ogni decode restituisce un record per frame observed con CAN ID, DLC effettivo,
lunghezza DBC (null se ID assente) e stato:

- decoded: prefisso decodificato, lunghezza esatta;
- trailing_bytes: prefisso decodificato, byte extra preservati raw;
- short_dlc: frame corto, nessuna misura;
- unknown_id: nessun DBC, soltanto raw (incluso 0x5F8);
- decode_failed: eccezione cantools, nessuna misura;
- invalid_dlc: lunghezza fuori 1–8;
- invalid_dbc_layout: lunghezza/bit della definizione non utilizzabili.

Il risultato dell'ingest v3 aggiunge dbc_diagnostics con counts a sette chiavi
fisse e frames. I contatori descrivono una singola chiamata, non sono cumulativi,
non crescono con numero di device/ID e non condividono stato tra thread.
La validazione v3 garantisce 20 frame: al massimo 20 record e 20 osservazioni
per risposta. Un duplicato restituisce la stessa diagnostica di decode senza
duplicare dati nel DB. Unobserved non produce diagnostica né misure.

La diagnostica è disponibile dal decoder, dall'IngestionService, dal risultato
dell'adapter MQTT e nella risposta POST /ingest. Non è una nuova metrica wire,
non viene salvata con una migrazione e non modifica GET/dashboard o log MQTT.
WI-041 completa l'osservabilità del processo subscriber.

## Verifica e limiti

Golden numerici estratti dal corpus per 0x50D DLC8, GAS_PEDAL=1% di 0x56E DLC7
e 0x2F5 DLC3. Replay di tutte le righe dei tre ID verifica conteggi; confronto
cantools con payload completo e prefisso conferma gli stessi valori.
Ingest su SQLite temporaneo verifica raw invariato, misure, motivi di scarto e
idempotenza. Regressioni v1/v2/v3 rimangono necessarie.

I timestamp uniformi CSV identificano righe, non dimostrano cadenze reali.
Nessuna rielaborazione automatica del DB esistente: misure storiche mancanti
restano tali fino a una futura operazione autorizzata sui raw conservati.
Non vengono interpretati trailing byte, checksum, contatori o 0x5F8.

# ADR-0026 — Input bounded e validazione numerica prima dell'ingestione

Stato: accettato

Data: 2026-10-03

## Contesto

WI-043/B04: POST leggeva un Content-Length arbitrario, inclusi valori negativi,
senza timeout del body. Il decoder accettava NaN/inf GPS e stringhe oltre i
limiti del producer; uint64 destinati a colonne INTEGER potevano fallire in
SQLite dopo la decodifica. Il contratto attivo resta soltanto v3 (ADR-0021).
Le richieste storiche del work item su v1/v2 sono superseded da quella decisione.

## Decisione

- Limite comune HTTP/MQTT/decoder: **3800 byte/caratteri HEX ASCII**, derivato
  dal cap di publish del firmware. Include whitespace di framing: il controllo
  precede strip, conversione ASCII, bytes.fromhex e parsing Protobuf. Restano
  ammessi whitespace ASCII solo ai bordi e HEX maiuscolo/minuscolo; whitespace
  interno, caratteri non ASCII e tipi diversi da str/bytes sono rifiutati.
  Il decoder può quindi allocare al massimo 1900 byte binari. Il producer v3
  attuale ha bound generato 921 byte e la fixture massima osservata 712 byte;
  il cap conserva margine senza allentare limiti di campi e schema.
- La callback MQTT usa lo stesso default tramite costante condivisa di config:
  gli oversize vengono contati senza enqueue. Il decoder comune verifica il
  cap anche se un'istanza subscriber personalizzata ha un limite più alto.
  Questo sostituisce il default operativo 8192 byte di ADR-0025.
- POST ingest e PATCH rename condividono il lettore bounded: un solo header
  Content-Length decimale non negativo, body non vuoto, nessun Transfer-Encoding.
  Nessun body chunked supportato. Valori duplicati o ambigui sono rifiutati;
  numeri molto lunghi vengono confrontati per lunghezza senza conversioni
  illimitate. Rename conserva il cap preesistente di 4096 byte.
- Deadline totale body **5 s**, misurata dal completamento degli header.
  Ogni read1 legge al massimo il rimanente entro 4096 byte e usa solo il
  budget monotono residuo: un client che invia un byte alla volta non rinnova
  la deadline. EOF anticipato è un body troncato. Gli header e le scritture
  usano timeout socket di inattività 5 s; non è una deadline totale header.
  HttpRequestLimits consente timeout ridotti nei test, validati come finiti
  e positivi. Le risposte di errore body chiudono la connessione senza tentare
  di drenare bytes non fidati.
- Errori HTTP strutturati: 411 length_required; 413 payload_too_large;
  408 body_timeout; 400 invalid_content_length, empty_body, truncated_body,
  unsupported_transfer_encoding e gli errori del decoder. GET health conserva
  stato HTTP/MQTT di WI-041. Rename/delete mantengono route e risposte normali.
- JSON rename rifiuta sintassi/UTF-8 invalidi, nesting oltre il parser Python,
  NaN/Infinity e float che diventano inf per overflow. Nome resta stringa con
  la validazione storage esistente; il cap precede il parsing JSON.
- Tutti gli otto float GPS devono essere finiti, anche con fix_valid=false.
  Latitudine [-90,90], longitudine [-180,180], course [0,360], velocità e DOP
  non negativi, coerentemente con il parser firmware WI-037. Altitudine
  negativa ammessa, nessun tetto fisico inventato per velocità/altitudine/DOP.
  Un fix valido richiede mode 2 o 3; coordinate zero restano valori numerici
  validi. Non si ricostruisce un fix né si impone un conteggio satelliti nuovo.
- Limiti UTF-8 delle stringhe come buffer Nanopb (terminatore escluso):
  device_id/vehicle_id 31 byte, firmware_version 23, dbc_sha256 64. Nessun
  carattere di controllo; l'hash è vuoto (producer raw) oppure 64 cifre HEX.
  Pattern device esistente e rifiuto di enum network sconosciuti preservano
  il significato dei campi. Non si modificano DBC, schema o binding generati.
- Uptime e UTC quando valido devono rientrare in INTEGER SQLite signed 64-bit:
  oltre 2^63−1 errore invalid_timestamp prima di DBC/persistenza. Nessun clamp
  o modifica dei raw. Boot ID conserva tutto il dominio uint64 come testo;
  contatori uint64 non inseriti in queste colonne restano validi sul wire.

## Compatibilità e verifiche

Golden v3, ingest/dedup, API rename/delete, health, replay, qualità e migrazioni
restano testati. V1/v2 sono rifiutati; la fixture v2 completa (28802 caratteri)
ora riceve payload_too_large prima del parser, le fixture piccole ricevono
unsupported_schema. Nessun decoder legacy viene reintrodotto.

La fixture C++ con uptime uint64 massimo resta invariata e valida come wire
stress test. Il verifier ora verifica il rifiuto per il dominio SQLite e poi
valida una copia in memoria con uptime 2^63−1; i payload golden non cambiano.
Le due identità C++ publish continuano a essere accettate/deduplicate su DB
temporaneo. Il runner native non è stato rieseguito: il verifier usa le fixture
transitorie già disponibili.

Test socket reali loopback con deadline 0,3 s coprono EOF, stall e trickle
ogni 0,06 s: la risposta 408 arriva entro 0,48 s, senza rinnovo del budget.
Test di cap prima del parser, MQTT, NaN/±inf per ogni campo e flag fix,
limiti stringhe/timestamp/enum e JSON invalidi non scrivono misure o messaggi.

## Limiti e confine operativo

Server di laboratorio locale, bind predefinito 127.0.0.1: niente TLS,
autenticazione remota o esposizione pubblica introdotti. Il timeout body non
limita numero complessivo di connessioni/thread, costo query SQLite, durata
di una transazione DB o header inviati lentamente senza pause: la soluzione
non diventa un server di produzione. Costi storage/query sono WI-042;
TLS/provisioning restano WI-050. Nessuna migrazione dei DB utente, recovery
di storico o riavvio live necessari alla verifica.

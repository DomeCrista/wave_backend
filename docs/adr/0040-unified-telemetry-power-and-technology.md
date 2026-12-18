# ADR-0040 - Unico payload telemetrico con potenza e tecnologia mobile

Data: 2026-10-04. Stato: accettato su richiesta esplicita utente.
Sostituisce ADR-0039 per scope rete e trasporto; radio-v1 resta legacy.

## Decisione

La telemetria v4 contiene nello stesso Protobuf CAN, GPS, health e
`mobile_network`: solo potenza ricevuta RSSI e tecnologia2G/3G/4G.
Un solo publish sul topic base configurato, una sola identita
device/Boot ID/sequence. Nessun nuovo topic o endpoint ingest rete dedicato.
La funzionalita CAN opzionale ritirata dall'utente e rimossa dal repository,
compresi i work item dedicati; lo snapshot CAN/GPS Live/replay rimane.

La potenza e letta con AT+CSQ; la tecnologia con AT+COPS? AcT. Le query sono
read-only: nessuna scansione o selezione operatore. I tempi e gli esiti delle
due cache sono indipendenti; ripetere la cache in uno snapshot non la rinnova.
Potenza assente/sconosciuta non e zero; tecnologia sconosciuta non e2G.
RSSI non e un indicatore universale di qualita LTE o potenza trasmessa.
Operatore/PLMN/roaming e metriche LTE di qualita sono fuori dal nuovo scope.

## Compatibilita e rollout

TelemetryEnvelope v3 e i suoi tag/golden restano strict. TelemetryEnvelopeV4
conserva tag1..16 e aggiunge mobile_network al17; tag18 della bozza ritirata
resta riservato. Non e una modifica silenziosa del producer operativo.
WI-065 completa contratto e verifiche; WI-066 riceve v3/v4 sul topic base
prima di WI-067 producer v4. WI-068 mostra potenza e tecnologia nelle metriche
del publish selezionato e della vista Live, senza richieste rete separate.
WI-069 distingue verifica integrata software e riscontro fisico.

Le tabelle gia presenti nei database utente sono conservate e inutilizzate;
nessuna cancellazione o migrazione del database reale durante questa revisione.
Schema storage4 e vecchi trip continuano a essere accettati, senza backfill.
Il codice radio-v1 resta legacy fino alla sostituzione del producer in WI-067.

## Budget

Bound nanopb v4:1024B, sezione rete100B; cap trasporto invariato1900B/3800HEX.
Entrambe le misure entrano anche nello snapshot CAN massimo, senza publish
aggiuntivi o riduzione dei20 ID. RAM del producer v4 e scheduler da misurare
prima di chiudere WI-065/067; il binding non dimostra tempi UART o radio fisica.
Gate WI-048/049 per upload/collaudo, pin/CAN/APN/recovery invariati.

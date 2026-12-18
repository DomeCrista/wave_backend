# ADR-0041 - Rete v4 nel raw persistito e nelle API del publish

Data: 2026-10-04. Stato: accettato nell'implementazione WI-066.
Attua ADR-0040 senza cambiare tag, identita o schema storage4.

## Decisione

Dispatch del payload HEX sul tag schema_version:3 usa TelemetryEnvelope,
4 usa TelemetryEnvelopeV4. Entrambi applicano le stesse validazioni CAN/GPS,
limiti stringhe/timestamp e cap3800HEX; campi ritirati/sconosciuti anche
annidati restano rifiutati. V4 presente richiede componente rete2 valido;
v4 senza rete e ammesso come not_provided, senza inventare OFF.

La rete e persistita nel Protobuf completo `messages.raw_payload`, nella
transazione esistente con misure CAN, device e statistiche trip. Non serve
una tabella duplicata: le API bounded dettaglio publish/replay e Live leggono
il raw e restituiscono `mobile_network`. Nessuna migrazione o nuovo indice,
schema storage4 invariato, vecchi raw/trip/radio-v1 preservati. Non viene
costruita una serie rete separata o eseguito backfill.

Dedup invariata: identita device/boot/trip/sequence e replay raw identico.
Un raw diverso con la stessa identita gia salvata ritorna duplicate, come
v3; non sostituisce rete/CAN/GPS, non crea trip, non rinnova last_seen.
Non introduce409 identity_conflict nella telemetria: quel codice resta
nel percorso radio-v1 legacy. Cambiare questa policy richiede lavoro distinto.

## API

`mobile_network.present=false` ha `absence_reason=legacy_absent` su v3 oppure
`not_provided` su v4 assente; power/connection null.
Se presente, power espone csq_code, rssi_dbm e relazione EXACT/AT_MOST/AT_LEAST;
connection espone cops_act e tecnologia2G/3G/4G oppure null.
Entrambi espongono Observation con presenza, uptime osservazione/tentativo,
eta, esito AT, motivo assenza, invalidazione e fresh. Timestamps/eta uint64
sono stringhe decimali lossless o null se assenti. Boot ID mantiene la policy
esistente, stringa in dettaglio/Live; parent uptime persistito resta signed64.

RSSI99/assenza e tecnologia UNKNOWN non sono zero/2G. L'invalidazione
sopprime valori fisici anche se il raw precedente resta disponibile.
Valori stale conservano il valore e fresh=false; un errore dell'ultimo
tentativo non rinnova l'osservazione precedente. La freschezza si riferisce
all'uptime del publish: Live deve avanzare eta con clock monotono client,
senza convertire received_at del server in uptime ESP. TTL iniziale15000ms,
da confermare con WI-067. Nessun parametro HTTP muta il replay storico.

## Conseguenze e verifiche

Ricevitore disponibile prima del producer v4; firmware operativo resta v3
fino a WI-067. Topic base e POST /ingest invariati. /radio e /ingest/radio
restano compatibilita radio-v1 preesistente, senza nuovi stream v4.
Il consumer di questa sezione e il frontend WI-068.

Test su database sintetici coprono riapertura schema4 senza migrazione,
compatibilita v3/v4, duplicati concorrenti, conflitti senza overwrite,
rollback atomico con errore DBC, assenza/stale/invalidation/limiti,
worker MQTT, HTTP e vero encoder nanopb->Python->ingest/query.
Benchmark concorrente riproducibile in tools/benchmark_mobile_network.py;
report in docs/development/mobile-network-backend-benchmark.json.
Nessuna modifica DB reale, riavvio servizio o connessione broker nei test.

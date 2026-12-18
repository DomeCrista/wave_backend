# ADR-0075 — Driving Analytics v1, SQLite6 e analisi versionate

Data: 2026-10-31. Stato: accettata nella richiesta Driving Analytics completa.
Implementazione backend WI-115, integrazione GUI-022 dipendente dal backend.
Nessuna modifica firmware, DBC o database operativo durante l'implementazione.

## Contratto verificato

Fonte: `../wave_firmware/proto/driving_events.proto`, documenti driving aggiornati
e `src/driving_runtime.cpp`, `driving_event_codec.cpp`, `mqtt_publisher.cpp`,
`mqtt_service.cpp`. Schema1, detector1, profilo `psa-d281a178-openleo-v1`.
Hash esatto della copia in `proto/driving-source.json`. Il codice prevale
sui riferimenti storici a journal/QoS1. Revision2 può avere lifecycle
INTERRUPTED: encodeEvent lo deriva dai reasons, indipendentemente dal numero
di revisione. Le coppie di riferimento UTC possono cambiare tra chunk;
non sono metadati invarianti della finestra.

Terza sottoscrizione nello stesso client/worker Paho:
`wavecar/v1/devices/+/driving/events`, QoS0, binario, massimo1100 byte.
Nessun ACK o publish backend. Telemetria v3/v4/v5 e radio restano separate.
Topic e identità devono concordare. La coda MQTT esistente resta bounded.

## Osservazioni e proiezioni

Migrazione6 additiva e transazionale, preceduta da backup SQLite consistente
e integrity/FK check. Uint64 wire conservati come interi Python e TEXT
decimale SQLite/JSON. Nessun passaggio attraverso REAL/IEEE754 per identità
o timestamp originali. Gli intervalli dei gap usano TEXT decimale a20 cifre,
per consentire query indicizzate esatte. Riferimenti UTC: differenza signed
in microsecondi; assenza UTC resta null, mai receive-time come tempo evento.

Pacchetti e byte originali immutabili; dedup per identità chunk e sequenza nel
boot, conflitti conservati separatamente. Reassembly ricostruita dal DB,
senza accumulatori RAM per dispositivo. Prevale la revisione più alta con
riepilogo: un orphan superiore non cancella un riepilogo inferiore utile.
Metadati discordanti, conteggi incoerenti o conflitti rendono l'interpretazione
inaffidabile. I quattro flag trasporto/cattura/replay/analisi sono distinti.
Una summary isolata può sostenere analisi descrittive, ma non una cattura completa.

`replay_possible` resta false: il backend esporta e ordina osservazioni originali,
ma non include un esecutore certificato del detector firmware. Disponibilità
delle evidenze raw separata dall'eseguibilità deterministica del detector.
Nessuna ricostruzione di campioni persi. Unknown schema/enum vengono conservati
diagnosticamente, senza interpretazione arbitraria. Retention finita dei
diagnostici, job conclusi e pacchetti orphan; riepiloghi ed evidenze associate
restano auditabili. Cleanup a lotti bounded, timeout configurabili.

## Viaggi fisici

Nuova identità fisica separata dai trip legacy, i cui numeri e nomi restano
intatti. Movimento/velocità e RPM validi alimentano UNKNOWN, START_CANDIDATE,
IN_PROGRESS, STOP_CANDIDATE, COMPLETED/PARTIAL. RPM è un indicatore operativo,
non una nuova interpretazione dei codici motore PSA. Stop confermato dopo120s
osservati con RPM0 e velocità≤1; un gap>5s interrompe il debounce. Una fermata
temporanea non chiude il viaggio. MQTT disconnect non cambia il lifecycle.

Il reboot non basta a definire un nuovo viaggio: continuità UTC≤120s e movimento
ai due estremi permettono il collegamento; negli altri casi i segmenti restano
parziali/ambigui e correggibili. Merge manuale conserva gli ID originari e la
loro storia; invalida la corrispondenza dei riferimenti carburante alla cattura.
Associazione eventi tardivi per boot/intervallo monotono, non receive-time.

## Scoring e qualità

Modello iniziale euristico `drivescore-1.0.0`:
`100 * exp(-lambda * sum(penalty[type] * severity²) / valid_driving_hours)`.
Pesi30/25/20/15/10 per smoothness/braking/cornering/energy/drivetrain.
Coefficienti e penalità configurabili; la stessa versione non può cambiare
parametri. Le configurazioni vengono registrate immutabilmente in SQLite.
Nessuna attribuzione di rischio validato. Engine braking probabile e anomalie
ruota/intervento candidato non ricevono penalità automatiche di comportamento.
I loro conteggi rimangono disponibili. I composite sostituiscono i primitive
referenziati; moderate/severe sovrapposti nella stessa manovra non si sommano.

Il rate è un limite inferiore sugli eventi ricevuti, non una stima dei perduti.
Health.available_event_mask è una capacità osservata, non copertura continua.
Il protocollo non fornisce un timestamp finale della finestra health: la sola
session_first_observation_us non consente una percentuale di consegna affidabile.
Questa percentuale resta null anche senza gap osservati. Zero eventi ricevuti
non produce100. Componenti non giustificate restano null; nessuna redistribuzione
silenziosa dei pesi. L'overall resta null con intervallo parziale dei contributi
disponibili: l'API non presenta una falsa completezza sotto QoS0.

Data Quality separata, riferita alle osservazioni ricevute: copertura temporale
di telemetria valida, diagnostica health e frazione chunk. Assenza degli input
necessari produce null, non qualità0 inventata. Cattura fisica parziale,
qualità dei dati ricevuti e consegna totale sono dimensioni differenti.

## Energia, storico e previsioni

Nessuna portata da0x588/0x488 o conversione arbitraria del livello serbatoio.
Provenienza measured/reported/estimated/unavailable esplicita; nel profilo
corrente manca una misura diretta di consumo. Riferimenti manuali esterni
non diventano misure CAN. Modello sperimentale reference-rate-1 richiede almeno
tre riferimenti dichiarati corrispondenti alla cattura; Energy Score resta
indisponibile senza validazione. Nessun valore storico di esempio preinserito.

Feature/rule/model versionati. Raccomandazioni da ripetizioni osservate e trend
descrittivi su rate validi, senza training label inventate, accuratezza o risparmi
dichiarati. Priorità alla sicurezza. Confronti percorso su campioni GNSS interni
ordinati, tolleranza75m, direzione, overlap e gap originali; endpoint comuni non
bastano. Segmenti simili esposti separatamente dalla confrontabilità del viaggio.
Parzialità e risultati obsoleti escludono un benchmark completo.

Job storici persistiti, recuperabili e bounded128; un worker distinto dall'ingest,
notifiche coalescenti30s con coda dirty bounded e backpressure osservabile.
Letture osservazioni a pagine250, write brevi per segmento/proiezione. Liste/API
paginate; massimo10000 eventi e10000 punti per proiezione, troncatura esplicita
e score non utilizzabile se il limite eventi è raggiunto. I byte originali
restano nel database per query successive. Nessun rescore storico sincrono HTTP.

## GUI

Pannello integrato nella Live CoolAdmin, sorgenti in gui/wave/src e rigenerazione
tramite build.mjs. Nessuna nuova libreria grafica o icona: icone CoolAdmin e
MapLibre/Chart.js già esistenti. Timeline paginata, dettagli/presenza/qualità,
grafici di campioni decimati con gap, frame originali, storico e confronto,
riferimenti manuali, confini/merge e job. Marker solo per GNSS dello stesso boot
osservato entro3s prima dell'evento; nessuna coordinata sintetica. La selezione
passa la mappa in esplorazione libera. Debug/Backup preservato.

# Contratto radio-diagnostics-v1

Data:2026-10-04. Stato: legacy v1; completamento WI-062/063/064 invalidato dalla richiesta utente.

Questo contratto descrive il codice v1 esistente, conservato per compatibilita.
Non e il contratto completo della rete mobile richiesta. WI-065 definira
radio-v2 e generatori, poi WI-066/067/068 aggiorneranno tutti i componenti;
WI-069 verifichera il percorso effettivo. [ADR-0039](../adr/0039-mobile-network-visible-end-to-end.md).

## Wire, identita e compatibilita

Nuovo `proto/radio_diagnostics.proto`, package radio, envelope versione1.
Trasporto Protobuf binario in HEX; MQTT `<snapshot_topic>/radio`, separato da
snapshot. Cap512 byte binari/1024 caratteri HEX, nessun campo ripetuto
o testo arbitrario. Device ID ASCII ammesso come snapshot, max31 caratteri.
Binding C/Python, bound e golden devono essere generati e verificati.

| Campo envelope | Tipo / significato |
|---|---|
| schema_version | uint32, esattamente1 |
| device_id | string bounded31, stessa identita snapshot |
| boot_id | uint64 nonzero, generato all'avvio ESP |
| diagnostic_id | uint64 nonzero crescente per tentativo di publish, riservato prima dell'upload |
| created_uptime_ms | uint64, creazione del contenuto immutabile |
| rf | messaggio singolo RfObservation, obbligatorio anche se mai osservato |
| registration | messaggio singolo RegistrationObservation |
| last_loss | messaggio opzionale LastLoss, max una loss |
| health | messaggio singolo RadioHealth |

ID diagnostico consumato anche se invio ambiguo; non reinviare bytes cambiati
con stesso ID. Esaurimento uint64 disabilita nuovi invii, conta errore saturato.
Nessun reset ID/Boot ID nelle recovery. API serializza tutti gli uint64 come
stringhe decimali, anche contatori; campi uint32/codici come numeri.

## Osservazione RF e qualita

| Campo rf | Tipo / regola |
|---|---|
| has_observation | bool, query CSQ completa e sintatticamente valida acquisita almeno una volta |
| observed_uptime_ms | uint64, inizio query; zero canonico se has_observation=false |
| rssi_code | uint32:0..31 o99;99 canonico se mai osservato |
| ber_code | uint32:0..7 o99;99 canonico se mai osservato |
| invalidated_by_loss | bool, misura corrente invalidata da loss successiva o concomitante |
| last_attempt_status | enum NEVER, OK, ERROR, TIMEOUT, LINK_LOST, INVALID_RESPONSE |
| has_attempt | bool; false implica status NEVER e attempt_uptime_ms=0 |
| attempt_uptime_ms | uint64, inizio ultimo tentativo; distinto dalla misura valida conservata |

Sintassi completa `+CSQ: rssi,ber` con terminazione AT validata; consentire
spazi ASCII, rifiutare extra token, overflow, segni e valori fuori dominio.
Errore sintattico/AT non sostituisce l'ultima osservazione valida con zero.
Risposta99 e un successo di query, non una misura RSSI valida. RSSI e BER
sono validati separatamente: BER99 non invalida RSSI valido.

API deriva RSSI quality: UNAVAILABLE se mai osservato o codice99; STALE se
invalidated_by_loss, ultimo tentativo non OK o eta>=15000ms; altrimenti VALID.
Eta calcolata da created_uptime_ms-observed_uptime_ms, mai dal tempo ricezione.
Temporalita impossibile e rifiutata (osservazione/tentativo non oltre creazione).
Non rinfrescare cache solo per publish/recovery; nuovo CSQ valido rimuove
invalidated_by_loss. Backend conserva qualita all'acquisizione del diagnostico;
UI live aggiunge il tempo trascorso dopo ricezione per far scadere la vista,
senza presentarlo come clock ESP sincronizzato. Offline ricevitore rende la
scheda non attuale anche se l'ultimo codice era forte.

RSSI1..30: dBm=-113+2*code. Codice0: <=-113dBm;31: >=-51dBm;99: null.
API espone rssi_dbm (valore o limite), rssi_relation EXACT/AT_MOST/AT_LEAST
oppure null e quality. Zero non viene usato per valori assenti. BER resta codice
con intervallo descritto dal manuale; non inventare percentuale puntuale.
Campi RSRP/RSRQ/SINR non previsti nella v1: CPSI richiede futura decisione/schema.

## Registrazione e loss

RegistrationObservation: `has_observation` bool, `status` uint32 CEREG ammesso
0..7 o11, `observed_uptime_ms` uint64. Se assente: status0/uptime0 canonici
ma API status null. Eta esposta separatamente da RSSI; nessun nuovo polling
CEREG aggiunto a5s, si usano readback/URC validati gia osservati con timestamp.
Stato1/5 indica registrato nell'osservazione, non certifica connettivita MQTT.

LastLoss: `loss_id` uint64 nonzero uguale al contatore cumulativo al momento
della loss, `observed_uptime_ms` uint64, `kind` enum MQTT/PDP/REGISTRATION/MODEM/
PUBLISH_UNCONFIRMED, `phase` enum delle fasi NetworkStateMachine e `at_status`
enum AtStatus, piu `rf_before_loss` RfObservation. Questa copia precede
l'invalidazione della cache corrente; relativi timestamp non oltre loss.
Preservare ultimo evento e sovrascrivere il precedente. Alla saturazione del
contatore conservare il riepilogo precedente, evitando riuso loss_id con
contenuto diverso; invalidare comunque la misura RF corrente. Contare ogni notifica
loss consumata e ogni publish non confermato: non promettere un conteggio di
incidenti fisici unici; se entrambi si verificano si contano due osservazioni.
Riepilogo esposto come ultima osservazione, non timeline completa di tutte le loss.

Health: uint64 saturati `loss_observations`, `query_attempts`, `query_failures`,
`query_skipped_budget`, `diagnostic_attempts`, `diagnostic_unconfirmed`,
`identity_exhausted`; `last_query_elapsed_ms` e `last_diagnostic_elapsed_ms`
uint32 saturati, `phase` enum e `retry_failures` uint32 saturato. Nessun contatore
certifica consegna QoS0. Durata ultimo invio riguarda un tentativo concluso
prima della creazione del messaggio, non l'invio che contiene il campo.

## Scheduler e limiti

Poll minimo5000ms, TTL15000ms, query budget200ms, errore backoff30000ms.
Query ammessa solo online dopo snapshot riuscito, GNSS dovuto prioritario,
UART idle/sincronizzata e residuo>=250ms. Se manca budget saltare senza burst.
Mai durante recovery/offline: il riepilogo loss conserva l'ultima RF nota,
non misura la potenza nel periodo senza query. Query e invio extra non nella
stessa finestra snapshot. Diagnostici max1/5000ms usano scheduler extra; precedenza alla diagnostica dovuta dopo GNSS, max un extra per finestra.
Invio extra>250ms applica cooldown extra10000ms. Timeout/fence MQTT esistenti.

Cache RF, ultimo tentativo, ultima loss, health e staging tutti statici,
RAM aggiuntiva totale<=4096B con buffer Protobuf/HEX/topic inclusi. Nessuna
coda campioni offline. Nessun lock CAN durante I/O o modifica thread CAN.
Payload/staging immutabile fino a risultato/fence; tentativo ambiguo scartato,
successivo diagnostico nuova identita. Primo snapshot dello stesso boot prima
del diagnostico; niente publish diagnostico prima del trip noto al ricevitore.

## Backend, storage e API

HTTP POST `/ingest/radio` con limiti/framing/deadline comuni; MQTT dispatch
topic esatto radio nella stessa coda bounded, cap specifico1024HEX.
Validare versione, identita, codici/enums, temporalita e canonico Protobuf
secondo policy corrente; no tag sconosciuti o alias fuori range. Boot sconosciuto:
409 unknown_trip, contatore, nessuna creazione trip o coda orfani.

Raw bytes e valori derivati conservati in record diagnostico collegato al trip;
chiave unica `(device_id,boot_id,diagnostic_id)`. Duplicato identico idempotente,
stessa identita/contenuto diverso409 conflict atomico. Arrivo fuori ordine
non retrocede ultimo diagnostico o latest snapshot. Migrazione da schema3
versionata con backup coerente, verifica integrita/FK e rollback; nessun backfill RF.

GET `/devices/{device}/radio`: boot_id/trip_number richiesti, from/to_uptime_ms
opzionali, limit default100/max1000, cursor opaco per `(created_uptime_ms,id)`.
Risposta items/next_cursor e latest del trip (indipendente da filtri/cursor); ogni item include identita, tempi, raw RF, fisici,
qualita, registrazione, riepilogo last_loss e health. Trip esistente senza dati:
items vuoto, non zero RSSI. Tempo uint64 ordinato lossless come storage live.

## Dashboard e classificazione indicativa

Pannello opzionale, nessuna richiesta radio fino all'apertura. Finestra60s sul
publish selezionato o intervallo manuale, pagine500 sostitutive, max500 record
radio conservati e256 punti grafici dichiarati; nessuna cache viaggio intero.
Polling massimo1/5s, abort/generazioni per contesto e seek, uint64 esatti.

Per RSSI VALID adottare classi UI locali: codice0..9 Debole,10..19 Medio,
20..31 Forte. Sono intervalli indicativi di visualizzazione, non soglie LTE
universali, percentuali o predizioni disconnect. Mostrare sempre codice,
dBm/limite e unita, con legenda delle classi. STALE/UNAVAILABLE disattivano
il giudizio sul segnale corrente, rendendo leggibile l'ultima misura con eta.

Punti discreti senza interpolazione nei buchi; confrontare snapshot e
riepilogo ultima loss con timestamp ESP. Ultima loss ripetuta fra diagnostici
non produce marker duplicati e non viene spostata al tempo di ricezione.
Storia prima/durante offline sconosciuta: no misure inventate. Nessuna scritta
che dichiari segnale debole causa certa. Vecchi trip mostrano assenza diagnostica.

## Rollout e test

WI-062 implementa ricevitore/API/schema/binding Python prima del producer.
WI-063 implementa producer e binding C, default `WAVE_RADIO_DIAGNOSTICS_ENABLED=0`,
build ON/OFF e wire indipendente. WI-064 implementa UI dopo API. ON fisico dopo
backend compatibile e gate elettrico WI-048; WI-049 verifica CSQ/transcript,
budget200ms, confronto costi/cadenza CAN/GNSS e scenari RF/recovery.
Nessun claim fisico da test host. Recovery MQTT difettosa resta task distinto.

## Riscontro dashboard WI-064

[ADR-0038](../adr/0038-bounded-radio-dashboard.md):500 record piu riepilogo
proiettato bounded, grafico256 elementi inclusi max64 marker loss. Riepilogo
replay al termine selezionato, nessuna latest futura; tabella qualita storica.
Live aggiunge il massimo fra tempo browser trascorso senza nuovo ID e delta
uptime snapshot-diagnostico, senza assumere clock sincronizzati. Timestamp
RF nel grafico e quello osservato, loss dedup al proprio uptime.

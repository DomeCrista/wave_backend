# Business Logic — regole applicative e loro motivazione

> Legenda: **[C]** confermato dal codice · **[D]** dedotto · **[V]** da verificare.
> Principio guida trasversale: **mai inventare dati**. Assenza ≠ zero, stale ≠
> valido, stima ≠ misura. Quasi ogni regola sotto esiste per questo.

## 1. Identità e deduplicazione dei publish

| Regola | Perché | Dove |
|---|---|---|
| Accettati solo `schema_version` 3, 4, 5; v1/v2 → `unsupported_schema` | contratti ritirati (ADR-0021) | `decoder.validate_envelope` [C] |
| Campi wire sconosciuti/ritirati → `invalid_schema_payload` | evitare dati non interpretabili silenziosamente | `decode_hex_envelope` [C] |
| v3/v4 devono contenere **esattamente** i 20 `RAW_CAN_IDS` in ordine | contratto snapshot raw fisso | `decoder.py`, `dbc_decoder.RAW_CAN_IDS` [C] |
| Duplicato = stesso (device, boot, seq, **raw identico**) → `duplicate`, nessuna sovrascrittura | idempotenza su retry/reset; un payload diverso con stessa identità viene ignorato da `INSERT OR IGNORE` sull'indice unico (device,boot,trip,seq) | `storage.ingest` [C] |
| Nuovo `boot_id` ⇒ nuovo `trip_number` (counter per device); boot noto ⇒ trip più alto esistente di quel boot | il boot ESP è l'identità del viaggio legacy (ADR-0029); niente frammentazione su seq0 tardiva | `storage.ingest` [C] |
| `devices.last_*` aggiornato ad ogni publish accettato | sorgente per lista dispositivi | [C] |
| Topic MQTT binario deve corrispondere a `envelope.device_id` | anti-spoofing/errore di routing | `mqtt_adapter.py` [C] |

## 2. Qualità e freschezza dei segnali

- Qualità DBC [C] (`dbc_decoder.decode`): `OUT_OF_RANGE (3)` se fuori
  min/max DBC; `STALE (2)` se `age_ms >= 2000`; altrimenti `VALID (1)`.
- Frame con DLC corto, ID sconosciuto, layout DBC invalido → nessuna misura,
  solo diagnostica (`dbc_diagnostics` nella risposta ingest).
- Frame più lunghi del DBC → decodificato il prefisso, stato `trailing_bytes` (ADR-0019).
- Mapping semantico: solo righe `status=verified` e `target≠none` in
  `config/telemetry-signals.csv`. **La velocità semantica è un proxy della
  ruota anteriore sinistra** (`P263_VehV_VPsvValWhlFrtL`) [C].
- Estensione `0x56E DRIVER_SELECTED_DRIVE_MODE` (byte1 bit7..6: 0 NORMAL, 1 SPORT,
  2 ECO) applicata **solo se lo SHA del DBC è quello atteso** [C] (`vehicle_signal_extensions.py`, ADR-0062).
- Estensione `0x412 DOORS_STATUS` (bit DBC 51..55, PSA-RE `7.7-7.3` con byte contati da 1; bit a 1 = aperto: 1 guida, 2 passeggero,
  4 post. sx, 8 post. dx, 16 bagagliaio) [C su documentazione, V sull'auto]; stessa condizione sullo SHA.
- Scena 3D: luce dal sole calcolato con orologio del browser, data e GPS (ADR-0097); solo presentazione, nessun dato telemetrico derivato.
- Linee di corsia: `0x42B`/`0x44B` (distanza dal centro auto, sinistra positiva; `DISTANCE_TO_LEFT_LINE` dedotta dai log [D]; tipo b3..b1 e validità DAA b0 del byte 6, validità LKA byte 8 b5; curvatura, derivata e angolo di direzione con curvatura positiva = sinistra [C], angolo dedotto [D]), `0x40B` linee successive (4 byte sull'auto). Dettaglio e verifiche in ADR-0096. La linea senza tipo determinato non si disegna; al suo posto, per le due linee interne, ne compare una simulata bianca e continua piegata dallo sterzo (ADR-0096). Sterzo `0x305` `ANGLE` (positivo = sinistra, ±780° validi, 508° = 35° alle ruote); retromarcia `0x572` `REVERSE_STATUS`.
  Valida = LKA a 1 con dato fresco; il default `0x1FE` è fuori range e non è una distanza. Vedi ADR-0096.
- Luci Live (`LiveModel.currentTrip`/`carState`): anabbaglianti/abbaglianti `0x612 ETAT_FEUX_CROIST/ROUTE`, frecce `0x452 TURN_SIGNAL_STATUS`
  (1 destra, 2 sinistra, 3 entrambe), stop = pedale freno `0x412 P013_MainBrake`: non include frenate automatiche [V]. Il modello accende una luce
  solo con dato fresco. Il lampeggio è generato dal frontend: se il segnale frecce segue il ciclo della lampada può risultare irregolare [V].
- Live: un dispositivo è **online se l'ultimo messaggio ricevuto ha età ≤ 2000 ms**
  (`LIVE_DEVICE_TIMEOUT_MS`, backend e frontend) [C]. Ogni messaggio decodificabile in arrivo (anche duplicato o non salvato)
  riavvia il timer (`TelemetryStorage.touch`, in memoria, fuori dal lock DB); `age_ms` del backend è autoritativo, il frontend
  non lo mantiene più monotono a parità di sequenza. I poll duplicati senza nuovo messaggio non rinnovano la presenza (supera ADR-0084 sul punto dei publish ripetuti) [C].
- Frontend: valore "fresh" solo se `quality==1`, online, età < 2000 ms;
  età avanzata localmente in modo monotono (`LiveModel.quality`, `ObservationClock`) [C].
- Rete mobile / batteria: TTL 15 000 ms; invalidazione sopprime il valore fisico
  ma conserva il raw [C].
- Cinture anteriori: codice 1 = Non inserita, 2 = Inserita; altri codici
  "non definito" (conferma utente, ADR-0068) [C].

## 3. Trip corrente (Live) — `current_trip.py`

- Ricostruzione incrementale per (device, boot, trip) a pagine di 1000 righe;
  finché non completa → `loading: true` e nessun valore mostrato [C].
- **Distanza**: somma delle differenze del contatore `0x38D DISTANCE_ROUES`
  (decimi di metro, modulo 6553.6 m con gestione wrap ≥90%→≤10%). È sempre
  `partial`: il primo valore ricevuto non è lo zero del boot. Intervalli non
  contigui (seq non consecutiva, età invalida, >2 s) vengono **omessi**, non interpolati [C].
- **Baseline carburante**: primo `0x612 INFO_NIV_CARB` valido del trip [C].
- **Stima carburante Live** (`live_fuel.LiveFuel`, WI-121): integra il modello
  utente sui frame raw `0x208/0x38D/0x468` con età < 2 s; un gap di sequenza
  resetta lo stato; parti v5 dello stesso istante rivalutano l'ultimo tratto [C].
- **ID CAN inviati solo alla variazione** (WI-129) [C]: per gli ID fuori da `ALWAYS_SENT_CAN_IDS` l'assenza in un messaggio significa «invariato», non «non ricevuto»: restano **validi finché l'ESP è online** (`retained: true`, qualità 1, `age_ms` sempre vero; il client applica la regola online). Per i 26 ID sempre inviati vale la regola di prima (età ≥ 2 s ⇒ scaduto), quindi bus muto o ECU spenta si vedono ancora. Test: ogni ID letto dal backend (replay, `RAW_CAN_IDS`, consumo) è nella lista.
- **Notifiche** (WI-128) [C]: regole scelte dall'utente (valore del catalogo `notifications.METRICS`, condizione, soglia, importanza, dispositivo, ripetizione) valutate dal backend a ogni messaggio accettato. Parte alla transizione non-vera → vera; con `cooldown_s>0` si ripete finché persiste; mai più di una volta ogni 30 s per regola. Valori assenti/scaduti/invalidati non scattano né azzerano lo stato. La valutazione non può far fallire l'ingest (eccezioni registrate). Modifica di una regola ne riavvia lo stato. Non valutati: eventi senza telemetria (ESP offline).
- **Qualità GNSS** (card «Potenza GPS» di Stato del sistema, `LiveModel.gps`) [C, soglie D]: punteggio 0–100 = media pesata di HDOP (40), satelliti usati (30), tipo di fix 3D/2D (10), PDOP (10), costellazioni con satelliti (10); indicatori assenti escono dalla media; HDOP fa da tetto (`score ≤ punteggio HDOP + 30`); moltiplicato per la freschezza (età fix 2 s → 1, 5 s → 0,6). Barra = punteggio; verde ≥ 70, giallo 40–69, rosso < 40; fix assente/scaduto = 0. Etichetta Ottimo ≥ 80, Buono ≥ 60, Discreto ≥ 40, Scarso. Il dettaglio indica il fattore limitante. Le tacche della card Live GNSS restano basate sui soli satelliti.
- **Salute dispositivo** (WI-127) [C]: `device_health` è validato solo su invarianti rigidi (range, heap/PSRAM ≤ totale, immagine ≤ partizione, enum, timestamp ≤ uptime) ⇒ `invalid_device_health`; un sensore non letto è un dato, non un errore. Valori ESP validi finché l'ESP è online; tensione/temperatura del modulo SIM con TTL 15 s (polling firmware 5 s), invalidate al riavvio del modem (valore soppresso). Assente ≠ zero (CPU 0 % è un valore reale, `None` = non misurato). `firmware_version` viene dal firmware (`git describe`).
- **Titolo Live** (GUI-034) [C]: `trip_name` salvato, altrimenti «Percorso Mattutino» (05–12),
  «Pomeridiano» (12–18), «Serale» (18–22), «Notturno» (22–05) sull'ora locale del browser alla
  partenza (`last_seen_ms − uptime_ms`). Rinomina via `PATCH` esistente (1–80 caratteri).
- **Livello carburante Live** (GUI-034) [C]: litri = `0x612 INFO_NIV_CARB` (passo 0,5 L, stessa
  freschezza degli altri segnali); % = `0x54E FILTERED_FUEL_LEVEL` (byte 7, 0–100, misura dell'auto, ADR-0093).
  Se 0x54E manca o non è valido, % derivata = litri ÷ capacità (44 L, confermata dall'utente), limitata a 100 e
  segnalata se i litri la superano.
- **Tachimetro e contagiri Live** (GUI-047, `gui/wave/src/gauges.js` `PRESETS`) [C]: valori da `metric('speed'|'rpm')` con `quality()`; assente ⇒ «—», non fresco ⇒ card attenuata. Scale **di sola presentazione [D]**: 0–220 km/h (soglia 130 evidenziata), 0–7000 giri, giallo ≥ 5000, rosso ≥ 6000, spie di cambiata 4500–6000. Non sono limiti del motore né dell'auto.
- **Marcia consigliata Live** (GUI-044, `live-model.js` `gearAdvice`) [C]: marcia = `0x348 P152_Gearbx_stGear` (marce 1..6, altri valori «—»). Solo con marcia, giri e velocità freschi: ≥ 2500 giri ⇒ marcia +1 ▲; ≤ 1200 giri e ≥ 10 km/h ⇒ marcia −1 ▼. **Dedotta dal browser, soglie non validate** [D]: non è il consiglio dell'auto. Solo presentazione, non salvata.
- Cache LRU 32 trip; un inserimento con sequenza ≤ cursore invalida la cache [C].

## 4. Modello carburante utente `user_puretech_warm_v1`

Definito in `trip_overview.fuel_rate` [C]:

```
rpm None → None; rpm<300 → 0
torque/pedal None → None
cut-off: pedal==0 && torque<=44 && rpm>950 && speed>10 → 0
air None → None
L/h = 0.22 + 0.00004936 * max(0, torque-40) * rpm * (air/64)
```
Byte raw: rpm = `0x208[0:2]/8`, torque = `0x208[2]`, pedal = `0x208[3]`,
air = `0x468[2]`, speed = `0x38D[0:2]*0.01`, ruota = `0x38D[2:4]*0.1`.
**Perché separato dal DBC**: è un modello empirico fornito dall'utente,
non validato fisicamente, senza correzione temperatura (ADR-0082/0086). Il
L/100km è esposto solo se carburante e distanza coprono **esattamente lo
stesso tempo osservato**; nessuna integrazione su gap > 2 s [C].

**Picchi nell'overview** [C] (`trip_overview.calculate`): `speed_max_kmh` e `rpm_max` sono il massimo del
minimo tra due campioni consecutivi (un campione isolato anomalo non fa picco);
`fuel.peak_l_per_100km` è il massimo L/100 km su finestre di 30 s con almeno 150 m
osservati (nessun picco a veicolo fermo; un viaggio più corto di una finestra usa il
suo unico tratto). Stesse condizioni del L/100 km medio, stesso modello non validato.

## 5. Driving Events

- **Live** (GUI-034) [C]: mostra solo gli eventi del `boot_id` del publish corrente; marker mappa per
  intensità (wire 3 Severa > 1 Elevata > 2 Moderata) raggruppati per vicinanza in pixel.

- Il backend **non rileva eventi**: li riceve dal firmware (detector v1/v2) e
  li valida/riassembla [C] (`driving_contract.py` docstring).
- 23 tipi evento, gruppi visivi in `driving_events_v2.GROUPS`; tipi 20 e 22
  dichiarati non disponibili/validazione `unavailable` [C].
- Chunking: `revision` 0..2, chunk 0 porta il summary; lifecycle coerente con revision [C].
- `transport_complete` = tutti i chunk della revisione presenti e coerenti.
  `capture_complete` = trasporto completo + conteggi contesto/frame attesi +
  evidenze uniche + nessuna reason in `CAPTURE_BAD` [C].
- `analytics_usable` = summary presente, coerente, nessun conflitto, profilo e
  detector supportati, **revision == 2**, nessuna reason critica [C].
- Conflitti (stessa identità, digest diverso) sono registrati e rendono
  l'evento non usabile; i dati non vengono sovrascritti [C].
- Pending → incomplete dopo `reassembly_timeout_ms` (300 s); le evidenze non
  vengono mai cancellate per scadenza [C].
- Gap di `batch_sequence` = valori non osservati, **non** prova di perdita MQTT (QoS0) [C].
- Location evento: solo fix GNSS dello **stesso boot** con età ≤ 3 s rispetto a `start_us` [C].
- Scoring: `scoring_eligible: false` sempre, motivi
  `detector_not_physically_validated`, `score_model_uncalibrated` [C].

> **Driving v2 [DEPRECATO — ADR-0090]**: la §5 descrive un flusso conservato per i dati salvati, non esteso e non usato dalla GUI.

### 5b. Manovre Driving v3 (WI-122, ADR-0088)

Il firmware (`wave_firmware`, `docs/driving-v3/`) invia **una manovra** per situazione di guida invece di 23 tipi di evento. Il backend non rileva né ricalcola: valida, conserva e presenta [C].

| Regola | Comportamento |
|---|---|
| Tipi / severità | `BRAKING`, `ACCELERATION`, `STEERING`, `JERK`; `LOW/MEDIUM/HIGH` = fasce della soglia del firmware, **non** una probabilità |
| Manovra vs componente | una manovra fonde le componenti entro 1 s; il tipo principale e la severità massima li decide il firmware; il backend mostra tutte le componenti |
| Qualità | `data_incomplete` = `SIGNAL_GAP` o `QUEUE_LOSS`; `missed_samples` = frame persi sui **soli segnali usati** dalla manovra. Un segnale non usato (es. pedale in una frenata) non entra nella qualità della manovra, ma resta visibile come campione `null` nella traccia |
| Traccia | 20 Hz da −2 s a +1 s; `absent` (non inviata o `TRACE_DROPPED`), `pending`, `incomplete`, `complete`; i buchi sono `null`, mai interpolati |
| Posizione | quella del fix GNSS del firmware all'inizio (e fine) della manovra, con età del fix; assente ⇒ flag `NO_POSITION`. Precisione ≈ distanza percorsa in 1 s |
| Tempo | `start_us` = orologio del boot; `utc_start_ms` solo se il firmware aveva un riferimento UTC ≤ 10 min (altrimenti flag `NO_UTC`) |
| Viaggio | una manovra appartiene al viaggio fisico se `start_us` cade nell'intervallo di un suo segmento (stesso boot); non conta due volte se i segmenti si sovrappongono |
| Storico | dal 2026-11-04 (ADR-0089) tile, filtro «Solo con manovre», KPI e overview contano le manovre; gli eventi v2 non sono più mostrati (dati conservati) |
| Punteggio | calcolato nelle statistiche del viaggio (`statistics.drive_score`, §8b, ADR-0092); l'elenco manovre dà solo conteggi (`score: null`) |
| Sequenza | gap di `packet_sequence` = valori non osservati, non prova di perdita MQTT (QoS0) |
| Configurazione | ogni Health porta le soglie in vigore; le manovre citano il `config_hash` (`maneuver_configs`) per sapere con quali soglie sono state rilevate |

## 6. Viaggi fisici (sessionizzazione)

`DrivingAnalyticsService.sessionize` [C]:
- Basato su `driving_trip_observations` (velocità semantica id 2, rpm id 1,
  ruota `0x38D`, GPS valido età ≤ 3 s).
- **Chiusura a quadro spento**: `P372_T15_st` (0x348) fresco (`quality=1`, età < 2 s) `== 0` e auto non in movimento; il viaggio finisce su quel campione. Il segnale vale 0 anche a chiave inserita prima dell'avviamento: senza attività non nasce alcun viaggio (ADR-0091).
- **Chiusura per sosta**: stop osservato = `rpm==0 && speed<=1` per **15 min continui** (`STOP_CLOSE_US`); il viaggio finisce all'inizio dello stop. Motore fermo a quadro acceso (Start&Stop, `P134_Com_stEng=4`) non chiude prima dei 15 min.
- Dopo una chiusura serve attività (`rpm>0` o `speed>1`) per aprire un nuovo viaggio.
- I viaggi `COMPLETED` sono definitivi: il ricalcolo salta i loro segmenti automatici, quindi una regola nuova non li riapre né li unisce. Quelli chiusi con la vecchia regola dei 120 s restano separati.
- Gap > 5 s tra osservazioni → viaggio `partial` e il debounce di stop riparte.
- Segmenti `manual` hanno priorità: le osservazioni al loro interno sono escluse dall'automatico.
- Continuità tra boot: un nuovo boot continua il viaggio precedente se entrambi
- **Unione a richiesta dei viaggi dello stesso boot** (WI-136, ADR-0114): non cambia la sessionizzazione; `trip_boot_merge` lega in ordine di tempo i viaggi non in corso, attivi e non uniti che condividono un boot (limite di sosta facoltativo) e li unisce con `merge` (audit, undo).
  in movimento e la differenza UTC è 0..120 s.
- Stati: `UNKNOWN`, `START_CANDIDATE`, `IN_PROGRESS`, `STOP_CANDIDATE`, `COMPLETED`, `PARTIAL`.

## 7. Storico viaggi: gestione logica (ADR-0077)

- Operazioni: `create, rename, metadata, boundaries, split, merge, archive,
  restore, remove, undo` — sempre **preview → apply** [C].
- Mai modificati: `messages`, `driving_packets`, evidenze, run storici.
  Cancellazione fisica HTTP **ritirata** (`DELETE` → 410) [C].
- Stato logico in `physical_trip_management.status`: `active|archived|removed`.
- Concorrenza: `expected_version` = `boundary_version:revision`; fingerprint
  dei dati sorgente coinvolti; preview valida 600 s; `apply` idempotente
  (`already_applied`) [C].
- Un intervallo già assegnato a un altro viaggio richiede split o
  `transfer_from_trip_ids` esplicito (solo in `create`) [C].
- Undo consentito solo se lo stato attuale coincide con l'`after` registrato [C].
- Ogni modifica di confini mette `capture_status='partial'`, segmenti
  `origin='manual'`, invalida riferimenti carburante (`covers_capture=0`),
  accoda job analytics (max 128) e marca come cambiati gli eventi dei boot coinvolti [C].
- Clock del viaggio: UTC se **ogni** boot ha ≥2 offset UTC con spread ≤ 5 s
  (mediana), altrimenti monotonic (solo se boot singolo); boot sovrapposti → errore [C].
- Categoria dati `with_can` se esiste almeno un frame CAN osservato con età ≤ 2 s
  dentro il viaggio; altrimenti `incomplete`. **Indipendente dal Drive Score** (ADR-0079) [C].
- Nome mostrato: nome proprio del viaggio fisico, altrimenti nome Live (`trip_metadata`) del primo boot, altrimenti `Viaggio {id}`; nome max 160, NFC, niente caratteri di controllo [C].

## 8. Score e analytics

- **Score v1** (`drivescore-1.0.0`, `config/driving-analytics.json`): per
  gruppo `100*exp(-coeff * Σ(severity² * penalty)/ore guida)`; componenti
  senza copertura → `None`; `overall` sempre `None`, esposto come
  intervallo `overall_bounds`. Cambiare i parametri **richiede una nuova
  versione** (altrimenti `ValueError` all'avvio) [C].
- **Score v2** (`drive-score-2-experimental-1`): sempre `status: unscorable`,
  label "Non valutabile" — calibrazione deliberatamente assente [C].
- Eventi "credited": deduplica composite/primitivi e famiglie sovrapposte {1,2},{3,4},{5,6} [C].
- Carburante da riferimenti esterni (`FuelEnergyService`): stima solo con ≥3
  riferimenti che coprono la cattura [C].
- Distanza analytics: delta contatore ruota plausibile (≤ v·dt + 20 m) [C].
- Insights: consigli solo con ≥2 episodi; trend solo con ≥3 punti e ordine temporale certo [C].

### 8b. Drive Score v3 (ADR-0092, `driving_score_v3.py`) [C]

| Regola | Comportamento |
|---|---|
| Modello | produzione **`maneuver-score-1.1.0`** (ADR-0109, `MODEL_11`): punti = peso tipo × punti severità (1/3/7); tasso per 100 km; `100·exp(−tasso/120)`; categorie frenata/accelerazione/sterzata/fluidità/velocità. **JERK peso 0** (vibrazione); **sterzo** dall'accelerazione laterale (< 3 m/s² non conta, 3/4/5 lieve/media/forte); **accelerazione** dalla media sulla durata (< 2,0 non conta, 2,0/2,8/3,6); **velocità** 0,5 punti/min oltre 110 km/h, +2 oltre 130, +4 oltre 150. Il vecchio `1.0.0` (picco/soglia del firmware, scala 60, tetto 2) resta solo come confronto nello score lab |
| Componenti | il più forte conta intero, gli altri 25% |
| Esclusioni | manovre con `data_incomplete` escluse e contate; fiducia bassa se > 50% |
| Non valutabile | nessun pacchetto v3 per i boot del viaggio; viaggio < 2 km e < 5 min. Zero manovre con stream presente = 100 |
| Stato | sempre `provisional` (parametri non calibrati) |
| Giudizio utente | `calm/normal/sporty` per viaggio fisico (`trip_driving_style`), serve a tarare il modello; non cambia il punteggio |

## 9. Label e catalogo

- Label in `config/frontend-labels.json` (sezioni `semantic` 1..5, `dbc`
  `0xCAN:SIGNAL`, `widgets`) e `frontend-labels-uncollected.json` (solo `dbc`).
  Ricaricate ad ogni `/dbc-catalog`; su errore si usa l'ultima versione valida [C].
- Le label **non** cambiano identità, unità o formule (ADR-0060) [C].
- Dropdown Live limitati ai segnali con `collected != false` (CAN ID acquisiti) (ADR-0061) [C].

## 10. Visibilità dispositivi (WI-120)

`config/device-visibility.local.json` → `hidden_device_ids` esclude device da
`/devices` e `/driving/devices`; **i dati restano** e l'accesso diretto
funziona. File invalido → ultimo valore valido [C].
Effetto collaterale [D]: `main.py` usa `list_devices` per il backfill analytics
all'avvio, quindi i device nascosti non vengono notificati all'avvio (verranno
comunque processati al prossimo publish accettato).

## 11. Notifiche esterne e watchdog (WI-131, ADR-0106) [C]

| Regola | Dettaglio | Codice |
|---|---|---|
| Un evento di sistema parte una sola volta | dedup `(kind, event_key)` in `notified_events`; un viaggio ricalcolato non rimanda messaggi | `system_events.py` |
| Primo avvio | i viaggi già presenti sono storia: segnati come notificati in silenzio (`trips_baseline`) | `_baseline` |
| Viaggio partito | trip fisico `IN_PROGRESS` creato da ≤ 15 min; più vecchio = silenzio | `poll_trips` |
| Fix GPS nel «Viaggio partito» | riga «📍 Posizione GPS ottenuta dopo N s dall'avvio dell'ESP» = `gps_acquired_us` più basso (fix valido, non stale, età ≤ 3 s) del boot del primo tratto, anche se precede il viaggio; se all'invio non c'è ancora, la riga si aggiunge al messaggio Telegram (modifica, nessun nuovo messaggio) finché il viaggio è `IN_PROGRESS` ed entro 30 min (`GPS_WAIT_MS`); push e notifica in app restano senza riga (WI-160) [C] | `first_fix_us`, `_add_late_fix` |
| Quando parte l'avviso | subito: secondo campione con motore acceso o movimento, quadro spento o fine di 15 min di sosta fanno aggiornare gli stati e svegliano il monitor (di riserva: analytics ogni 30 s, controllo ogni 5 s) | `driving_service.observe`, `SystemEvents.wake` |
| Commento dell'assistente | scritto 30 s dopo il report (`AI_SETTLE_S`): si salva una volta, i pacchetti in coda devono arrivare prima | `SystemEvents._ai_later` |
| Link dei messaggi | pagine di Next: `/next#/live`, `/next#/trips[/<id>]`, `/next#/spese/fuel/<id>`, `/next#/spese/maint`; anche le push attivate da Next | `telegram.next_path` |
| Push: quale app apre | quella da cui sono state attivate: Next legge `next` (`web_push.NEXT_LINKS`), la webapp classica `url`; una sola iscrizione per browser | `web_push.next_route`, `push-client.js` |
| Viaggio finito | trip `COMPLETED`; silenzio se rumore (< 0,3 km e < 1 min) o unito/rimosso; max 3 report per ciclo | `_finish` |
| Parcheggio | ultimo fix GPS valido del viaggio, link Google Maps | `last_position` |
| ESP offline | nessun dato da ≥ `silence_s` (default 120 s, 30..3600) **e** ultimo viaggio non `COMPLETED`; non oltre 6 h di silenzio; non nei primi `silence_s` dopo un riavvio; ritorno dati = «ESP di nuovo online» | `check_esp` |
| MQTT non funzionante | non connesso/sottoscritto/worker attivo per ≥ `grace_s` (default 60 s); MQTT spento da configurazione non è un guasto; al rientro «MQTT ripristinato» | `check_health` |
| Backend sovraccarico | coda MQTT ≥ 80 % o `lag_ms` oltre budget per ≥ `grace_s` (default 30 s), solo se MQTT non è già caduto | `check_health` |
| Canale | ogni messaggio Telegram passa dall'outbox (retry/backoff, 8 tentativi, errori 4xx definitivi tranne 429); l'ingest non attende mai Telegram | `notification_outbox.py` |
| Valutazione dal messaggio | il messaggio di fine viaggio ha 3 bottoni (😌 Calmo · 🙂 Normale · 🏎️ Sportivo, `callback_data` `st:<viaggio>:<c\|n\|s>`): il tocco salva lo stile come sul sito (`trip_history.set_style`, nota intatta), mette ✅ sul bottone e si può cambiare; solo dalla chat configurata (ADR-0110) | `telegram_bot.handle_callback` |

### 11b. Assistente: eco-guida, percorso e meteo (WI-132, ADR-0110) [C salvo dove indicato]
| Dato | Regola | Dove |
|---|---|---|
| Fermo a motore acceso (`idle`) | auto ferma (< 1 km/h) con giri ≥ 300; litri = tasso del modello di consumo × tempo; CO2 = litri × 2310 g/L (benzina **[D]**) | `trip_overview.calculate`, `trip_digest.build_eco` |
| Start&Stop | giri < 300 con auto ferma, contati solo **dopo** il primo istante di motore acceso e per soste ≥ 1 s; risparmio = tempo × 0,22 L/h × 2310 g/L. Se l'auto pubblica `POWERTRAIN_STATE_CABIN_SIDE` (0x572, valore 3 = motore fermo da Start&Stop) tempo e numero di arresti vengono da quello **[C]**, altrimenti dedotti dai giri **[D]**; la lettura reale del segnale è da verificare su viaggi veri **[V]**. Veicolo spento (chiave) ≠ Start&Stop ≠ motore al minimo: solo il minimo è «motore acceso da fermo» | idem |
| Rilascio | giri ≥ 300, > 10 km/h, tasso 0 (iniezione tagliata): `coasting_percent` del tempo in movimento | idem |
| Oltre 130 km/h | minuti sopra il limite autostradale (`over_130_min`) | idem |
| Temperatura esterna | 0x5B2 byte 2 × 0,5 − 40 °C, scarto fuori da −40..60; media/min/max del viaggio **[V sui dati reali]** | `trip_overview.calculate` |
| Coordinate | partenza e arrivo arrotondate a 2 decimali (~1 km) nel digest; la traccia non esce | `trip_digest._end_points` |
| Percorso abituale | viaggi passati con partenza e arrivo entro 0,03° (~3 km): consumo e durata abituali e differenza % | `trip_digest.similar_routes` |
| Meteo | Open-Meteo sulla zona di arrivo: ora e prossime 12 ore (temperatura, pioggia, condizione peggiore), cache 30 min, errore = assente; `WAVECAR_WEATHER=0` lo spegne | `weather.py` |
| Meteo della scheda Auto (WI-147, GUI-064) | Open-Meteo all'ultima posizione del viaggio più recente; codice WMO → sereno/poco nuvoloso/nuvoloso/coperto/nebbia/pioviggine/pioggia/temporale/neve, intensità dal codice; asfalto bagnato con pioggia adesso o ≥ 0,2 mm nelle ultime 3 ore **[D]**; nei cieli asciutti la copertura misurata pesa più del codice; errore o `WAVECAR_WEATHER=0` = cielo sereno | `weather.py` (`summarise_current`), `car-atmos.js` (`sceneWeather`) |
| Vento nel cockpit e nella scena (GUI-101) | Open-Meteo dà da dove soffia: l'aria va verso `wind_dir_deg + 180°`; rispetto all'auto `rel = verso − direzione di marcia` (GPS del Replay, `course` della Live; senza direzione solo la velocità): \|rel\| ≤ 45° a favore, ≥ 135° contrario, altrimenti laterale (da sinistra se l'aria va a destra); sotto 3 km/h calma; raffiche mai sotto il medio, senza dato 1,5 × il medio; in scena il vento si sfuma come vettore, pioggia ×0,8 fino a 11 m/s, neve ×0,9 fino a 7 m/s, più l'aria della corsa (0,35 × velocità, max 12 m/s; neve 0,3, max 9); con la nebbia la visibilità scende fino al 38 % **[D]** (scelte visive, non misure) | `car-atmos.js` (`windVector`, `windRel`, `gustLevel`, `create`), `next/replay-scene.js` |
| Limite nel tachimetro (GUI-101) | tacca al valore del limite; tratto fra limite e velocità colorato solo con margine `warn`/`bad` (`speedlimit.margin`); limite «incerto» (< 30 km/h) = tacca tratteggiata e cartello attenuato | `next/dash.js` (`speedArc({limit})`), `next/cluster.js` (`setLimit`) |
| Auto che cammina nella scheda Auto (GUI-065) | solo in viaggio e con dati freschi (`liveView().motion`); posa sul pavimento: arco esatto con distanza con segno (retromarcia = negativa) e curvatura `tan(δ)/(2,538 + 0,0053·v²)` senza limite (δ = angolo ruote mostrato, volante 508° = 35°); camera e scritta ferme, si muove il pavimento; «riduci movimento» = fermo | `car208.js` `floorStep`, `floorCurvature` |
| Luci della 208 nella scena | solo da dati freschi della Live (`carState`: stale = spenta); posizioni, direzioni e aperture segnate dall'utente sul modello (`LAMPS`, GUI-066): più sorgenti per luce si dividono l'intensità tarata; frecce a 85 lampi/min con fronti da LED; l'anteprima della scheda accende e non spegne mai una luce reale, resta nella pagina (CAN passivo) | `car-atmos.js` (`blinkLevel`, `mergeLights`), `car208.js` |
| Titolo del viaggio | nome utente › nome Live › `trip_titles` › «Viaggio N»; il modello (campo `title`, stessa richiesta) sostituisce quello automatico («Viaggio serale di venerdì», «Giro …» se partenza e arrivo entro ~3 km), mai il contrario; si salva a fine viaggio anche senza modello (ADR-0111) | `ai_insights.save_title/ensure_title`, `trip_digest.auto_title`, `trip_history.titles` |
| Coaching del viaggio | `coaching.py` (WI-140, ADR-0127): sei abitudini (frenate/accelerazioni/curve decise ogni 100 km, minuti oltre 130 km/h ogni 100 km, motore acceso da fermo %, rilascio %) contro la **mediana dei 10 viaggi precedenti** dell'utente (≥3, viaggio ≥3 km); da migliorare = ≥25 % peggio **e** oltre una soglia assoluta (max 2), forza = altrettanto meglio (max 1); obiettivo = tornare al solito dell'abitudine più peggiorata; andamento con ≥6 viaggi (ultimi 3 contro i 7 prima, ±15 %). la pagina `/coaching` applica la stessa regola a ogni viaggio del periodo (umore del coach: contento ≥70 % in linea o 3 viaggi di fila, preoccupato con ≥2 abitudini da correggere e <50 % in linea) (WI-141); Gemini lo racconta nel campo `coaching` dello stesso commento; soglie scelte con prudenza **[D]** |
| 429 di Gemini | «al minuto» → attesa 15..40 s e un solo nuovo tentativo, modello non esaurito; «al giorno» o incerto → esaurito fino a mezzanotte del Pacifico | `gemini.py`, `ai_insights._try_model` |
| Catena dei modelli | un solo tentativo per modello, nell'ordine della catena: 429/503/504/risposta non valida → si passa subito al successivo, il primo che riesce si ferma (max tentativi = numero dei modelli). Nessun limite di tempo totale per i testi (la pagina mostra «modello N di M»); nessun limite nostro, nemmeno per «Chiedi ai tuoi dati» e «Prova modello»: è **Google a chiudere** una chiamata lenta, con la scadenza `X-Server-Timeout` = `SERVER_TIMEOUT_S` 600 s mandata esplicitamente (504 `DEADLINE_EXCEEDED` → modello successivo); il socket aspetta `TIMEOUT_S` = 660 s solo contro connessioni morte (2026-11-21: prima i due valori coincidevano e la scadenza totale di 45 s di «Chiedi» non era più applicata). Token di output 8192 (il ragionamento conta: con 2048 i modelli recenti finivano in `MAX_TOKENS`) | `gemini.py`, `ai_insights._generate`, `_try_model` |

## 13. Manutenzione programmata (WI-137, ADR-0115) [C]

| Regola | Dettaglio | Dove |
|---|---|---|
| Km correnti | contachilometri CAN `0x552` (ultimo valore valido), altrimenti lettura manuale + km dei viaggi successivi; senza fonte la scadenza a km non si calcola | `maintenance.odometer` |
| Scadenza | per ogni voce, km e/o mesi dall'ultimo intervento: `overdue` se uno dei due è passato, `soon` entro `warn_km` (1000) o `warn_days` (30), altrimenti `ok`; senza ultimo intervento `unknown` (nessuna notifica) | `maintenance.evaluate` |
| Ultimo intervento | ultimo registro attivo della voce; in mancanza la base manuale; cinghia: 0 km da nuova e data dall'immatricolazione; revisione: 48 mesi dall'immatricolazione, poi 24 | `maintenance.status` |
| Previsione | dalla media km/giorno degli ultimi 90 giorni (almeno 7 giorni di finestra) | `maintenance.km_per_day` |
| Tagliando | la voce madre registra anche le figlie (olio, abitacolo); il costo è solo sulla madre | `maintenance.create_log` |
| Notifiche | una per voce, stato e ultimo intervento, ogni 10 minuti al massimo | `maintenance.check` |
| Costi | gli interventi con costo entrano nella sezione «Manutenzione» di `/costs`, mai nei totali del carburante | `maintenance.cost_summary` |
| Natura | intervalli tipici Stellantis, da confermare sul libretto **[V]**; contachilometri CAN non verificato sui dati reali **[V]** | |

## 12. Rifornimenti e costo dei viaggi (WI-135, ADR-0113) [C]

| Regola | Dettaglio | Dove |
|---|---|---|
| Rilevamento | livello `0x612` (0,5 L): mediana delle ultime 5 letture valide del ciclo prima vs mediana delle prime 3 dopo `settle_ms` (1 s) dall'inizio del ciclo seguente; rifornimento se la differenza è ≥ soglia (4 L). **Anche dentro un ciclo** (pieno a quadro acceso): mediane di blocchi di 30 letture; salita ≥ soglia sulla mediana degli ultimi blocchi (max 12) e poi stabile (±1,5 L) = rifornimento; l'ondeggiamento del galleggiante in marcia non lo attiva | `refuels.Tracker` |
| Avviso Telegram | alla rilevazione automatica (solo se avvenuta nelle ultime 6 h) arriva «⛽ Rifornimento rilevato» (litri, distributore, prezzo, costo) con **✅ Conferma** (`status` = confirmed, callback `rf:<id>:ok`) e **✏️ Modifica** (link `/costs?device=…&refuel=<id>` sull'URL pubblico, altrimenti LAN; la pagina apre il modulo di modifica); tipo `refuel_detected` attivabile in Notifiche; un rifornimento scartato dal sito non si riconferma dal bot | `refuels._announce`, `telegram_bot._confirm_refuel` |
| Posizione e confidenza | ultimo fix GPS prima della riaccensione (altrimenti il primo dopo); confidenza bassa se mancano GPS o ci sono altri cicli tra le due letture | `refuels._context` |
| Prezzo | impianto più vicino entro 150 m con prezzo self benzina; ultimo prezzo comunicato prima del rifornimento; non si prezzano rifornimenti più vecchi di 3 giorni | `fuel_prices.candidates`, `refuels._price` |
| Costo viaggio | FIFO sui lotti (litri, prezzo); litri del viaggio = stima del modello utente; riallineamento dei lotti al livello misurato a ogni rifornimento; viaggi prima del primo rifornimento senza prezzo; litri senza prezzo = costo parziale | `fuel_costs.fifo` |
| Natura | il costo è una **stima** (consumo non validato, KNOWN_ISSUES F3, e prezzi dichiarati dai gestori) | |
| Previsione del mese (WI-144, ADR-0129) | finora = viaggi del mese (costo FIFO, o litri × prezzo se il FIFO manca); resto del mese = km medi **per giorno della settimana** nelle ultime 8 settimane (o dal primo viaggio; servono ≥ 14 giorni e ≥ 5 viaggi), meno quanto già fatto oggi; litri = km × consumo medio degli stessi viaggi (≥ 20 km); € = litri × prezzo dell'ultimo rifornimento con prezzo (altrimenti €/L pagato nei viaggi degli ultimi 60 giorni). Fascia = quartili 25/75 dei km delle settimane intere (≥ 3) rapportati alla media. Confronto col mese scorso sul costo **[C]** | `month_forecast.forecast`, `CostService.forecast` |

## 15. Cambi di dato a schermo (GUI-070, ADR-0139) [C]

In Next un numero scorre dal valore mostrato a quello nuovo **solo fra due dati veri** e con i decimali che il dato ha già; «—», orari, date, marce e testi che cambiano unità passano di colpo. Durata: tempo fra due arrivi (0,25–1,1 s), 0,65 s se rari. È presentazione: il DOM ha subito il valore vero, i dati non si interpolano.

## 14. Replay del viaggio in Next (GUI-069, ADR-0138) [C]

| Regola | Valore | Dove |
|---|---|---|
| Valore al cursore | in linea retta fra due campioni distanti al massimo 2,5 s; la marcia non si interpola; oltre un buco (> 3 s) nessun valore | `replay-model.js` `valueAt`, `collect` |
| Manovra o momento scelto | il cursore va 3 s prima e parte | `leadIn` |
| Momenti salienti | velocità massima (≥ 5 km/h), giri massimi (≥ 1500), la manovra più forte per tipo (gravità, poi picco), soste ≥ 45 s (3), tratto più lungo senza soste ≥ 5 min, cambi di corsia (i 6 più veloci), buchi ≥ 10 s (2) | `highlights` |
| Solo i momenti | spezzoni da 3 s prima a 3,5 s dopo, uniti se distano meno di 1 s; soste, tratti e buchi esclusi | `reel` |
| Linea di corsia valida | qualità 1, distanza fra −1,6 e 5,4 m dal proprio lato (8,16 = nessun dato), tipo noto | `replay-lanes.js` `observations` |
| Stessa linea | osservazioni a ≤ 2,6 s e ≤ 1,15 m dal previsto, anche attraversando il centro dell'auto | `trackLines` |
| Cambio di corsia | la linea passa da oltre 0,35 m da un lato a oltre 0,35 m dall'altro in ≤ 12 s, sopra 20 km/h | `laneChanges` |
| Linea stimata | solo con l'altra vista e una larghezza misurata (2,3–5 m) entro 160 m (mediana delle 9 più vicine); sempre marcata «stima»; larghezza e posizione in corsia solo con due linee viste | `lane`, `now` |
| Forza laterale | velocità × rotazione del percorso (stima); senza percorso GPS assente, non zero | `replay.js` `forces` |

## Fantasma nel replay (GUI-095, WI-171, ADR-0157) [C]

| Regola | Valore | Dove |
|---|---|---|
| Viaggi confrontabili | stessi estremi (entro ~3 km, `SAME_ROUTE_DEG`) e lunghezza entro il 30 % (almeno 1 km di margine); il viaggio stesso escluso; almeno 1 km | `ghost.py` `candidates` |
| «Il più veloce» (predefinito) | durata minima tra i viaggi con copertura CAN ≥ 50 %, altrimenti tra tutti | `ghost.py` |
| «Il più parsimonioso» | l/100 km stimato minimo, solo con copertura CAN ≥ 50 % (stima del modello, non misura) | `ghost.py` |
| Posizione del fantasma | stesso tempo dalla partenza del viaggio; fermo alla partenza prima del primo fix e all'arrivo dopo l'ultimo; ferma dopo un buco GPS > 30 s o un salto > 250 km/h | `ghost.js` `at` |
| Distacco | alla stessa **frazione** del percorso (distanza cumulata / totale GPS, così tracce di lunghezza un po' diversa arrivano insieme): `tempo del replay − primo istante in cui il fantasma raggiunge quel punto`; + = dietro, − = avanti; dopo l'arrivo del fantasma continua a crescere | `ghost.js` `gap` |
| Disponibilità | non sui viaggi molto lunghi caricati solo in parte (`loadedTo`); senza GPS o senza altri viaggi il pulsante lo dice | `ghost.js` |

## Link condivisi (WI-149, ADR-0140) [C]

| Regola | Valore |
|---|---|
| Cosa apre | solo la risorsa della riga in `share_links`: un viaggio o la Live del viaggio in corso |
| Live: creazione | serve un viaggio aperto (quello dell'ultimo tratto di `devices.last_boot_id`, non `COMPLETED`, dati da meno di 15 min); il viaggio risulta aperto pochi secondi dopo l'avvio del motore (ADR-0145) |
| Live: fine | viaggio `COMPLETED`, unito o rimosso; l'avvio in corso appartiene a un altro viaggio; 15 min di silenzio; 24 h. Semafori e `STOP_CANDIDATE`/`PARTIAL` non chiudono. Definitiva |
| Live: dati | solo se boot e uptime appartengono al viaggio; valori freschi (< 2 s o `retained`) |
| Viaggio | scadenza 24 h, 7 giorni (predefinita), 30 giorni o nessuna; chiuso se il viaggio è unito o rimosso; un viaggio in corso non si condivide come viaggio |
| Limiti | 50 link attivi; aperture contate al massimo una al minuto; tile solo vicino al percorso e 400 scaricate per link (+1/s) |
## Freni, percorsi abituali e punti critici (WI-151/152/153, ADR-0142) [C]

| Regola | Valore |
|---|---|
| Pressione freni | `0x3CD` byte 5–6 (PSA-RE MASTER_CYLINDER_PRESSURE): `raw×0,1−55` bar, `0xFFF` non valido, `0x226` = 0 bar; nel DBC del repo il campo resta senza unità (B0) |
| Frenata | parte a ≥ 2 bar con l'auto ≥ 3 km/h, finisce sotto 1 bar o sotto 1 km/h; pausa > 2 s = fine e nessuna integrazione; pressione da fermi = tenuta, non frenata |
| Classi | dolce picco < 10 bar, decisa 10–25, forte ≥ 25 (≈ p97 reale); parametri `brake-usage-1.0.0`, provvisori |
| Indice di usura | ∫ pressione × velocità (bar·km) ogni 100 km osservati; in Manutenzione ultimi 30 giorni contro prima (≥ 2 e ≥ 3 viaggi), ±15 % = «come al solito»; **non cambia scadenze né avvisi** |
| Limite | un campione al secondo: picchi sottostimati, nessuna velocità di salita della pressione [D] |
| Cruscotto del replay (WI-155) | «Freno» = percentuale e bar della pressione; 100 % = 50 bar (2 × soglia forte, sopra il p99 di 42) [D]; barra ambra da 10 bar, rossa da 25; sotto 2 bar «rilasciato»; `backend/static/live-model.js` `brakeReading` |
| Percorso abituale | ≥ 2 viaggi da 1 km con partenza e arrivo nella stessa cella da 0,01° o in quella accanto, direzione distinta; mediane sui viaggi con copertura ≥ 50 % |
| Ora migliore | ore di partenza locali; un'ora si confronta se vista in 2 giorni, e serve averne almeno 2 confrontabili; anche l'ora col consumo più basso |
| Nomi dei luoghi | la zona più vicina che copre l'estremità (raggio + 700 m), altrimenti «Luogo A, B…» per frequenza; celle vicine = stesso luogo |
| Aderenza (WI-167) | `signals.grip` della panoramica/riassunto: eventi = flag da 1 a 0, per tipo e indipendenti: `tcs` (0x34D P352, o P147 con P047=5), `esp` (P353, o P147 da sola), `msr` (P047=6), `abs` (0x50D P351, 0 nella copia di analisi; 2 frame su ~117 500 nella copia di produzione del 2026-12-01); conteggio, secondi, interventi con ≤ 3 °C (0x5B2), `points` ≤ 40 (lat, lon, tipo, km/h, °C; privati). Un campione al secondo contro un ESP a 20 ms: interventi brevi persi, durata minima «1 s» → numeri per difetto [C]. Livello `slip` dei punti critici: ESP/ABS gravità 3, trazione 2, freno motore 1 |
| Modalità di guida (WI-168) | `signals.drive_mode`: 0x56E byte 1 bit 6-7 (0 NORMAL, 1 SPORT, 2 ECO, 3 ignorato); per modalità secondi, km e litri (stima del modello utente) sugli stessi intervalli; litri/100 km con ≥ 0,3 km e ≥ 60 s; media fra viaggi = somma litri / somma km (`drive_mode.aggregate`, in `coaching.drive_modes`) |
| Limite di velocità (WI-173, ADR-0159) | `signals.speed_limit` (`backend/trips/signals/speed_limit.py`, `speed_limit-1.0.0`): limite = byte 3 di 0x5F2 letto dalla telecamera, ultimo payload del segmento tenuto (PARTIAL) [C]; ignoto = 254/255/nessun cartello. Oltre il limite sopra max(5 km/h, 5 %), fasce fino a +10 / +10–40 / oltre +40; dopo un calo i primi 150 m non contano; l'eccesso dopo un calo resta in sospeso finché la velocità non scende entro +10 km/h dal limite, altrimenti dopo 400 m il tratto è «limite dubbio» fino al cambio successivo; sotto 30 km/h (10, 20) l'eccesso è sempre dubbio (tarato sulla copia di produzione: eccesso dove OSM ha un limite più alto 1971 → 646 s, dove OSM coincide 6577 → 5632 s) [D]. Punti dei tratti oltre (≤ 40, i più gravi) solo in `signal_points`. **Non entra nello score** (ADR-0159). Analisi: `docs/analysis/speed-limit-camera-re.md` |
| Limite successivo (WI-176, ADR-0161, GUI-099) | Replay: prossimo cambio dalla linea del viaggio (`…/speed-limits`), metri dalla distanza della velocità delle ruote; Live: punti di cambio di `speed_limit-1.1.0` (lat, lon, limite, direzione ≥ 20 m di spostamento) raggruppati in celle di 30 m, ±30°, stesso limite, ≥ 2 viaggi e maggioranza; primo cambio davanti entro 1 km (cono ±30°, scarto laterale ≤ max(50 m, ¼ della distanza)), mai il limite di adesso; testo «probabile … (da N viaggi)» [C] |
| Margine dal limite (GUI-099) | `speedlimit.js margin`: nei limiti o entro max(5, 5 %) = neutro, fino a +10 oltre la tolleranza = ambra, oltre = rosso, limiti < 30 = «limite incerto» [C] |
| Punti critici | celle da ~150 m; livello `speeding` (WI-173) dai `signal_points.speed_limit`, gravità 1/2/3 per fascia, spento di base; manovre con fix ≤ 3 s e HDOP ≤ 5 (tipi dai componenti, gravità massima per tipo) + frenate forti dei digest (≥ 40 bar = forte); JERK escluso di default; «ricorrente» = in 2 giorni diversi, ordinati per giorni, numero, gravità |
| Riservatezza | posizioni delle frenate forti (4 decimali) solo in `brake_points`, fuori dal digest pubblico: mai all'assistente, ai link condivisi, a Telegram |
| Mappa di calore (WI-162, ADR-0148) | tracce dei viaggi completati da `driving_trip_observations`: fix ≤ 3 s dalla lettura, dentro il segmento, mai ripetuto; linea nuova dopo 3 s senza fix o oltre 250 km/h tra due fix; Douglas–Peucker 12 m, 5 decimali, max 60 000 punti; periodo dalla partenza del riassunto (senza riassunto: creazione del viaggio, **[D]** approssimata); solo nel sito, mai all'assistente né ai link condivisi |

## Zone / geofence (WI-150, ADR-0141) [C]

| Regola | Valore |
|---|---|
| Quando si valuta | a ogni messaggio accettato (`service.ingest_hex_details`), dopo le regole di notifica; mai un errore verso l'ingest |
| Fix usabile | `fix_valid`, non `stale`, età ≤ 3 s, HDOP ≤ 5 se valido, non (0, 0); stesso `fix_uptime_ms` dello stesso boot = ignorato |
| Dentro / fuori | dentro se distanza ≤ raggio; se era dentro, resta dentro fino a raggio + margine (15 %, 30–150 m) |
| Passaggio | due fix diversi di seguito concordi; il primo stato di una zona (nuova, spostata, riattivata) è silenzioso |
| Avviso | eventi di sistema `geofence_enter`/`geofence_exit` + interruttori della zona; testo con il nome e, alla partenza, la durata della sosta (se l'arrivo era stato visto) e il link alla mappa |
| Limiti | raggio 100 m–20 km, 50 zone, 1000 passaggi, 64 dispositivi in memoria |
| Non vede | i passaggi a quadro spento: l'ESP non manda la posizione |

## Spia motore e guasti (WI-165, ADR-0151) [C]

CAN passivo: solo frame che l'auto trasmette da sola, nessuna richiesta OBD/UDS. Valutato a ogni messaggio (`engine_health.py`), in memoria; il database si tocca solo al cambio di stato.

| Regola | Valore |
|---|---|
| Spia motore | `0x348` byte 6: bit 2 = accesa (`P344_Com_bMILOn`), bit 3 = lampeggiante (`P345`), bit 1 = errore OBD (`P343`, solo mostrato **[V]**: mai a 1 nei dati reali); spia service `0x588` byte 5 bit 7 (`P288_Com_bSVSLmp`, mai a 1 nei dati reali **[V]**) |
| Test delle spie | all'accensione la spia motore resta accesa 5-6 s (massimo 5,4 s in 53 accensioni reali; con il motore già a >1000 giri durante l'avviamento). Un avviso richiede spia accesa **a motore avviato (giri `0x208` > 400) per `lamp_s` secondi** (30, modificabile 10-300, tempo dell'ESP); il conteggio avanza solo a motore avviato e a campioni ravvicinati (≤ 3 s): la sosta dello Start&Stop lo ferma, non lo azzera |
| Lampeggio | bit 3 per 5 s a motore avviato → «lampeggiante» (più urgente, passa anche da «accesa») |
| Spegnimento | spia spenta per 10 s a motore avviato mentre lo stato salvato è acceso/lampeggiante → avviso di spegnimento |
| Transizioni | si avvisa solo sul cambio di stato (spenta → accesa/lampeggiante, → spenta); lo stato sta in `engine_health_state`: la stessa spia ancora accesa al riavvio non rimanda nulla |
| Registro guasti | `0x48A` «frame 1»: intestazione bit 5-4 = 1, bit 3 = permanente; byte 2-4 = codice letto SAE J2012/ISO 14229 (lettera dai 2 bit alti + 3 cifre esadecimali + tipo di guasto), es. `C07388` → `U0073-88` **[D]**; il «frame 2» porta il contachilometri e non si legge |
| Avviso guasto | un codice **permanente** non visto da 30 giorni (tabella `engine_health_faults`); i codici U (comunicazione tra centraline) restano solo in cronologia: nei dati reali `U1213-81` compare a 43 accensioni su 86 |
| Posizione e km | km dal contachilometri `0x552` visto nel messaggio, posizione dall'ultimo fix valido (≤ 10 min) |
| Non usati | `0x768` (stesso formato del frame 2, un solo valore), `0x788` (ECU assenti, sempre 0 **[V]**), `0x4C8` (sempre 0) |
| Limiti | snapshot ~1 al secondo: eventi brevi sottostimati; 500 eventi e 200 codici conservati, 64 dispositivi |

## Scheda «Grafici» del viaggio (GUI-100, WI-177, ADR-0162) [C]

| Regola | Valore | Dove |
|---|---|---|
| Intervalli | larghezza = durata / 600 arrotondata al secondo (minimo 1 s); media, minimo e massimo; nessun campione = `null` | `signals/charts.py` |
| Categorie | marcia (P152 1–7, altro = nessuna), modalità, limite tenuto fino al cartello dopo (0 = fine limite): il valore più frequente | `signals/charts.py` |
| Buco | più di 2 s fra due acquisizioni; disegnato tratteggiato, nessuna linea attraverso | `charts.py`, `trip-charts.js` |
| Consumo istantaneo | L/h ÷ km/h × 100 solo sopra 5 km/h (massimo 60) | `trip-charts-model.js` `prepare` |
| Oltre il limite | velocità media dell'intervallo > limite + tolleranza (5 km/h fino a 50, poi 10 %), solo limiti ≥ 30 | `overRuns` |
| Distribuzioni e consumo per fascia | pesati sul tempo dei campioni grezzi (metà del passo verso ciascun vicino, niente oltre 5 s in più del passo); L/100 km solo con ≥ 0,2 km nella fascia | `weights`, `histogram`, `speedBands` |
| Rapporti del cambio | mediana di km/h ogni 1000 giri per marcia, solo sopra 8 km/h e 800 giri | `gearRatios` |
| Grafici congiunti | calcolati sul tratto ingrandito della cronologia | `board.range`, `board.samples` |

## Coppe dei viaggi (WI-161, ADR-0147) [C]

| Regola | Valore |
|---|---|
| Da dove | riassunti dei viaggi completati e validi (`trip_digests`), mai salvate per viaggio: retroattive, ricalcolate se un viaggio cambia |
| Standard | 32 in 6 gruppi (`achievements.STANDARD`): distanza 50/150/300 km, 2 ore, weekend ≥ 30 km, partenza 0–5 e 5–7; consumo ≤ 5 L/100 km su ≥ 10 km, ≥ 10 % sotto il riferimento su ≥ 5 km, rilascio ≥ 25 %, minimo ≤ 0,5 min su ≥ 15 min, Start&Stop ≥ 5 min; 0 manovre su ≥ 10 km, ≤ 5 manovre/100 km, freni (≥ 5 frenate, 0 forti, ≥ 80 % dolci), crociera (≥ 20 km, ≥ 30 % sopra 90 km/h, 0 min oltre 130), punteggio ≥ 90 (modello 1.1.0), giudizio «calmo»; ≤ 0 °C, ≥ 35 °C; primo viaggio, 10/50/100/250/500 viaggi, 1000/5000/10000/25000 km; record di distanza e di consumo dal quinto viaggio. Soglie **[D]**, da tarare sui dati |
| Ordine | per partenza; le coppe di storia usano solo i viaggi precedenti: un viaggio nuovo non toglie coppe ai vecchi |
| Dato assente | condizione non soddisfatta, mai zero (riassunti di schema vecchio senza freni/eco/temperatura non vincono quelle coppe) |
| Personali | 1–4 condizioni in AND su 21 grandezze (`METRICS`), `gte`/`lte`/`eq`, livello, attiva/sospesa, max 50 |
| Telegram | evento `trip_achievements` (attivo, Telegram): blocco «🏆 Coppe del viaggio» (max 6 righe) aggiunto al messaggio di fine viaggio, prima del commento; solo viaggi nuovi; `/ultimo` mostra una riga di medaglie |
| Gemini | `coppe_del_viaggio` (nome, descrizione, livello) nei dati del viaggio; una frase nel summary, al massimo due coppe (`PROMPT_VERSION` 8) |
| Avanzamento (GUI-086) | `achievements.PROGRESS` / `condition_progress`: per ogni viaggio 0..1, la bacheca mostra il migliore; vinta = 1, non vinta al massimo 0,99. «Almeno X» = valore/X, «al massimo X» = X/valore, «nessuna» = 1/(1+n), più condizioni = la più lontana (min), sì/no (ora di partenza, giudizio calmo, `eq`) = 0 o 1; storia = totale/traguardo; record = confronto con il migliore precedente; «Polare» da 20 °C (0) a 0 °C (1). Nessun dato = nessun valore (barra vuota, senza %). Scale **[D]** |

Il nome del modello Gemini accompagna ogni testo dell'assistente: «🤖 Assistente · <modello>» su Telegram (commento del viaggio, riepilogo settimanale, `/chiedi`), «Scritto da …» e «Domanda letta da …» in Next (`gemini.model_label`, stessa regola di `model-label.js`).

## Altimetria e copertura rete del viaggio (WI-169/170, ADR-0155/0156) [C]
| Regola | Valore |
|---|---|
| Quota | `gps.altitude_m`, solo fix 3D validi con vdop ≤ 5 e pdop ≤ 6; mediana di 5 campioni; dislivello con isteresi 3 m; barometro `0x588` scartato (passo 15 hPa) |
| Pendenza | finestra 150 m di strada; > 2,5 % salita, < −2,5 % discesa; km, secondi, litri e L/100 km (da 0,3 km) per classe |
| Profilo | `series.profile` ≤ 300 punti `[km, m]`, solo panoramica |
| Misura di rete | conta quando cambia `observed_uptime_ms`; punto ogni ≥ 150 m (max 400); `dbm` e tecnologia in `points` |
| Buco di ricezione | > 5 s fra acquisizioni con auto ≥ 5 km/h, potenza invalidata `NO_SERVICE`, oppure consegna in ritardo > 10 s oltre il minimo del segmento con auto ≥ 5 km/h (ADR-0155) |
| Fra i viaggi | `GET /api/insights/.../coverage`: celle ~250 m dai `signal_points['coverage']` |

## Pressione gomme indiretta, sperimentale (WI-166, ADR-0152) [C, soglie V]
| Regola | Valore | Dove |
|---|---|---|
| Fonte | `0x40D` contatori a 14 bit (fuori DBC, PSA-RE), ~25 impulsi/m, bit di guasto per ruota | `backend/trips/signals/tyres.py` |
| Tratto pulito | 30–150 km/h, volante ≤ 3°, \|accel\| ≤ 0,6 m/s², freno ≤ 2 bar, 0,2–2 s fra frame, nessuna ruota oltre il 3 % dalle altre, entrambi gli estremi | idem |
| Per viaggio | rapporti ‰ sinistra/destra per asse, diagonale, anteriore/posteriore (solo informativo, cresce con la velocità); `measured` da 0,5 km puliti | `signals.tyres` |
| Taratura | «Ho controllato le gomme» → base = impulsi sommati dei viaggi successivi con ≥ 5 km puliti fino a ≥ 50 km | `backend/costs/tyre_check.py` |
| Deviazione ruota | variazione del sinistra/destra del suo asse rispetto alla base, + = gira più veloce (raggio minore) | idem |
| Da verificare | stessa ruota ≥ 1,5 ‰ e diagonale ≥ 0,5 ‰ nel verso atteso in 3 viaggi consecutivi con ≥ 5 km puliti; mai da un viaggio solo; notifica `tyres_check` spenta di default | idem, `system_events.py` |
| Limiti | quattro gomme (o un asse) sgonfie insieme invisibili; relazione bar → ‰ non misurata [V] | ADR-0152 |

## Accesso all'interfaccia Next (WI-146, ADR-0132)

| Regola | Valore | Perché |
|---|---|---|
| Cosa è protetto | tutto il sito; senza sessione pagine → 401 visuale, resto → 401 JSON; liberi ingest del firmware, `/health`, login e file delle app | niente più Basic Auth; firmware e healthcheck invariati |
| «Ricordami» | cookie persistente, sessione 30 giorni dall'ultimo uso | non dover rifare il login (anche nella webapp installata) |
| Senza «ricordami» | cookie di sessione del browser, 12 h di inattività | |
| Rinnovo | al massimo una volta l'ora (una scrittura) | niente scritture a ogni richiesta |
| Tentativi | 5 errori per username o 20 per indirizzo in 15 min → 429 | rallenta i tentativi a forza bruta, ora che il login è esposto senza Basic Auth |
| Cache delle sessioni | 30 s in memoria; uscita, revoca, cambio password e profilo la svuotano | tile e file non aspettano il lock del database |
| Password | 6–256 caratteri, PBKDF2-SHA256 600 000 iterazioni | minimo scelto per la password già in uso; hash lento contro il furto del DB |
| Cambio password | chiude le altre sessioni dell'utente | un accesso rubato non sopravvive al cambio |
| Utenti | solo da riga di comando (`python -m backend.web.auth`) | nessuna credenziale nel repo o nell'ambiente |

## Clima e consumi del viaggio (WI-164, ADR-0150) [C salvo dove indicato]
| Regola | Valore |
|---|---|
| Codice | `backend/trips/signals/climate.py` (accumulatore `climate-1.0.0`, chiave `signals.climate` di panoramica e riassunto), `backend/trips/climate_stats.py` (confronto fra viaggi) |
| Frame letti | `0x3CE` (aria a monte dell'evaporatore byte 1 `×0,5−40`; sonda evaporatore byte 4 bit 2-0 + byte 5 `×0,1−40`, `0x7FF` non valida; portata ventilatore byte 6 + byte 7 bit 7 `×0,5` g/s, `0x1FF` non valida), `0x348` byte 2 pressione refrigerante `raw×11+110` kPa [D: scala PSA-RE, il DBC ha fattore 1], `0x5B2` temperatura esterna, `0x572` Stop&Start. Nessuno nuovo campo nel DBC |
| «Clima acceso» (`ac_s`) | motore in marcia (≥ 300 giri, non fermo da Stop&Start) e sonda ≤ 8 °C e ≥ 2 °C sotto l'aria a monte [D]: indicatore indiretto, ritardo di decine di secondi allo spegnimento; ciclo osservato di circa 14 s (sonda 3 → 6,6 °C poi pressione +60–100 kPa e sonda in discesa) |
| Ventilatore (`fan_s`) | portata > 0: quasi sempre acceso (anche senza raffreddare): solo «ventilazione», non è il clima |
| Compressore a scatti (`duty_percent`) | quota del tempo col clima con sonda in calo di ≥ 0,15 °C tra due campioni [D], solo se ≥ 30 s |
| Litri | `ac_liters` = litri del MODELLO (`fuel_l_h`) durante il regime AC: stima, non il costo del clima |
| Confronto | per regime (fermo / < 50 / ≥ 50 km/h) e stato (con/senza regime AC), solo a motore acceso da ≥ 300 s: secondi, litri, km. Fra viaggi per fascia di 4 °C di temperatura esterna media; affidabile con ≥ 300 s per lato (fermo) o ≥ 1200 s (in marcia) |
| Costo attribuito | solo se l'autotest `idle_cycle` (da fermo, nel regime AC: compressore innestato vs staccato) mostra ≥ 0,1 L/h di differenza; altrimenti `cost.status = not_attributable`, `reason = model_blind`. Sui dati reali (dicembre 2026, 639 s contro 2533 s) la differenza è 0,02 L/h: il modello non vede il compressore, nessun costo dichiarato |
| Limiti | dati solo fra 7,6 e 17,8 °C esterni [V: estate e inverno]; nessuna temperatura abitacolo (`0x58E` e `0x5AE` sempre 0); campionamento 1/s |
| Riservatezza | nessuna posizione; la serie per i grafici (`series`) resta nella panoramica, il riassunto (e Gemini) ha solo i totali, `compare` e `idle_cycle` |

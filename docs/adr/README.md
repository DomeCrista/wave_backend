# Architecture Decision Records

- [0104](0104-car3d-replay-path.md): replay 3D, posa dell'auto dal percorso dell'intero viaggio (GUI-055); la Live resta come ADR-0102.
- [0105](0105-osm-roads-local-extract.md): strade OSM da un estratto locale (riquadro della propria zona) servito dal backend con `/osm/roads`; Overpass solo fuori copertura (WI-130).
- [0128](0128-coaching-page-skeletons-chart-motion.md): pagina Coaching (KPI, grafici, elenchi, coach con popup), skeleton di caricamento condiviso e grafici animati su tutto il sito (WI-141).
- [0127](0127-trip-coaching.md): coaching per viaggio: sei abitudini contro il solito dell'utente (mediana degli ultimi 10 viaggi), obiettivo e andamento calcolati dal backend, raccontati da Gemini nello stesso commento (WI-140).
- [0126](0126-ask-your-data.md): «Chiedi ai tuoi dati», domande in italiano su viaggi, spese e manutenzione: il modello produce un piano, il backend calcola e scrive la risposta (WI-139).
- [0125](0125-server-performance-volume-cache-etag.md): prestazioni sul home server, dati su volume nativo invece del mount 9p, pragma SQLite, cache esatta dei viaggi (`data_version`; dal 2026-11-28 attraversa i commit neutri, WI-156), ETag sugli statici.
- [0124](0124-weekly-summary.md): riepilogo settimanale su Telegram con commento dell'assistente, `/settimana`, card nel dettaglio viaggio e nella Live home (chiude WI-132).
- [0123](0123-system-status-page.md): pagina Sistema, campioni al minuto in `system_samples`, controlli di salute e avviso `disk_low` (GUI-061).
- [0122](0122-vector-map-proxy.md): mappa vettoriale OpenFreeMap (stile, tile, font, sprite) tramite la cache del backend, lista bianca dei percorsi (debito A7, parte due).
- [0121](0121-cleanup-unused-files-and-docs.md): pulizia di dipendenze e file serviti ma inutilizzati, ramo morto e documenti disallineati (A8, A9, B3, D1–D5).
- [0120](0120-trip-favorites-in-database.md): preferiti dei viaggi nel database con migrazione una tantum dal browser (debito F6).
- [0119](0119-map-libraries-served-by-the-site.md): MapLibre e Leaflet serviti dal sito invece che da CDN (debito A7); restano esterne le tile OpenFreeMap.
- [0118](0118-read-pool-and-paged-trip-stats.md): letture pure sui lettori in sola lettura (debito P3) e statistiche della lista viaggi solo per la pagina (P1).
- [0117](0117-assistant-dashboard-call-log.md): cruscotto dell'assistente, registro `gemini_calls` (esito, latenza, token), `/ai/stats`, griglia personalizzabile e label dei modelli (GUI-059).
- [0116](0116-gemini-official-sdk.md): client Gemini con l'SDK ufficiale `google-genai` (API v1beta, un solo tentativo, import al primo uso).
- [0115](0115-maintenance-schedule-and-attachments.md): manutenzione programmata (voci per km/mesi, km dal CAN 0x552), interventi con allegati PDF/foto su disco, sezione separata nei Costi, notifiche e pagina con il modello 3D semitrasparente (WI-137).
- [0114](0114-merge-trips-same-boot.md): unione a richiesta dei viaggi che condividono il boot, con anteprima e `merge` esistente (audit, undo), limite di sosta facoltativo (WI-136).
- [0113](0113-fuel-refuels-and-costs.md): rifornimenti dal salto del livello tra due accensioni (soglia 4 L), prezzo self MIMIT del distributore vicino al GPS, costo dei viaggi FIFO, pagine `/costs` e `/settings` (WI-135).
- [0112](0112-ai-background-job-progress.md): generazione del testo in background con fase reale e tempo usato; un timeout di Gemini passa al modello successivo (WI-132).
- [0111](0111-dynamic-trip-titles.md): titoli dinamici dei viaggi («Giro serale per Moncalieri») nella stessa richiesta a Gemini, tabella `trip_titles`, il nome dell'utente vince sempre (WI-132).
- [0110](0110-assistant-route-eco-weather-telegram-rating.md): assistente con percorso (coordinate ~1 km), eco-guida (Start&Stop, idle, CO2), meteo Open-Meteo e valutazione del viaggio dai bottoni Telegram; sostituisce il divieto di coordinate di ADR-0107 (WI-132).
- [0109](0109-drive-score-1-1.md): Drive Score 1.1.0: JERK a peso 0, sterzo dall'accelerazione laterale, accelerazione dalla media, penalità velocità, scala 120 (WI-133).
- [0108](0108-osm-tile-proxy.md): tile raster OSM tramite il backend con cache e User-Agent (`/map/tiles`), dopo il 403 «tile usage policy» sul dominio pubblico (WI-134).
- [0107](0107-gemini-driving-assistant.md): assistente di guida con Gemini, il backend calcola (digest, profilo, previsioni) e Gemini racconta; free tier con budget e ripiego (WI-132).
- [0106](0106-telegram-notifications.md): notifiche esterne su Telegram (outbox + sender, eventi di sistema, watchdog, comandi con long polling), tutto configurabile dalla GUI (WI-131).
- [0103](0103-sqlite-read-connections.md): letture storiche (replay, overview, notifiche)
  su connessioni SQLite di sola lettura, fuori dal lock globale.

- [0091](0091-trip-close-ignition.md): i viaggi fisici si chiudono a quadro spento
  o dopo 15 min di stop; i viaggi `COMPLETED` sono definitivi (WI-123).

- [0086](0086-live-fuel-user-model.md): carburante Live stimato dal modello
  utente condiviso con lo storico, senza correzione temperatura.

- [0085](0085-live-redesign-device-visibility.md): Live riprogettata nello stile
  dello storico e rimozione reversibile dei dispositivi dai soli selettori.

- [0084](0084-trip-utc-five-seconds-live-timeout.md): date viaggio con spread
  UTC <=5s e stato ESP offline oltre 2s dall'ultimo publish telemetrico.

- [0083](0083-trip-context-grid-navigable-route.md): contesto viaggio in griglia,
  stati italiani e navigazione pan/zoom del percorso raster con fit completo.

- [0082](0082-trip-overview-user-fuel-model-modal.md): modale centrato sopra
  la shell, overview read-only, medie qualificate, modello carburante utente
  senza temperatura e percorso statico osservato.

- [0081](0081-trip-list-columns-minimal-actions-skeleton.md): colonne allineate
  nello storico, icone senza riquadri e skeleton CoolAdmin per i caricamenti.

- [0080](0080-history-search-collection-views-trip-screen.md): ricerca avanzata,
  viste griglia/lista espandibili e schermata viaggio dedicata `/trip`.

- [0079](0079-trip-history-tiles-favorites-can-filter.md): tile storico cliccabili,
  filtro CAN indipendente dallo score, preferiti locali e rimozione confermata.

- [0078](0078-driving-tile-visual-groups-static-map.md): tile Driving sintetiche,
  mappe raster statiche con punto osservato e gruppi visivi senza fusione DB.

- [0075](0075-driving-analytics-qos0.md): DrivingEventBatch1 QoS0, SQLite6,
  viaggi fisici, scoring parziale, provenienza energia e GUI integrata.

- [0074](0074-can-v5-backend-snapshots.md): backend v3/v4/v5, snapshot CAN
  multipart in SQLite5 e proiezione Live per tempo campione.

- [0072](0072-bounded-modem-software-recovery.md): watchdog del progresso
  publish, escalation CRESET e attesa boot modem dopo stallo AT.

- [0071](0071-mqtt-tls-local-provisioning.md): MQTT TLS SIM767XX e avvio
  backend PC da provisioning locale escluso da Git; verifiche e limiti modem.

- [0070](0070-immediate-registration-after-profile-recovery.md): nuova
  verifica rete immediata dopo ripristino APN e tempi MQTT per passaggio.

- [0069](0069-verify-pdp-before-configuration.md): verifica stato e APN
  prima delle scritture, riuso del profilo inattivo compatibile.

Gli ADR registrano decisioni che influenzano più componenti o agenti.

- Non riscrivere un ADR accettato per nascondere una decisione precedente.
- Per cambiare direzione, aggiungere un nuovo ADR che sostituisce quello vecchio.
- Aggiornare l'indice seguente.

## Indice

- `0001-incremental-rebuild.md` — rifondazione incrementale con baseline preservata.
- `0002-passive-can-first.md` — CAN passivo prima di qualsiasi diagnostica attiva.
- `0003-mcp2515-pin-allocation.md` — GPIO10-14 riservati al MCP2515.
- `0004-verified-dbc-semantic-mapping.md` — solo segnali DBC osservati e verificati alimentano lo stato semantico.
- `0005-vehicle-state-quality-store.md` — qualità, sorgente e freschezza esplicite nello stato selezionato.
- `0006-versioned-telemetry-envelope.md` — contratto v1 compatto, versionato e interoperabile.
- `0007-nonblocking-network-state-machine.md` — retry temporizzati e GNSS non bloccante.
- `0008-hardware-derived-device-identity.md` — identità pubblica stabile e configurazione lab separata.
- `0009-gnss-utc-and-network-diagnostics.md` — UTC validato e salute rete nell'envelope.
- `0010-sqlite-ingestion-boundary.md` — pipeline unica, deduplicazione atomica e storage locale.
- `0011-mqtt-runtime-and-bounded-query-api.md` — subscriber configurabile e API read-only bounded.
- `0012-dbc-signal-telemetry-v2.md` — misure DBC osservate in envelope v2, con compatibilità v1.
- `0013-raw-can-frame-telemetry-v3.md` — snapshot raw CAN, decodifica DBC nel backend e hash decoder tracciabile.
- `0014-trip-boundary-by-sequence-reset.md` — apertura di un nuovo trip al cambio boot o reset della sequenza.
- `0015-capture-cadence-and-integrity-fields.md` — publish nominale a 2 Hz, GNSS disaccoppiato e campi di integrità esclusi dalle serie.
- `0016-remediation-scope-and-can-baseline.md` — ciclo di correzioni per componente, MCP2515 8 MHz/500 kbit/s confermati, TLS e storico offline rinviati.
- `0017-passive-can-reception-and-snapshot-delivery.md` — interrupt selettivi, recovery passiva e copia latest-state senza attesa del mutex.
- `0018-monotonic-time-and-task-supervision.md` — osservazioni a 64 bit, età saturate, OBD passivo validato e heartbeat dei task.
- `0019-dbc-prefix-dlc-policy.md` — prefisso DBC completo, trailing byte raw preservati e diagnostica per ingest.
- `0020-pedal-semantics-and-legacy-id-compatibility.md` — P002 resta pedale DBC senza mapping farfalla; ID legacy preservati e validazione fisica distinta.
- `0021-compact-v3-producer-binding.md` — solo contratto v3, campi legacy ritirati e buffer dimensionati dal bound generato.
- `0022-at-transactions-recovery-publish-identity.md` — parser AT bounded, recovery per livello e sequenza riservata prima di ogni upload.
- `0023-gnss-validation-freshness-and-idle-budget.md` — parser GNSS rigoroso, fix/UTC con TTL e polling solo nel budget libero tra publish.
- `0024-persistent-trip-identity-and-storage-migration.md` — identità trip conservate, migrazione versionata una tantum con backup e rollback.
- `0025-mqtt-worker-supervision-and-health.md` - pipeline unica, code bounded, isolamento log e health MQTT/shutdown.
- `0026-bounded-ingest-and-numeric-validation.md` - cap comune HTTP/MQTT, deadline body e validazione numerica prima di SQLite.
- `0027-lossless-sqlite-observations-and-query-budgets.md` - schema storage 2, dizionario DBC lossless, statistiche trip, WAL/FULL e budget query.
- `0028-bounded-dashboard-windows-and-replay-clock.md` - finestre archive/live, mappa incrementale e clock di replay distinto dall'ordine CSV.
- `0029-producer-boot-id-is-trip-identity.md` - viaggio identificato dal Boot ID ESP, senza dipendere dalla ricezione di sequenza zero.
- `0030-observed-pdp-state-before-teardown.md` - PDP idempotente da stato CID osservato e diagnostica terminale modem bounded.
- `0031-reuse-verified-active-pdp.md` - riuso CID1 attivo dopo verifica profilo/APN e readback, senza teardown della PDN LTE.
- `0032-build-identity-and-local-data.md` - versione firmware per commit/digest, controllo generatori e dati locali ignorati senza spostamento.


- `0037-lte-radio-diagnostics.md` - stream RF separato, CSQ/freschezza, ultima loss bounded e rollout ricevitore prima producer.

- `0038-bounded-radio-dashboard.md` - pannello RSSI/loss opzionale, pagine500, uint64, freschezza live/replay e marker senza interpolazione.

- `0039-mobile-network-visible-end-to-end.md` - sostituisce lo scope v1 ADR-0037/0038: rete servente, potenza/qualita LTE, default attivo e verifica end-to-end (WI-065..069).

- `0040-unified-telemetry-power-and-technology.md` - unico payload telemetria v4, solo RSSI e2G/3G/4G, scope aggiornato su richiesta utente.
- `0041-v4-network-storage-and-publish-api.md` - dispatch strict v3/v4, rete nel raw atomico schema4, API publish/Live e dedup legacy preservata.
- `0042-mobile-network-v4-producer-budget.md` - producer v4 default attivo/OFF, CSQ/COPS? bounded, cache separate e budget UART150ms con priorita GNSS.
- `0043-mobile-network-dashboard-clocks.md` - schede RSSI/tecnologia sempre visibili, eta indipendenti monotone Live e immutabili replay, nessuna richiesta rete separata.
- `0044-rssi-visual-strength-indicator.md` - richiesta utente di tacche/testo RSSI, soglie indicative per RAT e stati neutri assenza/scadenza/offline.
- `0045-gps-fix-satellite-indicator.md` - tacche GPS dei satelliti usati, fix2D/3D e HDOP, offline grigio e nessuna potenza GNSS inventata.
- `0046-independent-live-ui-and-debug-backup.md` - nuova UI Live isolata e backup legacy, interpolazione/pagine bounded, twin illustrativo e navigazione GPS.
- `0047-valid-zero-gps-in-track-api.md` - proiezione track preserva (0,0) quando fix valido, no-fix/null e conversioni invariati.
- `0048-current-trip-live-summary.md` - pannello trip, titolo e baseline recuperabili, distanza CAN parziale, consumo differenza livello, protezione da publish storici tardivi.
- [0049-cooladmin-gui-foundation.md](0049-cooladmin-gui-foundation.md) — CoolAdmin base GUI obbligatoria; animazioni/caricamenti e icone incluse, serie GUI proposta. Sostituisce solo la direzione grafica precedente, conserva semantica trip e Debug/Backup.
- [0050-cooladmin-source-build-isolation.md](0050-cooladmin-source-build-isolation.md) — avvio GUI richiesto; sorgenti upstream fissati, baseline preservata e build Pug/Sass isolata verificata.
- [0051-cooladmin-live-layout-components.md](0051-cooladmin-live-layout-components.md) — Dashboard 1, Poppins locale, griglia responsive e icone per ruolo; componenti collegati alle fonti Live esistenti.
- [0052-wave-gui-generated-static-shell.md](0052-wave-gui-generated-static-shell.md) — sorgenti WAVE Pug/SCSS, output generati, manifest statico allowlist e shell isolata da Debug.
- [0053-cooladmin-live-chart-data-adapter.md](0053-cooladmin-live-chart-data-adapter.md) — Chart.js su campioni originali e gap, tabella accessibile, protezione snapshot tardivi e ripristino pagina.
- [0054-live-request-feedback-lifecycle.md](0054-live-request-feedback-lifecycle.md) — busy/skeleton legati alle richieste, retry con snapshot conservato, toast deduplicato e startup abortibile.
- [0055-widget-curves-reconstructed-spans.md](0055-widget-curves-reconstructed-spans.md) — mini-serie morbide e continue, ricostruzione solo visiva marcata da gradienti rossi, campioni originali conservati.
- [0056-dashboard-local-preferences-and-rssi-bounds.md](0056-dashboard-local-preferences-and-rssi-bounds.md) — finestra e widget personalizzabili salvati localmente; limiti RSSI conservati nella curva.
- [0057-navigation-3d-buildings.md](0057-navigation-3d-buildings.md) — overlay OpenFreeMap estruso solo in navigazione; guasti edifici isolati dalla cartografia OSM.
- [0058-continuous-gps-route-reconstruction.md](0058-continuous-gps-route-reconstruction.md) — traccia Live continua fra ancore valide; lacune interpolate con gradienti rossi e riduzione senza omissione segmenti.
- [0059-trip56-controls-evidence-and-steering-label.md](0059-trip56-controls-evidence-and-steering-label.md) — evidenze cintura/porte, candidati modalità 0x56E e posteriore 0x412; label ANGOLO VOLANTE senza modifica DBC.
- [0060-editable-display-labels.md](0060-editable-display-labels.md) — file JSON per label DBC, parametri semantici e widget; rilettura backend e metadati catalogo API.
- [0061-collected-signal-selection-and-extra-labels.md](0061-collected-signal-selection-and-extra-labels.md) — selezioni Live limitate ai segnali acquisibili e label separate per gli altri segnali DBC.
- [0062-driver-selected-drive-mode.md](0062-driver-selected-drive-mode.md) — promozione confermata del campo0x56E byte1 bits7..6, enum NORMAL/SPORT/ECO e riepilogo Live.
- [0063-board-battery-v4.md](0063-board-battery-v4.md) — batteria MAX17048 su V2, sezione additiva V4 e widget; trend stimato, sorgente/caricatore sconosciuti.
- [0064-controlled-pdp-profile-recovery.md](0064-controlled-pdp-profile-recovery.md) — ripristino autorizzato del CID1 incompatibile, offline verificato prima della scrittura e un solo tentativo per boot.
- [0065-empty-pdp-list-in-verified-offline-recovery.md](0065-empty-pdp-list-in-verified-offline-recovery.md) — lista CGACT completamente vuota accettata soltanto nel ripristino dopo CFUN0 verificato.
- [0066-at-readiness-without-fixed-uart-boot-delay.md](0066-at-readiness-without-fixed-uart-boot-delay.md) — handshake AT senza pausa UART3s, un retry dopo ERROR definitivo e fencing preservato.
- [0067-position-widget-interaction.md](0067-position-widget-interaction.md) — toolbar mappa, esplorazione libera, vista2D/3D, età posizione e schermo intero accessibile.
- [0068-confirmed-front-seatbelt-codes.md](0068-confirmed-front-seatbelt-codes.md) — cinture anteriori 1 non inserita / 2 inserita; riscontro bit frecce e abbaglianti 0x612.

- [0073-wave-test-binary-mqtt.md](0073-wave-test-binary-mqtt.md) — Topic e payload del firmware wave_firmware.


- [ADR-0077 — Storico Viaggi e replay registrato](0077-trip-history-recorded-replay.md): modello fisico esistente, preview atomica, rimozione logica e clock espliciti.
- [ADR-0087 — Percentuale carburante derivata, titolo automatico, eventi su mappa, Guida](0087-live-fuel-percent-title-events-guide.md): decisioni GUI-034.
- [ADR-0092 — Drive Score v3](0092-drive-score-v3-static-model.md): modello statico per 100 km, giudizio utente, niente AI per ora.
- [ADR-0090 — Driving v2 deprecato (policy)](0090-driving-v2-deprecated.md): ambito, marcatura (banner, warning una tantum, `deprecated` in capabilities), regole; GUI-037.
- [ADR-0089 — Driving v2 messo da parte](0089-driving-v2-set-aside.md): Live, mappa, Storico e `/trip` mostrano solo manovre v3; codice e dati v2 conservati (GUI-036).
- [ADR-0088 — Stream manovre Driving v3](0088-driving-v3-maneuvers-stream.md): contratto `driving_v3`, schema 9, qualità per manovra, nessun punteggio (WI-122, GUI-035).
- [ADR-0093 — Percentuale carburante misurata (0x54E)](0093-fuel-percent-0x54e.md): `FILTERED_FUEL_LEVEL` dell'auto come % in Live, ripiego sui litri.
- [ADR-0099 — Modello 3D guidato dal replay del viaggio](0099-trip-replay-car3d.md): `vehicle=1` sul replay, stessa lettura dei segnali della Live, griglia anche in `/trip`.
- [ADR-0098 — Griglia di pagina personalizzabile in Live](0098-live-page-grid.md): 12 colonne a righe fisse, gravità verticale, «Stato del veicolo» diviso in sezioni, layout nel browser.
- [ADR-0102 — Mondo fermo costruito dalla mappa per il modello 3D](0102-car3d-map-world.md): strade, rotatorie, edifici dai tile; auto agganciata alla strada che si muove; telecamera a scelta.
- [ADR-0101 — Struttura della strada dalla mappa per l'ambiente 3D](0101-car3d-map-structure.md): percorso agganciato sui tile, incroci e rotatorie (riconosciute dalla forma) lungo la strada della scena, zona «Statale».
- [ADR-0100 — Ambiente intorno al modello 3D](0100-car3d-surroundings.md): scena procedurale lungo la strada (niente sulla carreggiata), zona dalla mappa, strada del kit allineata alle corsie, asset nel repository privato.
- [ADR-0097 — Ora del giorno e qualità della scena 3D](0097-live-scene-time-of-day.md): sole calcolato, luce continua, ombra reale, menu qualità, zoom.
- [ADR-0096 — Linee di corsia sul modello 3D](0096-live-lane-lines.md): 0x40B/0x42B/0x44B come estensioni, proporzione 1:1, verde se valide, fari volumetrici.
- [ADR-0095 — Modello 3D della 208](0095-live-car-3d-model.md): cinture, sportelli e bagagliaio sul modello fornito dall'utente, file nel repository privato, three.js vendor, elenco testuale come ripiego.
- [ADR-0094 — Mappa Live con stile OpenFreeMap Liberty](0094-live-map-openfreemap-liberty.md): stile vettoriale e edifici 3D dello stile, mappe statiche invariate.
- [ADR-0129 — Previsione di spesa e consumo del mese](0129-month-forecast.md): km per giorno della settimana nelle ultime 8 settimane, consumo medio, prezzo dell'ultimo rifornimento, fascia dai quartili settimanali.
- [ADR-0130 — Webapp per il telefono e notifiche push](0130-mobile-webapp-push.md): `/app` a tab installabile (manifest, service worker, offline), Web Push con VAPID senza librerie in più, interruttore «telefono» per evento e regola.
- [ADR-0131 — Interfaccia WAVE «Next»](0131-next-ui-design-system.md): sito desktop `/next` e webapp telefono `/next/app/` con design system proprio, supera ADR-0049 solo per Next; UI CoolAdmin e `/app` restano come backup.
- [ADR-0132 — Accesso con utente e password per l'interfaccia Next](0132-next-login.md): sessione con cookie HttpOnly e «ricordami» su tutto il sito (401 visuale), login e Profilo in Next, utenti da riga di comando, niente più Basic Auth (WI-146).
- [ADR-0133 — Meteo e luci realistiche nella scena 3D della scheda Auto](0133-auto-scene-weather-and-lights.md): `/api/app/weather` (Open-Meteo sull'ultima posizione, cache 15 min), `car-atmos.js` con fasci volumetrici, pozzanghere riflettenti, pioggia e neve, gocce sul vetro e lampi; nuvole in HTML; anteprima di luci e cielo (WI-147, GUI-064).
- [ADR-0134 — Monitoraggio con Prometheus e Grafana](0134-prometheus-grafana-monitoring.md): `/metrics` del backend su porta interna 9464 senza dipendenze, Prometheus + Grafana OSS + cAdvisor + node-exporter, Grafana su `/grafana/` dietro Caddy con login proprio, dashboard come codice (WI-148).
- [ADR-0135 — Telegram su un supergruppo con argomenti](0135-telegram-topics.md): `WAVECAR_TELEGRAM_TOPICS`, instradamento per tipo (Release notes, Viaggi, Avvisi), topic separato per Grafana, ripiego se il topic non esiste.
- [ADR-0136 — Stili dell'interfaccia (skin) per Next](0136-next-skins.md): `html[data-skin]` con attuale, Vetro e dock, HUD mesh, Vetro chiaro, Mesh e vetro, Aurora; solo token + dock/barra in `skins.scss`, modo chiaro/scuro fisso per stile senza toccare `wave-theme`, font di sistema, scelta in Altro, barra in alto e Ctrl+K
- [ADR-0137 — Griglia dinamica di Next](0137-next-dynamic-grid.md): modi Riempi (file senza buchi, altezza al contenuto) e Libera (posto e misura scelti dall'utente, altezza a righe di 24 px), schede che si adattano alla misura; supera la griglia a quadrati di GUI-063; solo logica.
- [ADR-0138 — Replay del viaggio in Next](0138-next-trip-replay.md): schede Riepilogo/Replay, una sessione con le API esistenti, `data-grid-still` nella griglia, corsie della telecamera ancorate alla strada con provenienza (vista, tenuta, stimata), momenti salienti (GUI-069).
- [ADR-0139 — Cambi di dato morbidi in Next](0139-next-soft-values.md): il numero scorre fra due dati veri con i decimali che ha, testo vero subito nel DOM, «—» e orari di colpo; grafici della Live che scorrono (GUI-070).
- [ADR-0140 — Link condivisi](0140-shared-links.md): token casuale (solo l'hash nel database), tutto sotto `/s/<token>`, risorsa dalla riga del link; Live legata al viaggio fisico e chiusa per sempre alla sua fine, pagina pubblica senza navigazione (WI-149).
- [ADR-0141 — Zone (geofence)](0141-geofence-zones.md): cerchi con raggio 100 m–20 km valutati a ogni messaggio accettato, due fix concordi e margine d'uscita, prima volta in silenzio, stato persistente, notifiche `geofence_enter`/`geofence_exit` dagli eventi di sistema; solo con l'auto accesa (WI-150).
- [ADR-0142 — Freni, percorsi abituali e punti critici](0142-brakes-routes-hotspots.md): pressione freni `0x3CD` con la scala PSA-RE in Python (DBC invariato), frenate 2/1 bar, dolci < 10, forti ≥ 25, indice di usura relativo che non cambia le scadenze; percorsi per celle da 0,01° con direzione e ora migliore solo se vista in due giorni; punti critici su celle da ~150 m da manovre con posizione e frenate forti, JERK escluso di default (WI-151/152/153, GUI-071).
- [ADR-0143 — Registro unico delle sezioni e ricerca globale in Next](0143-next-sections-registry-search.md): una lista di sezioni, gruppi e schede da cui nascono navigazione e rotte `#/sezione/scheda` di sito e telefono; ricerca di pagine, schede, tutti i viaggi per nome o data (riepilogo di 10 anni) e comandi, senza API nuove (GUI-072).
- [ADR-0144 — Backend in pacchetti per argomento](0144-backend-packages.md): 11 pacchetti (core, ingest, live, driving, trips, costs, notify, assistant, system, maps, web), nomi dei file invariati, niente re-export, cartelle da `core/paths.py`; utenti con `python -m backend.web.auth` (WI-154).
- [ADR-0145 — Stati dei viaggi aggiornati subito](0145-immediate-trip-state-refresh.md): il campione che cambia uno stato salta l'intervallo di 30 s dell'analytics e sveglia gli eventi di sistema; link dei messaggi verso Next (WI-158).
- [ADR-0146 — Notifiche push anche in Next](0146-push-in-next.md): il service worker di Next riceve le push, il messaggio porta `url` per la webapp classica e `next` per Next, una iscrizione per browser (WI-159, GUI-084).
- [ADR-0147 — Coppe dei viaggi come proiezione dei riassunti](0147-trip-trophies.md): coppe calcolate dai `trip_digests` (retroattive), solo le regole personali salvate (1–4 condizioni in AND), storia dai viaggi precedenti, dato assente = non vinta, Telegram per i viaggi nuovi, Gemini le cita (WI-161, GUI-085).
- [ADR-0148 — Mappa di calore dei percorsi](0148-routes-heatmap.md): tracce dalle posizioni osservate con le regole della panoramica (fix ≤ 3 s, linea nuova sui buchi e sui salti), Douglas–Peucker 12 m, cache in memoria per viaggio + versione, densità disegnata su canvas con i colori del tema (WI-162, GUI-087).
- [ADR-0149 — Accumulatori dei segnali del viaggio](0149-trip-signal-accumulators.md): una sola scansione della panoramica per tutti i segnali per viaggio, contratto dei moduli, posizioni solo nella parte privata del riassunto, versione per modulo invece dello schema (WI-163).
- [ADR-0150 — Clima dalla sonda dell'evaporatore](0150-trip-climate.md): clima acceso = sonda ≤ 8 °C e 2 °C sotto l'aria a monte a motore acceso; nessun costo attribuito finché il modello di consumo non vede il compressore (WI-164, GUI-088).
- [ADR-0151 — Spia motore e guasti](0151-engine-health.md): spia accesa a motore avviato per 30 s (il test delle spie non conta), avvisi solo sui cambi di stato, registro `0x48A` letto come SAE J2012, codici U solo in cronologia (WI-165, GUI-089).
- [ADR-0152 — Pressione gomme indiretta](0152-indirect-tyre-pressure.md): contatori `0x40D` nei tratti puliti, taratura dell'utente, «da verificare» solo dopo 3 viaggi consecutivi; sperimentale, notifica spenta (WI-166, GUI-090).
- [ADR-0155 — Copertura della rete mobile](0155-network-coverage.md): punti dBm e buchi (silenzio, `NO_SERVICE`, ritardo di consegna oltre il minimo del segmento) per viaggio, celle da 250 m dai riassunti (WI-169, GUI-093).
- [ADR-0156 — Profilo altimetrico](0156-elevation-profile.md): quota GPS filtrata (fix 3D, dop, mediana, isteresi 3 m), pendenza su 150 m; barometro scartato (gradino di 15 hPa) (WI-170, GUI-094).
- [ADR-0157 — Fantasma del replay](0157-replay-ghost.md): viaggi con estremi entro ~3 km e lunghezza entro il 30 %, stesso tempo dalla partenza, distacco alla stessa frazione di percorso (WI-171, GUI-095).
- [ADR-0158 — Calendario dei viaggi](0158-trips-calendar.md): sezione propria in Next, endpoint che legge solo viaggi e riassunti salvati (WI-172, GUI-096).
- [ADR-0159 — Limite letto dalla telecamera](0159-speed-limit-camera.md): byte 3 di `0x5F2`, ultimo valore tenuto, tolleranza 5 km/h o 5 %, regole anti-aggancio e «limite dubbio»; scheda, cartello e punti critici, fuori da Gemini e dallo score finché non è confrontato con il quadro strumenti (WI-173, GUI-097).
- [ADR-0160 — Panoramica salvata su disco](0160-overview-store.md): tabella `trip_overviews` (JSON zlib) valida per confini, versione del calcolo e manovre; preparata a fine viaggio e in background per i viaggi vecchi; `calculate_cached` come unico punto di lettura (WI-175).
- [ADR-0161 — Limite successivo](0161-learned-speed-limits.md): linea dei limiti del Replay (`/speed-limits`, solo i cambi) e limiti appresi per la Live (`speed_limit-1.1.0`, celle 30 m, ≥ 2 viaggi, `current_trip.next_limit`) (WI-176, GUI-099).
- [ADR-0162 — Scheda Grafici del viaggio](0162-trip-charts.md): accumulatore `charts` nella panoramica salvata, `/charts` e `/s/{token}/charts`, `/overview` senza le serie; motore dei grafici condiviso con i link (WI-177, GUI-100).

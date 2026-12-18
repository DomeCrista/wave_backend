# ADR-0138 — Replay del viaggio in Next: sessione unica e corsie ancorate alla strada

Data: 2026-11-25. Stato: accettato (posizione, tipo di 3D e vista della mappa scelti dall'utente). Completa [ADR-0131](0131-next-ui-design-system.md): il replay non è più solo nella UI classica. Le regole dati di [ADR-0077](0077-trip-history-recorded-replay.md) e [ADR-0099](0099-trip-replay-car3d.md) restano valide; per Next la resa delle linee di [ADR-0096](0096-live-lane-lines.md) è sostituita da questa.

## Contesto
Next rimandava al sito classico per il replay. L'utente lo vuole dentro Viaggi → viaggio selezionato, con griglia personalizzabile, stili e temi di Next, per sito e telefono; con l'auto 3D leggera (non il mondo 3D del classico) e le linee di corsia viste dalla telecamera, gestite meglio che nel sito classico.

## Decisione
- **Due schede nel viaggio**, Riepilogo e Replay, ciascuna con la sua griglia (`trip`, `replay`). Indirizzo `trips/ID/replay[/SECONDI]`; i secondi valgono una volta sola. Sul sito la lista dei viaggi si può nascondere (`wave.next-trip-wide.v1`).
- **Una sessione** (`next/replay.js`) tiene dati e cursore; le schede ricevono `load`, `data`, `frame` (ogni fotogramma), `tick` (testi, 8 al secondo), `play`. Nessun endpoint nuovo: `/replay` intero, `/maneuvers` (v3), `/replay?vehicle=1` a blocchi di un minuto (prima intorno al cursore, poi gli altri in sottofondo, uno alla volta, solo a replay aperto; mai con «risparmio dati»). Su 502–504 si riprova e poi si riducono le pagine (F26).
- **Comandi nella prima scheda** (mappa, nastro del tempo, play): niente barre sospese. Il nastro è la velocità dell'intero viaggio, con la stessa scala di colore del percorso sulla mappa; sotto le manovre per gravità, sopra i momenti, i buchi tratteggiati.
- **Griglia**: le zone con `data-grid-still` (testi, mappa e canvas che cambiano di continuo a misura fissa) non fanno rimisurare la scheda.
- **Corsie** (`next/replay-lanes.js`, funzioni pure): il replay conosce anche il «dopo», quindi le linee non si spostano e dissolvono davanti all'auto: sono **ferme sulla strada**.
  - Ogni osservazione (distanza, tipo, validità LKA; `0x42B`/`0x44B`) si appoggia al metro di strada in cui è stata fatta (percorso `WaveDrivePath`; senza GPS, velocità delle ruote e curvature viste).
  - Le osservazioni si legano in linee con identità: quella scavalcata resta la stessa (sinistra → destra). Da qui i **cambi di corsia** (oltre 20 km/h).
  - Provenienza per tratto: **vista**, **tenuta** (fra due viste distanti più di 1,5 s, più tenue), **stimata** (una linea sola vista: l'altra con la larghezza **misurata** entro 160 m, filo punteggiato e parola «stima»). Niente larghezze nominali, niente linee senza tipo, niente linee simulate dallo sterzo. Le linee oltre la corsia (`0x40B`) solo con valori veri.
- **Scena 3D** (`next/replay-scene.js`): `car208.js` non cambia (salvo l'export di `solarPosition`, GUI-082); pavimento, linee e traiettoria sono un gruppo aggiunto alla scena. La traiettoria percorsa prende il colore della gravità dove c'è una manovra. Un solo contesto WebGL, creato quando la scheda si vede.
- **Momenti salienti** (`next/replay-model.js`): massimi di velocità e giri, la manovra più forte per tipo, soste ≥ 45 s, tratto più lungo senza soste, cambi di corsia (6 al massimo), buchi ≥ 10 s. «Solo i momenti» li riproduce in fila (da 3 s prima).

## Conseguenze
- Il replay classico resta (mondo 3D, MapLibre, esportazioni, modifica dei viaggi).
- Le corsie dell'intero viaggio richiedono di decodificare tutti i blocchi `vehicle=1` la prima volta che si apre il replay: costo sul backend distribuito nel tempo, risposte in cache (ADR-0125).
- La forza laterale è una stima (velocità × rotazione del percorso), marcata; senza GPS non c'è.
- La qualità delle corsie dipende da un campione al secondo e dal percorso GPS: **[V]** su viaggi reali.

## Aggiornamento 2026-11-28 (GUI-082)
- La scena 3D ha ora una carreggiata lungo la strada (bordi morbidi, giunti che scorrono), un orizzonte stilizzato che segue il sole, la traiettoria a frecce sottili e la luce dell'ora del momento (nel Replay l'ora del viaggio, nella Live adesso).
- Meteo del viaggio (`setWeather`) dal motore della 208 (`car-atmos.js`), dati da `/api/app/weather?trip=&at=` (WI-157); senza risposta la scena resta serena.
- `car208.js` è modificato solo per esportare `solarPosition`; il resto resta com'era. Dettagli in GUI-082.

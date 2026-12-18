# ADR-0048 — Riepilogo del trip in corso nella Live

Data:2026-10-04. Stato:accettata nell'avvio autorizzato WI-081.

## Contesto

L'utente sostituisce il twin con trip in corso, titolo originale, distanza
DISTANCE_ROUES0x38D, durata ESP, litri INFO_NIV_CARB0x612 iniziale meno attuale,
velocità, modalità e cinture. La pagina può essere aperta a metà viaggio:
120 publish del grafico non bastano a ricostruire baseline e distanza.
Evidenze,
gap API.

## Decisione

Il pannello monta solo il riepilogo trip; asset e test twin conservati, non
caricati o animati nella Live. Mappa, dati completi e Debug/Backup preservati.

Estensione additiva `/devices/{id}/live.current_trip`: identità device/Boot ID/
trip_number, `trip_name`, `title`, `fuel_baseline`, `uptime_ms` stringa,
`distance` e `loading`. Titolo da metadati, stessa regola archivio `Trip N`
se nome assente. Nessuna rinomina/creazione o migrazione in lettura.
Sessione corrente = massimo trip_number persistito, publish = massima sequenza:
arrivi tardivi storici non sostituiscono il corrente o rinnovano il suo online.
Riepilogo e publish sono letti sotto lo stesso lock storage.

Proiezione in memoria LRU32 sessioni, al massimo1000 publish per chiamata,
keyset di sequenza con indice esistente e lookup PK campioni; nessun raw decode.
Risposta `loading` fino al completamento dello sweep, nessun totale provvisorio
presentato come definitivo. Rename letto dai metadati ogni volta; delete e
arrivi tardivi di sequenze già percorse invalidano cache. Nessuna scansione
integrale dello storico a ogni polling; scelta trip scansiona statistiche
del dispositivo, non è dichiarata O(1).

Baseline carburante = primo livello valido/fresco/unità L ricevuto e persistito
nel trip, minimo message ID di inserimento, anche con timestamp uguali o
sequenza tardiva. Rimane recuperabile dopo refresh/evizione cache. Il client
calcola direttamente baseline meno livello attuale:35→33→32 produce3L, non5L.
Niente somma cali, baseline aggiornata o minimo progressivo. Aumento livello:
main non interpreta consumo negativo, stato esplicito e delta firmato nel
dettaglio. Formula di presentazione richiesta, non misura di carburante combusto.

Distanza = somma in decimi di metro degli incrementi osservati DISTANCE_ROUES,
sempre dichiarata parziale dal primo dato CAN. Osservazioni ripetute deduplicate
con uptime−età e valore. Sequenze mancanti, qualità/età invalidi, intervallo CAN
oltre2s o decremento non riconoscibile interrompono accumulo e contano omissioni.
Un passaggio contiguo dall'ultimo10% al primo10% del contatore entro2s è
trattato come singolo wrap modulo6553,6m, comprovato sul Trip38. È una regola
conservativa di presentazione, non prova di assenza reset o wrap multipli;
nessun totale completo dal boot dichiarato né distanza GPS sostitutiva.

Durata da uptime ESP decimal string, BigInt nel client. Avanza monotonicamente
solo per snapshot ricevuti online e si ferma al TTL Live; offline mostra ultima
durata nota. Non è tempo motore o tempo in movimento. Numeri interpolati solo
in contesto valido, reset su device/boot/trip/gap, reduced motion rispettato.

Modalità e cinture restano non verificate con codici visibili: non usare enum
ACC per modalità globale o polarità cinture da porte. `[0|0]` modalità è range
assente per cantools: mantenere qualità corrente, non promuovere né degradare.

## Verifica e conseguenze

Python168/168 (11 nuove proiezione), Node91/91, Edge nuovo pannello sei viewport,
cartografia reale desktop/mobile e Debug/Backup PASS. Benchmark e screenshot
in report. Verifica indipendente
raw/proiezione Trip38:6807,7m parziali,15 intervalli omessi,1wrap; carburante0,5L.
Firmare come non verificati modalità/cinture non blocca gli altri dati.
Firmware, DBC/formule, protobuf, schema storage e file legacy invariati;
nessun servizio riavviato o DB reale modificato.

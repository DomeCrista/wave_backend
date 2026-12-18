# ADR-0043 - RSSI e tecnologia nelle metriche del publish

Data: 2026-10-04

Stato: accettata

## Contesto

WI-068 visualizza i due campi indipendenti di mobile_network v4 nelle
metriche Live/replay. Ricevere nuovamente una cache non equivale a una
nuova osservazione del modem; i trip v3 non contengono questa sezione.

## Decisione

Due schede sempre presenti usano esclusivamente il publish selezionato,
senza richieste o storico aggiuntivi. RSSI negativo in dBm conserva i limiti
CSQ <=/>=; tecnologia ammette solo2G/3G/4G. Assenza non implica2G.
Nessuna percentuale o classificazione di qualita LTE.

Replay usa l'eta al publish restituita dall'API, immutabile durante la pausa.
Live aggiunge eta della ricezione e tempo monotono locale. Due soli anchor,
uno per campo, identificati da contesto/device/boot/trip/observed_uptime_ms,
impediscono regressioni dell'eta quando si riceve la stessa osservazione.
Un nuovo observed_uptime_ms rinnova solo il relativo campo. Cambio contesto
e replay azzerano gli anchor; fencing delle richieste esistente conservato.
Timestamp/eta uint64 sono elaborati con BigInt, senza conversione
in Number. TTL15s indipendente dallo stato online del publish (1,5s).

Valori scaduti restano leggibili con indicazione esplicita; invalidazione
nasconde il valore. Esito dell'ultimo tentativo, eta e motivo di assenza
sono mostrati separatamente. Offline esplicito anche per una lettura recente.
Il refresh del banner Live aggiorna le due schede anche su poll duplicato
o pendente, senza ricostruire CAN/GPS/mappa.

## Verifica e limiti

44 test Node PASS. Smoke Edge desktop1440x1000/mobile390x844 PASS con matrice
RSSI/limiti/assenza/TTL/loss/v3 e regressioni seek/qualita/zero/Live.
Benchmark offline: p95 DOM/layout0,5ms/0,6ms, nessun overflow, archivio100
elementi e Live<=1000; mappa simulata, non misura tile/raster reali.
Fixture UI sintetiche: la catena completa da risposte AT ed encoder reale
alla UI e le prove fisiche appartengono a WI-069, non sono dichiarate concluse.

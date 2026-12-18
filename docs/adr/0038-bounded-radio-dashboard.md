# ADR-0038 - Dashboard radio con finestre bounded

Data: 2026-10-04  
Stato: superseded per la nuova funzionalita da ADR-0039; riferimento storico v1  
Work item: WI-064

La v1 resta implementata come base legacy, ma non soddisfa la richiesta
completa confermata dall'utente. Nuova decisione:
[ADR-0039](0039-mobile-network-visible-end-to-end.md), WI-065..069.

## Decisione

Pannello aperto esplicitamente, senza richieste radio quando chiuso. Finestra
60s del publish selezionato o intervallo uptime manuale; una pagina500
sostituisce la precedente. Conservare al massimo500 record piu un riepilogo
proiettato (RF, registrazione, ultima loss e identita), senza cache trip.
Grafico massimo256 elementi, fino64 marker loss e i restanti punti RSSI
validi. Tabella conserva tutti i record della pagina. Timestamp/ID uint64
restano BigInt/stringhe; solo coordinate relative bounded diventano Number.

Punti RF al tempo dell'osservazione, marker loss al suo uptime ESP,
deduplicati per loss_id. Nessuna linea attraverso i buchi; osservazioni
RF stale/assenti non aggiungono punti. Riepilogo ultima loss distinto dalla
RF corrente, senza inferire una cronologia completa o causa certa.
Classi Debole0..9/Medio10..19/Forte20..31 soltanto per RSSI VALID; codici
0/31 sono limiti in dBm,99 assente, BER intervallo e non percentuale puntuale.

API latest e globale per trip: replay lo esclude se successivo al termine
selezionato, usando l'ultima riga della pagina; non inventare una misura
pre-window quando non disponibile. Il riepilogo si valuta al termine
selezionato; tabella/grafico descrivono la qualita al diagnostico storico.
In live non rinfrescare l'eta quando si ripete lo stesso diagnostic_id:
estendere con il massimo fra tempo browser trascorso e distanza uptime
snapshot-creazione diagnostico. Clock non sincronizzati; nessun claim
su ritardi di trasporto sconosciuti. Offline ESP invalida il giudizio corrente.
Registrazione ha eta propria;1/5 non certifica connessione MQTT.

Polling live non sovrapposto, massimo1/5s; interval manuale/pagina successiva
sospendono il seguito. Abort e generazioni su contesto/seek, errori svuotano
la pagina. Latest live non retrocede con risposta piu vecchia. Nessuna
modifica backend/firmware o recupero offline.

## Verifica

45 test Node, inclusi11 radio, e fixture Edge offline desktop1440x1000 /
mobile390x844. Benchmark100k diagnostici in200 pagine per viewport,
500 record/256 elementi; DOM+layout p95 15,10/21,10ms entro50ms.
Report e regressioni.
Gate fisici WI-048/049 e producer default OFF invariati.

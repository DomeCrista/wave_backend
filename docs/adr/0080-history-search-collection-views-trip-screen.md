# ADR-0080 — Ricerca storico, viste e schermata viaggio

Data: 2026-11-02. Stato: accettata su richiesta utente. GUI-026.

Lo storico `/trips` espone sempre nome, data iniziale/finale e preferiti.
Dispositivo, stato, ordine, dati CAN e presenza eventi sono nel componente
Collapse Bootstrap di CoolAdmin, chiuso inizialmente, con pulsante «Ricerca
avanzata» e stato accessibile. I filtri scelti restano applicati quando il
pannello è chiuso; una sintesi li rende riconoscibili. Rimane il default CAN
di ADR-0079, indipendente dal punteggio.

Le date sono giorni del calendario locale, inclusi da 00:00:00.000 a
23:59:59.999, convertiti ai parametri UTC esistenti. Nessuna data ricostruita
per le acquisizioni prive di riferimento assoluto. Campi con etichetta stabile,
placeholder pertinente dove supportato e dimensioni fluide. I filtri avanzati
usano dropdown Bootstrap CoolAdmin con selezione e opzioni a capo, freccia
separata e menu scorrevole: anche nomi dispositivo lunghi restano leggibili.
I select originali restano nascosti come fonte unica di opzioni/valore per
le query; scelta visibile e valore si sincronizzano. Nessuna altezza fissa
per il testo della ricerca. Etichette in rem per seguire la dimensione carattere.

Griglia e lista sono due presentazioni degli stessi dati e gruppi, senza
nuove query o fusioni. La lista usa righe full-width con details/summary
nativi, cliccabili e utilizzabili da tastiera. Le righe evento mantengono
l'espansione durante gli aggiornamenti incrementali. Le preferenze locali
sono separate per viaggi ed eventi; quella degli eventi è condivisa tra
Live e replay. Pulsanti con icone CoolAdmin e aria-pressed.

La tile viaggio apre `/trip?device=…&trip=…`, documento generato dedicato
nella stessa shell CoolAdmin. Lo storico non mostra il dettaglio inline.
La riga viaggio in lista si espande, poi «Apri viaggio» naviga al documento
dedicato. Stella e cestino restano indipendenti. Anche i rimandi viaggio
delle tile Driving Live portano alla schermata dedicata. Link esplicito
per tornare allo storico. Vecchi link `/trips?device=…&trip=…` sono compatibili
e assumono la modalità dettaglio e URL canonico `/trip`.

Pug, controller e componenti condivisi, due output generati. Nessuna SPA,
dipendenza, migrazione, modifica di telemetria, score o acquisizioni.

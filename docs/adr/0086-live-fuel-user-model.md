# ADR-0086 — Carburante Live dal modello utente

Data: 2026-11-02. Stato: accettata su richiesta utente. GUI-032 / WI-121.

La nuova richiesta applica alla Live il TXT fornito, escludendo temp_bank e
temp_val. Riutilizzare MODEL e fuel_rate di ADR-0082, senza modificare DBC,
firmware o formule dei segnali fisici. Sostituisce nella presentazione Live
la precedente differenza fra livello iniziale e corrente del serbatoio.

Integrare in sola lettura i payload persistiti del dispositivo/boot/trip
corrente, con cache limitata e pagine di1000 messaggi della proiezione esistente.
Flusso sinistro ×dt/3600 su estremi qualificati e intervalli <=2s; saltare gap
di sequenza, dati assenti/scaduti e cambi contesto. V5 usa snapshot_uptime_ms;
parti dello stesso istante aggiornano un unico intervallo, senza duplicarlo.
Byte grezzi CAN osservati, standard e dati completi, freschezza <2s.

Totale ricostruibile dopo refresh/restart, senza accumulatore nel browser o
scritture DB. Inserimenti tardivi invalidano la cache come la distanza.
fuel_baseline resta disponibile per compatibilità, ma non alimenta più la tile.
L/100km usa la distanza degli stessi intervalli coperti dal carburante:
contatore ruote con wrap e plausibilità, altrimenti integrale velocità.
Non calcolare una media dei rapporti istantanei; rapporto assente se distanza
nulla o copertura diversa. Motore spento e cut-off qualificati valgono zero.

La tile indica stima, litri con tre decimali, secondi osservati, flusso L/h
quando fresco e media L/100km quando disponibile. Nessuna extrapolazione
durante offline; prima di dati sufficienti mostra assenza/skeleton esistente.
Modello empirico utente senza correzione temperatura, non validato fisicamente.

I numeri nei marker della mappa Live provengono da event.severity dei Driving
Events, non da conteggi o cluster. Click apre le evidenze del relativo evento.
La richiesta ne chiede il significato; non modifica i marker.

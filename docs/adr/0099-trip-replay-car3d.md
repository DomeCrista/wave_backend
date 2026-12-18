# ADR-0099 — Modello 3D guidato dal replay del viaggio

Data: 2026-11-06. Stato: accettata. Work item: GUI-046.

## Contesto

Il dettaglio viaggio doveva mostrare il modello 3D della Live, con le stesse funzioni, e farlo reagire ai dati durante il replay. L'API del replay esponeva solo quattro segnali semantici, mentre `dbc_measurements` conserva per ogni messaggio anche sportelli, cinture, luci e corsie.

## Decisione

- `GET …/trips/{id}/replay` accetta `vehicle=1` e aggiunge a ogni campione i valori del modello. I valori sono **decodificati al momento dai frame CAN degli snapshot** (`can_snapshot_frames_v5`) con il DBC attuale, perché `dbc_measurements` contiene solo ciò che il decoder conosceva quando il viaggio è stato registrato (i viaggi precedenti alle estensioni ADR-0062 e 0096 non hanno sportelli né corsie). I segnali che i frame non danno vengono da `dbc_measurements`: serve ai messaggi senza snapshot (schema precedente a v5). L'elenco è chiuso (`VEHICLE_SIGNALS`) e un test lo confronta con i segnali letti da `LiveModel.vehicleSignals`.
- La lettura dei segnali è una sola funzione per Live e replay. Sul replay vale l'ultimo valore acquisito fino al cursore, con l'età che aveva in quel momento: oltre 2 s è scaduto, come in Live. Nessuna interpolazione, nessun valore successivo al cursore.
- A replay in pausa lo stato registrato resta e la strada si ferma. Con base UTC nota, il sole segue l'ora del viaggio, non quella del browser.
- I controlli del replay sono una card della griglia. Quando escono dallo schermo diventano fissi in basso, perché una card in griglia non può restare `sticky` oltre la propria cella.
- `layout-grid.js` diventa uno script a sé: le pagine viaggio non caricano il bundle grafici della Live.

## Conseguenze

- Nessuna modifica allo schema. Senza `vehicle=1` la risposta è invariata, quindi percorso ed export non pagano il costo aggiuntivo.
- Aggiungere un segnale al modello richiede di aggiornare anche `VEHICLE_SIGNALS`: il test fallisce se non è allineato.
- Anche i viaggi registrati prima di un'estensione DBC mostrano sportelli, luci e corsie, perché i frame grezzi vengono sempre conservati. Costo: una query per pagina di replay (circa 80 ms per 500 campioni, misurati su un boot reale); i frame non più presenti negli snapshot non si recuperano.

# ADR-0087 — Percentuale carburante derivata, titolo automatico, eventi su mappa, Guida

Data: 2026-11-03. Stato: accettata su richiesta utente. GUI-034.

**Percentuale carburante** (parte sulla % derivata superata da ADR-0093, che usa 0x54E; la derivazione resta come ripiego). Il DBC acquisito espone solo litri (0x612 `INFO_NIV_CARB`,
0,5 L). Il progetto PSA-RE (AEE2010.full, bus LS.INFO-DIV, 0x161) descrive anche
`FILTERED_FUEL_LEVEL` in % e `FUEL_TANK_VOLUME` in L, ma il firmware non acquisisce
0x161 e il CAN resta passivo. La GUI quindi deriva la percentuale come litri ÷ capacità
fissa di 44 L (serbatoio confermato dall'utente), etichettata come derivata; litri e
percentuale condividono freschezza e qualità del segnale 0x612. Quando 0x161 verrà
acquisito, la percentuale potrà diventare misura.

**Titolo.** Il backend continua a restituire `title` («Trip N») e `trip_name`. La GUI
usa il nome salvato; se `trip_name` è `null` calcola «Percorso {fascia}» dall'ora
locale di avvio. Rinomina con l'endpoint `PATCH` esistente; non è previsto il ripristino
automatico (il nome vuoto è rifiutato dal backend).

**Eventi su mappa.** Solo eventi del viaggio in corso con posizione osservata; colore =
intensità più alta (Severa > Elevata > Moderata, attenzione: i codici wire sono
3 > 1 > 2), numero se vicini. Raggruppamento in pixel, solo presentazione.

**Driving Events nella Live.** Limitati al `boot_id` del publish Live; i viaggi passati
restano nello Storico. **Guida.** Pagina statica generata `/guide`, senza dati dinamici.

# ADR-0092 — Drive Score v3: modello statico, per 100 km, con giudizio utente

Data: 2026-11-05. Stato: accettata su richiesta utente. WI-126. Completa [ADR-0088](0088-driving-v3-maneuvers-stream.md).

**Decisione.** Il punteggio è un modello **statico, deterministico e spiegabile** (`backend/driving_score_v3.py`, versione `maneuver-score-1.0.0`), calcolato dalle manovre salvate. Non si salva: è una proiezione ricalcolabile. Nessun modello di AI/ML per ora.

**Modello.** Punti per manovra = peso tipo (frenata 1,0 · accelerazione 0,7 · sterzata 0,8 · strattone 0,5) × punti severità (LOW 1 · MEDIUM 3 · HIGH 7) × (0,5 + 0,5 × min(picco/soglia d'ingresso, 2)). Il componente più forte conta intero, gli altri 25% (stessa situazione fusa dal firmware). Tasso = punti ÷ 100 km (con distanza ≥ 2 km; altrimenti ore × 0,6 come 100 km). Punteggio = 100·exp(−tasso/60), anche per categoria (frenata, accelerazione, sterzata, fluidità). Fasce: ≥90 Eccellente, ≥75 Buono, ≥55 Migliorabile, altrimenti Brusco.

**Regole di onestà.** Manovre con `SIGNAL_GAP`/`QUEUE_LOSS` escluse e contate (fiducia bassa se > 50%). «Non valutabile» se: nessun pacchetto v3 per i boot del viaggio (zero manovre non significa guida perfetta), o viaggio < 2 km e < 5 min. Esito sempre `calibration: provisional`.

**Perché non AI.** Mancano dati etichettati; il punteggio deve essere spiegabile e riproducibile; i detector non sono validati su veicolo. Si rivaluta dopo molti viaggi etichettati.

**Giudizio utente.** Tabella `trip_driving_style` (calmo/normale/sportivo + nota, legata al viaggio fisico; non è una modifica del viaggio). `GET …/score-calibration` confronta punteggi e giudizi (mediana per stile, monotonia sportivo ≤ normale ≤ calmo) per tarare pesi e `RATE_SCALE`; ogni taratura = nuova versione del modello.

**Fonti di riferimento** (indicative, non una taratura): scorecard a punti per 100 km (Digital Matter), sotto-punteggi per tasso di manovre al km (arXiv 2309.02814), frenate brusche per 100 miglia associate al rischio (Azuga).

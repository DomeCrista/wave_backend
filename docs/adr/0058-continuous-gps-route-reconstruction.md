# ADR-0058 — Percorso GPS continuo con tratti ricostruiti

Data: 2026-10-05. Stato: accettata. Richiesta utente, GUI-013.

L'utente richiede di collegare l'ultima posizione valida a quella successiva
quando mancano fix/publish o trascorrono oltre5s, evidenziando il collegamento
con un gradiente rosso. Questa decisione sostituisce la discontinuità della
geometria prevista da ADR-0046, limitatamente alla mappa Live del trip corrente.

La successiva precisazione utente richiede interpolazione non lineare,
anche per le ricostruzioni già presenti nei grafici.
La ricostruzione GPS usa curve cubiche Hermite monotone per coordinata,
orientate dai fix adiacenti e campionate in16 intervalli tra due ancore GPS
valide: non aggiunge misure al database, tempi intermedi, strade dedotte
o map matching. Le ancore originali sono conservate, senza overshoot delle
coordinate. Con solo due ancore si usa un easing cubico sul collegamento
rettilineo: non esistono dati per dedurre una svolta. Prima del primo fix e
dopo l'ultimo fix non si estrapola. Non collegare dispositivi/boot/trip diversi.

Le mini-serie widget sostituiscono il riempimento lineare dei null con
interpolazione cubica monotona PCHIP a tempi reali e tangenti limitate
(estremi senza vicini: tangente zero). Disegno Chart.js già monotono,
gradienti rossi, campioni/tabelle originali, zero/assenze e limiti RSSI
conservati. Il grafico principale mantiene i dati originali e i gap:
non aveva ricostruzione dei mancanti. Nessuna interpolazione sui valori API.

Il GeoJSON è una FeatureCollection di LineString: tratti osservati verdi,
ogni collegamento ricostruito con proprietà `reconstructed=true`. MapLibre
usa un layer filtrato con [line-gradient e lineMetrics](https://maplibre.org/maplibre-style-spec/layers/#line-gradient):
verde agli estremi, rosso tra20% e80%. Il fallback SVG usa gli stessi stop.
La legenda testuale indica «verde: dati GPS; gradiente rosso: collegamento
interpolato». Entrambe le modalità mostrano la medesima geometria.

La traccia può estendersi al fix Live più recente prima del prossimo poll
track, senza avanzare il cursore storico. Quando i record storici arrivano,
il collegamento temporaneo viene sostituito dalla geometria disponibile.
Una lacuna durante il caricamento può dunque essere riclassificata.

Restano pagine seriali1000 e cap2000 ancore (al massimo16 intervalli per
collegamento ricostruito). La riduzione dimezza i punti
intermedi mantenendo primo/ultimo e continuità; non elimina interi segmenti.
Un arco ridotto conserva la classificazione ricostruita se comprendeva
almeno una lacuna: il rosso può coprire un intervallo più ampio dopo riduzione,
segnalata come «geometria ridotta». Nessuna crescita illimitata di punti/layer.

L'animazione del marker mantiene i gate di freschezza/contiguità/movimento
ridotto: collegare la traccia storica non autorizza simulare un viaggio
durante assenza di dati. Cartografia, edifici3D, API e formule restano invariati.

Verifica: GUI-013.

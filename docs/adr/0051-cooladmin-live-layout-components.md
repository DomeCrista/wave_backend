# ADR-0051 — Layout Live e componenti CoolAdmin

Data: 2026-10-05. Stato: accettata nel lavoro autorizzato GUI-002.
Integra ADR-0049/0050, conserva ADR-0048.

## Contesto

Sorgenti, licenze e pipeline CoolAdmin sono disponibili e verificati.
Occorre fissare la composizione della Live e l'uso dei componenti prima
della shell. Dati e controller esistono; due sezioni sono ancora indefinite.

## Decisione

Usare Dashboard 1 e layout `_default.pug` con sidebar/header responsive,
griglia Bootstrap, `stat-card`, `m-card`, `m-table` e `m-btn`.
Ordine: connessione, trip, mappa, sette widget, andamento, catalogo,
diagnostica. Sotto 992px trip/mappa e andamento/catalogo sono impilati,
senza eliminare contenuti. Le due sezioni indefinite restano disabilitate;
Debug/Backup mantiene le route e la propria implementazione.

Usare Poppins locale già incluso mediante il token `--m-font`, conservando
fallback, colori e struttura del template. La shell non richiede Inter
remoto non versionato. MapLibre e tile esterni restano quelli esistenti;
non sostituire il motore con la demo Leaflet.

Centralizzare icone per ruolo nella matrice GUI-002 e nel futuro adapter
sorgente GUI-003. Solo Font Awesome incluso e hamburger del template;
placeholder e testo per cinture/modalità, senza mapping di sicurezza dedotti.
Feedback derivato dal template con stati reali e accessibilità; nessun
caricamento indiscriminato del JS demo. Identità, freschezza, uint64, formule
e limiti di buffer mantengono i modelli correnti.

## Conseguenze e verifica

Specifica e
matrice icone guidano GUI-003..006.
La verifica GUI-002 è documentale: classi presenti, font incluso, componenti
e fonti reali, copertura delle viewport e calcolo contrasto dei token.
La resa browser, i glifi e l'assenza di overflow saranno verificati sul runtime.
Nessuna modifica runtime, nuove API o nuove sezioni in questo item.

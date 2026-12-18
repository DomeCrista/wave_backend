# ADR-0052 — Shell WAVE generata e asset statici isolati

Data: 2026-10-05. Stato: accettata nel lavoro autorizzato GUI-003.
Integra ADR-0049/0050/0051.

## Decisione

Conservare i sorgenti WAVE personalizzati in `gui/wave/` con Pug e SCSS.
Il generatore compila i CSS CoolAdmin dai sorgenti upstream preservati,
compila la pagina e gli override WAVE, copia asset locali e licenze senza
modificarli. Produce `backend/static/live.html` e `backend/static/gui/`;
`--check` verifica la riproducibilità. I file generati non sono editabili a mano.

Le classi icona sono risolte durante la generazione dalla matrice GUI-002,
anche esportata come mapping JS per i successivi adapter. Menu e tooltip
usano componenti e comportamento del template adattati per focus, drawer,
inert e movimento ridotto; non caricare il bundle JS demo.

Il backend serve soltanto la allowlist del manifest statico generato.
`/` e `/live` mantengono le route esistenti; `/debug` e il relativo stack
legacy restano indipendenti. Nessun routing generico sul filesystem.
Il manifest deve essere distribuito insieme alla pagina e agli asset.

In questa fase gli ID di contenuto e il controller/modello/mappa esistenti
mantengono la compatibilità dei dati. Chart.js e adattamenti dei componenti
sono GUI-004, gli stati di caricamento evoluti sono GUI-005.

## Verifica

Build/check di 116 file, route di 114 asset e confini di accesso verificati.
Node 91/91, Python 173/173; smoke Live offline desktop/mobile e riduzione
movimento, smoke Debug/Backup due viewport. Font e classi CoolAdmin caricati,
menu/focus/tooltip e isolamento verificati. Report in
GUI-003.
Nessun restart, deploy, upload o DB reale.

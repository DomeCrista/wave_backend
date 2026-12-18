# WAVE GUI — sorgenti e generazione

Shell CoolAdmin Live (GUI-003..006), basata su Dashboard 1.
La baseline originale `cooladmin/` e i sorgenti upstream recuperati restano intatti.

```powershell
npm.cmd --prefix gui/wave ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix gui/wave run build
npm.cmd --prefix gui/wave run check
```

Node >=22.12. Il lockfile conserva le versioni delle dipendenze di build
recuperate in GUI-001. `check` ricompila in memoria e confronta gli output.
Nessun watcher, server di sviluppo, framework o installazione globale richiesto.

- `src/live.pug`: layout CoolAdmin adattato, navigazione e stack asset.
- `src/live-content.html`: input di contenuto, ID compatibili col controller attuale.
- `src/wave.scss`: dimensionamento contenuti, font locale e accessibilità.
- `src/shell.js`: menu adattato dal template con focus, inert e tooltip Bootstrap.
- `src/car208.js`: modello 3D della 208 (ADR-0095); usa `three` da `node_modules`, copiato nel vendor dal build. `build-car-model.mjs` genera il file locale `gui/models/car208.bin` da un OBJ.
- `src/chart.js`: adapter Chart.js di campioni originali e gap, con istanza riutilizzata.
- `src/dashboard.js`: preferenze locali, aggiunta/rimozione/ordine widget;
  incluso dal generatore nello stesso asset `gui/js/chart.js`.
- `build.mjs`: Pug/Sass, copia asset originali e licenze, mapping icone da `docs/gui/live-icons.md`.

Output: `backend/static/live.html` e `backend/static/gui/`, 118 file.
Non editarli manualmente. Il manifest generato autorizza 116 route statiche
in `backend/api.py`; sorgenti, directory e file estranei non sono serviti.
I file testuali sono normalizzati LF per riproducibilità Windows/Linux;
i font binari sono copiati byte per byte.
Font Poppins/Font Awesome e Bootstrap sono locali. Il JavaScript demo
CoolAdmin non viene caricato. Il JS Live/modello/mappa esistente mantiene i dati.
La cartografia conserva le proprie dipendenze esterne e il fallback.

GUI-004 collega catalogo/diagnostica e grafico Chart.js con tabella accessibile;
GUI-005 collega feedback/skeleton/spinner alle richieste reali e conserva
snapshot/focus sul retry; matrice e risultati in `docs/gui/motion-verification/`.
GUI-006 completa la regressione finale e verifica bfcache e cartografia reali;
report in `docs/gui/final-verification/`. Debug/Backup resta separato.
GUI-007 rimuove request-status e stabilizza il retry; età/durate Live
formattate da LiveModel in secondi, minuti/secondi, ore/minuti.
GUI-008 aggiunge sei sparklines CoolAdmin nei widget; adapter in src/chart.js,
fonti esistenti e history condivisa, report in docs/gui/widget-sparklines-verification/.
GUI-009 rende le mini-linee morbide e continue, con gradienti rossi per
ricostruzione visiva; tabelle originali e grafico principale preservati.
GUI-010 aggiunge finestra30/60/120/300/custom10..600, history bounded600,
dashboard personalizzabile fino a20 widget e salvataggio locale del layout.
La curva RSSI conserva anche limiti ≥/≤; nessuna nuova route statica.
GUI-011 uniforma padding e toolbar dei widget con tre righe grid;
icon-btn CoolAdmin e ruoli frecce/cestino nella matrice live-icons.md.
Le licenze dei componenti terzi sono incluse negli output; il package WAVE
privato non assegna automaticamente al progetto la licenza del template.

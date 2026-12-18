# ADR-0121 — Pulizia di file inutilizzati, ramo morto e documenti disallineati

Data: 2026-11-13. Stato: accettato (richiesta dell'utente: debiti A8, A9, B3, D1–D5 di `KNOWN_ISSUES`).

## Decisione

- **A8**: tolte da `gui/wave/package.json` le dipendenze `vite`, `chokidar` e `concurrently`, che nessuno script o file usa (la build è `node build.mjs`).
- **A9**: rimossi `backend/static/live-twin.js` e `live.css` con le loro rotte in `api.py` e i test. Il «twin» era già dichiarato storico e non usato ([ADR-0095](0095-live-car-3d-model.md)); nessuna pagina li carica. Restano nella storia di git; i documenti storici che li citano non cambiano.
- **B3**: tolti i due `elif` irraggiungibili di `DrivingRoutes.post` (`merge`, `boundaries`): le due rotte rispondono già `409 trip_preview_required` e i metodi `merge`/`correct` del servizio restano per gli altri chiamanti.
- **D1–D5**: allineati al codice cap di ingestione (8192 byte), `DELETE …/trips/{n}` (410), stato della migrazione grafica e schema di storage; `AI_CONTEXT.md` non esiste più.

## Conseguenze

Meno codice servito e meno dipendenze da installare. Nessun cambiamento di comportamento visibile: le rotte `/live-twin.js` e `/live.css` ora rispondono 404.

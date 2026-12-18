# ADR-0090 — Driving v2 deprecato (policy)

Data: 2026-11-04. Stato: accettata su richiesta utente. Completa [ADR-0089](0089-driving-v2-set-aside.md). GUI-037.

**Decisione.** Tutto il codice legato a Driving v2 è **deprecato**: resta nel repository e continua a funzionare per i dati già salvati, ma non viene esteso e non è raggiungibile dalla GUI. Il flusso supportato è Driving v3 (manovre).

**Ambito deprecato.**
| Area | Elementi |
|---|---|
| Ingest | `driving_contract.py`, `driving_storage.py` (`EventReassemblyService`), MQTT `…/driving/events`, `POST /ingest/driving` |
| Proiezioni e punteggio | `driving_events_v2.py`, `driving_score_v2.py`, `driving_analytics.py` (score v1, insight, route similarity) |
| API | `feed`, `changes`, `events[/{pk}[/context\|raw\|replay]]`, `live`, `quality`, `history`, `trends`, `*comparison`, `rescore`, `trips/{id}/(analytics\|score\|score-v2\|episodes\|breakdown\|quality\|insights\|recommendations\|events\|track)` |
| GUI | `driving-content.html`, `driving.js`, parti evento di `driving-tile.js` (solo `viewToggle` è ancora usato), test browser `driving_browser.py`, `driving_tile_browser.py` |
| Strumenti | `tools/reprocess_driving_v2.py`, `tools/verify_driving_migration.py` |

**Come è marcato.**
1. Banner `DEPRECATED (ADR-0090…)` nei moduli, nei sorgenti GUI e negli strumenti.
2. `backend/deprecation.py`: un `WARNING` per processo e per funzione (`driving_v1_ingest`, `driving_v2_route`) sul logger `wavecar.deprecation`. Nessun cambiamento di comportamento.
3. `GET /driving/capabilities` espone `deprecated` (stato, data, sostituto, ambito) accanto a `maneuvers_v3`.
4. Documentazione: voci `[DEPRECATO]` in API_REFERENCE e CODEBASE_MAP.

**Regole da qui in avanti.** Non aggiungere funzionalità né nuovi chiamanti al v2. Le correzioni di sicurezza o di integrità dei dati restano ammesse. Le tabelle v2 non si modificano e non si cancellano. La rimozione fisica del codice è una decisione separata, da prendere dopo la validazione del v3 su veicolo.

**Conseguenze.** `/driving/trips` conserva `statistics.events` solo per compatibilità. I viaggi già salvati con eventi v2 restano leggibili via API. Il Drive Score resta «Non valutabile».

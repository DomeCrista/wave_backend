# ADR-0089 — Driving v2 messo da parte, Driving v3 unico flusso nella GUI

Data: 2026-11-04. Stato: accettata su richiesta utente («non useremo più la V2 per il momento»). GUI-036, estende WI-122 / ADR-0088.

**Contesto.** Il firmware ha sostituito Driving v2 con le manovre v3 e non pubblica più `driving/events`. Mantenere nella GUI due modelli (eventi v2 con 23 tipi e manovre v3 con 4) avrebbe richiesto adattatori e avrebbe esposto al rischio di confondere i numeri dei tipi (il tipo 3 è «Sterzata» nel v3 e «frenata brusca» nel v2).

**Decisioni.**
1. **Si nasconde, non si cancella.** Restano codice, tabelle, rotte e dati v2 (raw immutabile). Nessun DELETE, nessuna migrazione. Per tornare al v2 basta ripristinare l'inclusione in `gui/wave/build.mjs`, i due script e il markup nascosto.
2. **Live**: la sezione «Driving Events» (`driving-content.html`, `driving.js`) non è più inclusa nella pagina; al suo posto «Manovre di guida». Il file sorgente `driving-content.html`, `driving.js` e il suo test restano nel repository ma non sono caricati dalla Live.
3. **Mappa Live e mappa del viaggio**: i marker sono manovre v3. `live-map.js` accetta un `title` e un `severity_label` dall'elemento (retrocompatibile: i v2 non li hanno); l'adattatore `mapItem` in `maneuvers.js` converte le coordinate e porta la severità v3 (lieve/media/forte) sulla scala di rango della mappa mantenendo l'ordine.
4. **Storico**: `statistics.maneuvers` (riepilogo tipo × severità, dati incompleti, campioni persi) e `maneuvers_total` nell'overview. Il filtro `with_events` («Solo con manovre») e le tile usano le manovre; `statistics.events` (v2) resta nell'API per compatibilità ma la GUI non lo mostra.
5. **Pagina `/trip`**: la tab «Eventi» diventa «Manovre»; i blocchi v2 (timeline, tile, diagnostica, donut) restano nel markup ma nascosti, così `trips.js` non perde i suoi riferimenti. La sezione manovre carica `…/trips/{id}/maneuvers`.
6. **Drive Score**: invariato («Non valutabile»); nessun punteggio dalle manovre.

**Conseguenze.** I test browser manuali `test/frontend/driving_browser.py` e `driving_tile_browser.py` descrivono la sezione v2 e non sono più rappresentativi per la Live. Le API `/driving/devices/{d}/feed|changes|events|live` e i viaggi già salvati con eventi v2 continuano a rispondere. La rimozione del codice v2 (backend, `driving-tile.js`, tile, evidenze, score v2) è un passo separato da decidere.

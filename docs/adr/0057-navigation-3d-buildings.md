# ADR-0057 — Edifici 3D nella navigazione GPS

Data: 2026-10-05. Stato: accettata. Richiesta utente, GUI-012.

La Live usa MapLibre 5.6.0, cartografia raster OSM, camera inclinata a60°
e interpolazione di450ms fra fix contigui. Il raster non contiene geometrie
estrudibili. La richiesta autorizza edifici3D in navigazione e un'anteprima.

Conservare il raster e sovrapporre una sorgente vettoriale OpenFreeMap
pubblica, senza chiave: `https://tiles.openfreemap.org/planet`, layer
`building`, come nell'[esempio ufficiale MapLibre](https://maplibre.org/maplibre-gl-js/docs/examples/display-buildings-in-3d/).
L'overlay `fill-extrusion` precede la linea del percorso; è visibile solo
in `follow`, da zoom15, con altezza piena a16. `overview` lo nasconde.
Scala e base usano `render_height`/`render_min_height`; valori assenti
diventano zero, `hide_3d=true` è escluso. Nessuna altezza ricavata dal GPS.
Le altezze sono quelle del dataset cartografico, non misure del veicolo.

Un errore identificato con il sourceId dell'overlay disabilita gli edifici
per quell'istanza e mostra «edifici 3D non disponibili», conservando
cartografia, percorso e marker. Reset/cambio contesto ricrea la sorgente.
Errori della cartografia principale mantengono lo schema GPS2D esistente.
Attribuzione OpenFreeMap/OSM inclusa. Copertura, accuratezza e disponibilità
dipendono dal fornitore; nessuna tile o credenziale viene versionata.

Camera, interpolazione, gap/no-fix/offline/movimento ridotto e dati API
mantengono i comportamenti esistenti. Il nuovo asset raster richiesto
è solo illustrativo, non un'icona UI né una prova runtime.

Verifica e limiti: GUI-012.

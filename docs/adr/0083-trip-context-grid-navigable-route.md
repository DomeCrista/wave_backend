# ADR-0083 — Contesto viaggio ordinato e mappa navigabile

Data: 2026-11-02. Stato: accettata su richiesta utente. GUI-029.

Sostituire le righe di testo libero sotto il riepilogo con una griglia semantica
di campi: Dispositivo, Stato, Dati acquisiti, Copertura distanza. Tradurre gli
stati in Attivo/Archiviato/Rimosso; preservare identificativi, qualità e assenze.
«Apri viaggio» appartiene allo stesso footer, allineato alla griglia; su schermi
piccoli passa sotto. Applicare la stessa struttura ai metadati nelle tile.

La nuova richiesta supera il vincolo di mappa statica di ADR-0082 per il
riepilogo espanso. Conservare cartografia raster OSM, attribuzione, linee dei
tratti osservati, interruzioni e indicatori CoolAdmin. Aggiungere una camera
locale con pan/zoom e fit dell'intero percorso, senza nuove dipendenze o WebGL.
Nessuna nuova query: si muove la rappresentazione degli stessi dati acquisiti.

Camera Web Mercator condivisa da raster, polilinee e indicatori: trascinamento
mouse/touch, pinch, rotellina, controlli +/−/Mostra tutto con icone CoolAdmin;
regione raggiungibile da tastiera con frecce, +/− e Home. Zoom limitato 0..19,
ancorato al puntatore; fit ripristina estensione e centro originari. Input non
finiti e gesti su contenitori nascosti non alterano la camera.

Ridisegno raggruppato con requestAnimationFrame, richieste raster limitate
all'inquadratura. Callback di tile precedenti non modificano il loader della
vista corrente. I dati del percorso non vengono tagliati, uniti o riscritti
durante la navigazione. Fuori dalla copertura del provider mantenere linea e
indicazione di cartografia non disponibile. Nessun artefatto immagine generato.

Formule, API, backend, firmware, score e dati persistiti invariati. Preferenze
griglia/lista e modale di eliminazione conservati.

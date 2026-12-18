# ADR-0082 — Riepilogo viaggio, stima carburante e modale

Data: 2026-11-02. Stato: accettata su richiesta utente. GUI-028 / WI-119.

## Modale

Il modale Bootstrap va spostato sotto body, fuori dai contesti di overflow e
stacking della shell. Dialog centrato e scrollabile, sopra il backdrop e gli
header CoolAdmin. La conferma attende la fine dell'animazione di apertura prima
di chiudere il modal: Bootstrap ignora hide durante la transizione. Conservare
preview/versione, rimozione logica, focus trap, Escape e annullamento.

## Riepilogo in sola lettura

Nuova GET `/driving/devices/{device}/trips/{id}/overview`, richiesta solo alla
prima espansione. Riutilizza physical_trips/segments e osservazioni esistenti,
senza persistire risultati o modificare schemi, decoder, firmware o score.
Cache browser limitata e identificata da dispositivo, trip, versione e statistiche
di acquisizione, così una lista ricaricata con nuovi dati non conserva una sintesi
precedente. Risposte con versione diversa sono rifiutate.

Eventi totali = rilevazioni originali associabili al viaggio, indipendentemente
dai gruppi visivi e dallo score. Velocità/RPM medi ponderati nel tempo con estremi
qualificati e trapezi, solo intervalli consecutivi <=2s nello stesso segmento e
boot. Fonti fisiche DBC: 0x208 D1-D2 /8 rpm, 0x38D D1-D2 ×0.01 km/h e D3-D4 ×0.1m.
Non usare il proxy velocità ruota di un'altra provenienza per questa media.
Raw CAN osservato, payload completo, età <=2s, dentro i segmenti; multipart dello
stesso istante riuniti prima dell'integrazione. Zero resta un valore valido.

## Modello carburante fornito dall'utente

Identificativo `user_puretech_warm_v1`. Formula del TXT allegato alla richiesta:

`rate_Lh = 0.22 + 0.00004936 * max(0, torque_raw - 40) * rpm * (air_raw / 64)`.

RPM <300: motore fermo, flusso zero. Cut-off con pedal_raw=0, torque_raw<=44,
RPM>950 e velocità>10: flusso zero. Usare il confine RPM=300 dello snippet fornito.
torque_raw/pedal_raw da 0x208 D3/D4; air_raw da 0x468 D3. Byte grezzi del modello,
non segnali fisici rinominati: in particolare non applicare qui la conversione
DBC della coppia in Nm. DBC e mapping fisici restano invariati; l'interpretazione
di 0x468 D3 come fattore di carico è esclusivamente un'ipotesi del modello utente.

Ignorare completamente temp_bank/temp_val e il moltiplicatore a freddo come
richiesto. Non dichiarare una calibrazione MyPeugeot o una validazione fisica.
La GUI identifica esplicitamente i valori come stimati e mostra il tempo coperto.

Integrare il flusso sinistro ×dt/3600 solo quando gli estremi sono qualificati,
senza attraversare gap >2s, cambi boot o segmento. Dati mancanti non diventano
zero. La distanza del rapporto deve coprire esattamente gli stessi intervalli:
delta contatore ruote con wrap/plausibilità già usati nello storico, altrimenti
integrale velocità. Rapporto L/100km = litri / distanza ×100, solo con distanza
positiva e ambito temporale coincidente. Non fare la media dei rapporti istantanei.

## Percorso e presentazione

Percorso completo delle posizioni GPS osservate entro il viaggio, senza inventare
partenza/arrivo mancanti. Fix <=3s, clock intero lossless, separazione dei tratti
per boot/segmento o gap >3s. Nessuna troncatura ai primi campioni del replay.
Mappa statica raster OSM con polilinee SVG native, fit dell'intera estensione,
icone CoolAdmin di partenza/arrivo osservati e attribuzione; nessuna istanza
interattiva/WebGL per riga. Cartografia assente: mantenere la linea e dirlo.

Griglia di quattro metriche e mappa; skeleton CoolAdmin per i testi e spinner
per il percorso. Errori con Riprova; indisponibilità esplicite. Nessuna immagine
generata dall'assistente o screenshot nei test; la mappa è rendering dei dati GUI.

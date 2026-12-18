# ADR-0101 — Struttura della strada dalla mappa per l'ambiente del modello 3D

Data: 2026-11-07. Stato: accettato. Richiesta esplicita dell'utente (GUI-053). Aggiorna ADR-0100 al punto «la mappa decide solo la zona».

## Contesto

Con ADR-0100 la scena intorno all'auto era inventata: la mappa sceglieva solo il tipo di zona. L'utente ha chiesto che l'ambiente segua la
strada reale: rotatorie, incroci, centri abitati, statali. I tile OpenMapTiles (`transportation`) hanno classe, senso unico e livello delle
strade, ma nessun attributo per le rotatorie, e le linee arrivano spezzate e sovrapposte ai bordi dei tile.

## Decisione

- **Percorso in metri lungo la strada**: dalla posizione e dalla direzione dell'auto si aggancia la strada e la si percorre sui tile già
  caricati (≈ 420 m avanti, 120 dietro). Incroci, rotatoria e zone sono distanze lungo questo percorso; la scena le riporta lungo la propria
  strada con l'odometro. Resta valido ADR-0100: niente è posto alle coordinate GPS, la carreggiata è libera per costruzione.
- **Rotatoria riconosciuta dalla forma** (anello a senso unico antiorario, chiuso, quasi circolare, senza angoli retti). Viene disegnata
  dalla scena (non c'è nel kit) e posata rigida con il centro a sinistra della strada a distanza pari al raggio: girandole attorno, la curva
  della strada ha quel centro.
- **Zona «Statale»** per autostrade, superstrade e statali fuori dai centri; le zone possono cambiare lungo il percorso.
- Senza mappa, direzione o strada agganciata, la scena torna inventata (GUI-052).

## Conseguenze

- La struttura dipende dalla qualità dei dati OSM e dall'aggancio: strade complanari vicine o GPS impreciso possono dare un piano sbagliato
  per qualche secondo.
- Dopo una rotatoria il percorso non è noto finché la lettura successiva non lo ritrova.
- Un calcolo in più ogni 3 s sul thread principale (decine di ms).

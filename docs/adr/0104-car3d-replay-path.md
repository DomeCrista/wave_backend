# ADR-0104 — Replay 3D: posa dell'auto dal percorso dell'intero viaggio

Data: 2026-11-10. Stato: accettato. Richiesta esplicita dell'utente (GUI-055). Aggiorna ADR-0102 per il solo replay; la Live resta
come in ADR-0102.

## Contesto

ADR-0102 aggancia l'auto alla strada e la porta avanti con la velocità delle ruote, correggendola a ogni fix GPS: è l'unico modo nella
Live, dove il futuro non è noto. Nel replay la stessa logica produce slittamenti, passi indietro e riagganci visibili, mentre il
tracciato completo è già caricato dalla pagina (`/replay`, fino a 10 000 righe).

## Decisione

- **Percorso calcolato una volta per viaggio** (`WaveDrivePath`): distanza dalle ruote, forma da una regressione robusta dei fix sulla
  distanza, lunghezza d'arco riportata all'odometro. La posa dell'auto è una funzione pura del tempo del replay: niente estrapolazione
  né correzioni a posteriori.
- **Aggancio alla strada a ogni fotogramma** dal punto del percorso (`WaveWorld.follower`); i cambi (strada, costruzione del mondo,
  fuori strada) si sfumano sulla distanza percorsa, una ricerca riposiziona subito.
- **Orologio della scena** fra due cursori del replay, richiamato dolcemente; senza cursori nuovi oltre 300 ms l'auto aspetta.
- Fuori dal percorso (buchi lunghi, prima del primo fix) resta il comportamento di ADR-0102.

## Conseguenze

- Il replay non mostra più il rumore GPS lungo la strada (±2 m sui viaggi reali): la distanza è quella delle ruote.
- La qualità dell'aggancio dipende ancora dalla rete dei tile (ADR-0102) finché la fase 2 di GUI-055 non costruisce le strade del
  viaggio intero.
- Costo: un fit per viaggio (decine di ms per 20 km) al caricamento del percorso.

## Aggiornamento 2026-11-10 — strade da OpenStreetMap (GUI-055 fase 2)

- **Fonte** (superata da [ADR-0105](0105-osm-roads-local-extract.md): estratto locale servito dal backend, Overpass solo fuori copertura):
  OpenStreetMap via Overpass, chiesto dal browser per celle della griglia z15 lungo il tracciato (non il tracciato stesso),
  con cache nel browser (IndexedDB, 30 giorni). Niente proxy nel backend: il server non chiama servizi esterni. Credito
  «© OpenStreetMap contributors» nella card 3D (ODbL).
- **Strade come grafo** (`WaveRoadGraph`): incroci con forma propria e rotatorie come curve chiuse; la resa GUI-054 dai tile resta come
  ripiego e per la Live.
- **Auto sul tragitto**: map matching (Viterbi) dell'intero viaggio sul grafo, tragitto con angoli arrotondati nella corsia di destra,
  avanzamento con l'odometro. Sostituisce, dove c'è il grafo, l'aggancio per fotogramma alla strada più vicina.

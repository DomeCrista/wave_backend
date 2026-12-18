# ADR-0100 — Ambiente intorno al modello 3D: scena procedurale lungo la strada

Data: 2026-11-07. Stato: accettato. Richiesta esplicita dell'utente (GUI-052).

## Contesto

Lo spike GUI-049 metteva nella scena i poligoni degli edifici della mappa alla loro posizione GPS. La strada della scena però non è
georeferenziata (segue linee della telecamera e sterzo): errore GPS e curve facevano cadere edifici sulla carreggiata, e l'utente lo ha
giudicato fallito. L'utente ha fornito il kit `LowPoly_City_01` (OBJ, ~720 oggetti, una palette di colori come texture, licenza sconosciuta)
e chiesto una scena casuale ma coerente con la zona reale, senza palazzi davanti alla carreggiata, usando i pezzi di strada del kit
allineati alle linee di corsia.

## Decisione

- **Coordinate della strada, non del mondo**: ogni oggetto ha una distanza lungo la strada e una distanza dal bordo del marciapiede
  (≥ 0). Lo shader lo porta sulla stessa curva dell'asfalto. La carreggiata è libera per costruzione, a qualunque errore GPS.
- **La mappa decide solo la zona** (aggiornato da [ADR-0101](0101-car3d-map-structure.md): anche incroci, rotatorie e zone lungo il percorso) (città, periferia, strada extraurbana) dai tile già caricati: densità e copertura degli edifici,
  uso del suolo, classe della strada. Soglie dedotte, da tarare.
- **Strada del kit allineata alla telecamera**: la mezzeria del pezzo `road_a` va sulla linea sinistra, la linea di bordo sulla destra;
  in strada extraurbana resta l'asfalto procedurale.
- **Asset nel repository** (`backend/static/gui/models/city.bin`, `city-palette.jpg`), come `car208.bin` (ADR-0095): repository privato,
  licenza del kit sconosciuta. Se il repository diventasse pubblico o condiviso vanno rimossi o va chiarita la licenza. Il kit
  sorgente (`3dModel/`, 1,4 GB) resta fuori dal repository (`.gitignore`); `gui/wave/build-city-model.mjs` lo riconverte.
- Lo spike GUI-049 è rimosso (impostazione «Edifici della mappa», prismi, taglio sulla traccia); `buildings.js` resta per la geometria
  della mappa (metri, impronte, posa della mappa a terra).

## Conseguenze

- La scena non mostra i luoghi veri: incroci e edifici sono inventati, coerenti solo con il tipo di zona.
- 6,2 MB in più da scaricare quando l'ambiente è acceso (default «Automatico»).
- Rigenerare l'asset richiede il kit originale, non nel repository.

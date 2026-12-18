# ADR-0095 — Modello 3D della 208 per cinture e sportelli

Data: 2026-11-06. Stato: accettato. Richiesta esplicita dell'utente.

## Contesto

L'utente ha chiesto di mostrare cinture, sportelli e bagagliaio su una sagoma fedele della propria auto
(Peugeot 208 II GT restyling dal 2023, grigio metallizzato, tetto grigio). `docs/gui/README.md` dice di non ripristinare
il twin storico e `live-layout-components.md` di non aggiungere nuovi SVG per icone: la richiesta esplicita li supera solo
per questo elemento. Il twin (`live-twin.js`) resta storico e non usato.

Un primo modello generato da codice è stato scartato dall'utente: non somigliava alla sua auto. L'utente ha poi fornito
un modello OBJ di una 208 del 2021 (538.000 triangoli, parti già separate), usato da questa decisione.

## Decisione

- **Conversione**: `gui/wave/build-car-model.mjs` trasforma l'OBJ in `backend/static/gui/models/car208.bin`: parti per
  porta e portellone con tagli netti, vertici quantizzati, semplificazione con `meshoptimizer` (dipendenza di sviluppo).
- **Adattamento all'auto dell'utente**, nel convertitore: tetto in tinta al posto del panoramico, specchietti e passaruota
  neri (GT), niente leone sul portellone, 3 barre orizzontali nei fanali posteriori, niente antenna a stilo, pneumatici
  semplici disegnati a runtime (la mesh originale copriva i cerchi).
- **File nel repository** (decisione dell'utente, 2026-11-06): `car208.bin` è tracciato anche se la licenza del modello è sconosciuta,
  perché il repository è privato. Contiene anche il numero di targa (opzione `--plate`). Se il repository diventasse pubblico o
  condiviso va rimosso, targa compresa. Senza il file la Live mostra solo l'elenco testuale; `api.py` risponde 404 per un asset mancante.
- **three.js 0.170.0** (MIT) come vendor locale, caricato con `import()` solo nella Live, dopo il primo disegno.
- **Vista predefinita** dall'alto e da dietro, centrata sul portellone: entrambi i lati si leggono insieme.
- **Rendering solo su richiesta**; l'elenco testuale resta la fonte accessibile e il modello riflette gli stessi stati
  (`LiveModel.carState`). Rispetta `prefers-reduced-motion`. Guida a sinistra assunta: `driver` è il lato +x del modello.

## Conseguenze

- Il frontale resta pre-restyling (griglia, fari, "dente" LED): non si vede nella vista predefinita, ma ruotando sì.
- Asset da circa 5 MB scaricato a ogni apertura della Live (`no-cache`), accettabile in rete locale; non misurato su mobile.
- Rendere pubblico il repository richiede prima di chiarire la licenza del modello. Rigenerarlo richiede l'OBJ originale, non nel repository.

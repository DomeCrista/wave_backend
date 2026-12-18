# ADR-0098 — Griglia di pagina personalizzabile in Live

Data: 2026-11-06. Stato: accettato. Richiesta esplicita dell'utente.

## Decisione

- **Griglia a 12 colonne con righe fisse** (`layout-grid.js`, senza nuove dipendenze): ogni sezione ha colonna, riga, larghezza e altezza. Le dimensioni scelte sono reali: se il contenuto non entra, la sezione scorre al suo interno.
- **Gravità verticale**: ogni sezione sale al primo posto libero (`settle`), quindi non restano buchi in verticale e non ci sono sovrapposizioni. Gli spazi vuoti in orizzontale restano possibili.
- **«Stato del veicolo» diviso in sezioni autonome** (carburante, modalità, modello 3D, cinture, sportelli, luci, corsia, origine dati): il pannello contenitore non esiste più.
- **Le sezioni rimosse restano nel DOM**, nascoste: il codice che le aggiorna per id non cambia.
- **Layout solo nel browser** (`localStorage` `wave.layout.live`), come le altre preferenze GUI. Dati non validi ⇒ predefiniti; sezioni nuove nel catalogo ⇒ in fondo.
- **Sotto 992 px** le sezioni vanno in colonna ad altezza naturale, nell'ordine del layout; spostamento e ridimensionamento sono disattivati.
- **Tastiera**: frecce per spostare, Maiusc+frecce per ridimensionare, Canc per rimuovere. Esc annulla un trascinamento.

## Conseguenze

- Copre solo Live · In diretta. Ultimo viaggio, Storico, `/trip` e Guida restano fissi.
- Le card KPI e i widget di «Misure in tempo reale» restano dentro la loro sezione, con la personalizzazione che avevano già.
- Il layout non segue l'utente su altri browser o dispositivi.
- Durante la modifica un velo copre mappa e modello 3D, che non sono utilizzabili finché non si preme «Fine».

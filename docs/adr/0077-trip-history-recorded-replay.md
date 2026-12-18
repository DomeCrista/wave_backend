# ADR-0077 — Storico Viaggi e replay dei dati registrati

Accettata per l'implementazione richiesta dall'utente il1novembre2026. WI-118 / GUI-023.

Estendere physical_trips/segments/merges, senza un secondo modello viaggi. Schema8
additivo: metadata logici, audit append-only, preview server TTL10min con fingerprint
dei dati coinvolti. Commit BEGIN IMMEDIATE, controllo versione, idempotenza e undo
solo su snapshot ancora corrispondenti. Nessuna cancellazione acquisita.

Ritirare DELETE HTTP fisica (410), proteggere i vecchi boundaries/merge (409),
riusare API di ingestione, decoder, qualità, score e job. Invalidare run tramite
boundary_version conservando risultati storici e pubblicare aggiornamenti feed.

Un solo asse di replay: monotono del boot o UTC osservato stabile fra boot.
Gap preservati, nessuna interpolazione dei segnali o GPS attraverso dati mancanti.
Distinguere proxy di velocità semantico e velocità firmware per provenienza/curva.

Stessa shell CoolAdmin/Pug/SCSS, Chart.js, loader e stile MapLibre esistenti;
tileDriving condivisa. Export paginati con ambito, mai dichiarati bus completo.
Decisioni e limiti: `../development/trip-history-replay-implementation-2026-11-01.md`.

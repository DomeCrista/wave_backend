# ADR-0158 — Calendario dei viaggi: sezione propria e lettura leggera dei riassunti

Data: 2026-12-01. Stato: accettato. Lavoro: WI-172, GUI-096.

## Contesto
Serve un calendario a quadretti (giorni × settimane, giorni × ore) dei viaggi dell'ultimo anno. `/driving/trips` e `/api/costs/summary` ricalcolano le statistiche (KNOWN_ISSUES P1/F32) e non sono adatti a una pagina che mostra solo inizio, durata e km.

## Decisione
- Endpoint nuovo `GET /api/trips/calendar` che legge solo `physical_trips`, `trip_titles` e `trip_digests` (inizio, `distance_km`, `duration_min`); non costruisce riassunti. I viaggi senza riassunto compaiono lo stesso, con valori nulli, così il conteggio dei viaggi è completo.
- Giorno, giorno della settimana e ora sono calcolati dal backend con `trip_digest.local_time` (Europe/Rome): il browser non rifà fusi orari né ora legale.
- Il calendario è una sezione propria di Next («Calendario», `#/calendario`) e non una scheda di Viaggi: la griglia annuale è larga e l'elenco dei viaggi di Next è già diviso in due colonne (elenco e dettaglio).
- Intensità a 5 livelli (0 e quartili dei valori positivi) calcolata nel browser, con colori dai token del tema.

## Alternative scartate
- Riusare `/api/costs/summary`: pesante e limitato a intervalli scelti dall'elenco.
- Scheda dentro Viaggi: poco spazio sul sito, rotte `#/trips/...` già usate per id e replay.

# ADR-0145 — Stati dei viaggi aggiornati subito quando un campione li cambia

Data: 2026-11-29. Stato: accettato (richiesta dell'utente: messaggio appena il viaggio diventa in corso o concluso). Lavoro: WI-158.

## Contesto
Gli avvisi di viaggio leggono `physical_trips`, scritto dall'analytics al massimo ogni 30 s per dispositivo; il monitor controllava ogni 5 s.

## Decisione
- L'ingest riconosce il campione che cambia uno stato, con gli stessi criteri di `sessionize`; solo quello salta l'intervallo di 30 s.
- La fonte dello stato resta `sessionize`: l'ingest non crea viaggi né manda messaggi.
- Il worker aggiorna prima confini e stati, sveglia il monitor, poi ricalcola; un aggiornamento urgente passa fra un viaggio e l'altro del ricalcolo, sullo stesso thread.
- I link dei messaggi puntano all'interfaccia Next (`/next#/…`).

## Alternative scartate
- Intervallo di pochi secondi finché non c'è un viaggio in corso: calcoli ripetuti a quadro acceso e motore spento, e una finestra a parte per la fine.
- Avviso mandato direttamente dall'ingest: il viaggio non ha ancora un numero e la deduplica è per viaggio.

## Conseguenze
Di norma due calcoli in più per viaggio. Lo stato in memoria si perde al riavvio: al massimo un calcolo in più.

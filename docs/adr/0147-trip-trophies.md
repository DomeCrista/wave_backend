# ADR-0147 — Coppe dei viaggi come proiezione dei riassunti

Data: 2026-11-30. Stato: accettato (richiesta dell'utente). Lavoro: WI-161, GUI-085.

## Contesto
L'utente vuole achievement per viaggio, standard e personalizzati, validi anche per i viaggi passati, nel sito, su Telegram e nel commento di Gemini.

## Decisione
- Le coppe si **calcolano** dai riassunti dei viaggi (`trip_digests`), non si salvano per viaggio: sono una proiezione come i riassunti (regola 2 del progetto). Retroattive per costruzione; unione, divisione e nuovo giudizio le ricalcolano.
- Si salvano solo le **regole personali** (`achievement_rules`): 1–4 condizioni in AND su un elenco fisso di grandezze del riassunto, niente espressioni libere.
- Viaggi valutati in ordine di partenza; le coppe di storia (record, 1000 km, 100 viaggi) guardano solo i viaggi precedenti, così un viaggio nuovo non toglie coppe ai vecchi.
- Dato assente = condizione non soddisfatta, mai zero.
- Telegram: blocco nel messaggio di fine viaggio, solo per i viaggi nuovi, con un evento proprio (`trip_achievements`, interruttori «attivo» e «Telegram»), prima del commento dell'assistente.
- Gemini riceve le coppe del viaggio (nome, descrizione, livello) e le cita in una frase; nessun id, nessuna posizione.

## Alternative scartate
- Tabella delle coppe vinte per viaggio: andrebbe tenuta allineata a unioni, divisioni, nuovi riassunti e regole cambiate, e ricalcolata comunque per essere retroattiva.
- Regole personali come espressioni: più potenti ma da validare e spiegare; le condizioni in AND coprono i casi chiesti.

## Conseguenze
Calcolo in memoria con cache per dispositivo (firma: riassunti, giudizi, viaggi validi, versione delle regole). Una regola personale cambiata cambia i dati inviati a Gemini dei viaggi interessati. Schema DB: una tabella nuova creata dal servizio, `user_version` invariato.

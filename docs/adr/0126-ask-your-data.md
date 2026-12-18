# ADR-0126 — «Chiedi ai tuoi dati»: domande in italiano su viaggi, spese e manutenzione

Data: 2026-11-13. Stato: accettato (richiesta dell'utente). Estende [ADR-0107](0107-gemini-driving-assistant.md) (il backend calcola, il modello parla) e [ADR-0106](0106-telegram-notifications.md) (bot).

## Contesto

L'utente usa il sito quasi solo dal telefono e vuole chiedere cose come «quanto ho speso di benzina a ottobre?» invece di cercare nelle pagine. Gemini è nel free tier (poche richieste al giorno sui modelli grandi) e l'app ha regole di onestà sui numeri (stima ≠ misura, assente ≠ zero).

## Decisione

- **Il modello non vede i dati e non scrive la risposta.** Legge la domanda e restituisce un **piano** a schema fisso: `intent` (14 valori, tra cui `non_supportata`), `period` (12 valori), `month`/`year` per «un mese specifico», `compare`. Verso Gemini escono solo la frase dell'utente (3–300 caratteri) e la data di oggi: nessun dato, id o coordinata.
- **Il backend risolve e calcola** (`backend/data_questions.py`): il periodo in ora italiana (un mese nominato senza anno è l'ultimo già cominciato; «sempre» = al massimo 3650 giorni), poi le funzioni che già alimentano le pagine: `CostService.summary` (spesa alla pompa, litri, prezzo medio, costo FIFO del carburante bruciato), `week_stats` sui digest (km, viaggi, ore, consumo, viaggio più lungo, stile), `RefuelService.list`, `MaintenanceService.status` e `cost_summary`. La risposta è scritta con **modelli di testo fissi**: ogni cifra viene dal database, le stime lo dicono («circa», «stima»), un periodo senza dati lo dice invece di mostrare zero.
- **Confronto**: se `compare` è vero e la grandezza si presta, si ricalcola la stessa grandezza sulla finestra di pari lunghezza che precede il periodo, e la risposta riporta la differenza.
- **Una sola richiesta per domanda**, fatta al modello con **più richieste al giorno** (`AiInsights.plan_question`: ordinamento per limite giornaliero decrescente), senza ragionamento. I modelli grandi restano per i commenti ai viaggi. Il piano è tenuto in memoria (100 voci, per testo e giorno): la stessa domanda non costa una seconda richiesta. Un piano che infrange lo schema fa passare al modello successivo (come per i commenti); il budget e il registro delle chiamate sono quelli di ADR-0107/0117.
- **Interfacce**: `POST /api/insights/ask` (dispositivo = il primo) e `POST /api/insights/devices/{device}/ask`, corpo `{question}`; card «Chiedi ai tuoi dati» in cima alla pagina `/assistant` (campo, esempi toccabili, cronologia della sessione); bot Telegram: `/chiedi <domanda>` o qualunque testo semplice del chat del proprietario (la risposta passa dall'outbox, in un thread per non bloccare il polling).
- **Fuori ambito**: domande aperte sui consigli («come guido meglio?»: è il coaching, ADR-0127), più dispositivi nella stessa domanda, grafici nelle risposte, SQL generato dal modello (escluso per sicurezza e per la regola «il codice è la fonte di verità»).

## Conseguenze

- Costo: al più una richiesta di Gemini per domanda, quasi sempre dal modello lite (500 al giorno).
- Un'intenzione nuova è un valore dell'enum, un metodo `_<intent>` e un test: il modello non può chiedere ciò che il backend non sa calcolare.
- Se Gemini non risponde la domanda fallisce con un messaggio chiaro (`503 unavailable`); non c'è un riconoscitore di ripiego senza modello **[D: da valutare se serve]**.
- Telegram: ogni messaggio di testo del proprietario è ora una domanda (se l'assistente è attivo); con l'assistente spento il bot risponde solo ai comandi come prima.

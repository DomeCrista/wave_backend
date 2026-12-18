# ADR-0112 — Generazione dell'assistente in background, con avanzamento reale

Data: 2026-11-12. Stato: accettato (richiesta dell'utente, WI-132). Si appoggia su [ADR-0107](0107-gemini-driving-assistant.md).

## Contesto

Premendo «Scrivi il commento» la pagina restava in attesa di una sola richiesta HTTP fino a 90 secondi e poi mostrava «TimeoutError: The read operation timed out»:
non era il proxy ma la chiamata a Gemini (60 s di lettura). Il backend ritentava lo stesso modello lento, consumando richieste e tempo senza arrivare al
modello di ripiego. Il testo, quando arriva, è comunque salvato nel database.

## Decisione

| Tema | Decisione |
|---|---|
| Timeout | Una chiamata a Gemini si interrompe dopo 40 s (`TIMEOUT_S`) e vale come errore `timeout`: si passa **subito** al modello successivo, senza ritentare quello lento (gli errori 5xx e di rete restano ritentati). Due modelli stanno nei 90 s (`DEADLINE_S`). |
| Scadenza | I 90 s partono quando la generazione prende il turno, non quando la richiesta entra in coda. |
| Job | `POST .../trips/{id}/ai` con `{"background": true}` risponde **202** con il job; la generazione prosegue in un thread (una alla volta). Un secondo avvio sullo stesso viaggio si unisce al job in corso. I job finiti restano leggibili 10 minuti. La POST senza `background` resta sincrona (test, strumenti). |
| Stato | `GET .../trips/{id}/ai/job`: `state` (running/done/failed), `phase` (queued, spacing, asking, retrying, limit, fallback, checking), `model`, `wait_s`/`until_ms` (conto alla rovescia), `elapsed_s`, `deadline_s`, `insight` o `error`. |
| GUI | La pagina interroga il job ogni secondo e mostra la fase in parole e una barra del **tempo usato sul massimo**: la percentuale vera non esiste (il modello non la espone). Se la pagina viene ricaricata durante la generazione, riprende il job in corso; il testo è salvato dal backend. |

## Conseguenze

- Nessuna richiesta HTTP resta aperta a lungo: il limite del proxy non può più interrompere la generazione.
- I job sono in memoria: un riavvio del backend li perde (il testo già scritto no).

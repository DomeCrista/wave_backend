# ADR-0124 — Riepilogo settimanale su Telegram e commento dell'assistente nelle schede

Data: 2026-11-13. Stato: accettato (richiesta dell'utente: chiudere WI-132). Completa [ADR-0107](0107-gemini-driving-assistant.md) (decisione D4 del WI-132) e [ADR-0106](0106-telegram-notifications.md).

## Contesto

Del WI-132 restavano tre cose: il riepilogo settimanale su Telegram, la scheda del commento nel dettaglio viaggio e la card nella Live home. Il commento dell'assistente si vedeva solo nella riga espansa dello Storico e nella pagina Assistente.

## Decisione

- **Settimana locale**: da lunedì 00:00 al lunedì dopo, ora italiana (`weekly_summary.week_bounds`, con l'ora legale: una settimana può durare 167 o 169 ore).
- **Numeri deterministici** (`backend/weekly_summary.py`, `WeeklySummary`): viaggi, km, ore, giorni di guida, consumo medio (pesato sui km con litri), viaggio più lungo, stile giudicato dall'utente, manovre ogni 100 km; confronto con la settimana prima; spesa dalla pagina Costi (rifornimenti e carburante consumato, stima). I viaggi sotto i 300 m non contano.
- **Evento `week_summary`** («Riepilogo settimanale»): dal lunedì all'ora scelta (default 8, parametro `hour` 0..23, ora italiana) il backend invia **una volta** il riepilogo della settimana appena finita, per dispositivo (chiave `dispositivo:lunedì` in `notified_events`); se era spento recupera fino al lunedì dopo; una settimana senza viaggi o che non si riesce a costruire si salta una volta sola. Interruttori come gli altri eventi (sito, Telegram).
- **Commento dell'assistente** (evento `week_ai`, interruttori «Scrivi dopo ogni riepilogo» e «Aggiungi a Telegram», stessa logica di `trip_ai`): `AiInsights.week_report` con prompt e schema propri (`WEEK_PROMPT`, `WEEK_SCHEMA`: `summary`, `highlights` 1–3, `tip`), validati con le stesse regole dei viaggi (niente link, al massimo una cifra non presente nei dati). I dati che escono sono solo aggregati (`public_week`: nessun id, nessuna data esatta, nessun luogo). Salvato in `ai_insights` (`kind = week_report`), non si rigenera a numeri uguali; si aggiunge allo stesso messaggio (ancora in coda, o modificato se già inviato). `_generate`/`_try_model` ricevono prompt, schema, validatore e versione (`TRIP_SPEC`/`WEEK_SPEC`): i viaggi non cambiano.
- **Comando `/settimana`**: i numeri della settimana in corso, senza confronto né assistente.
- **GUI**: scheda «Commento dell'assistente» nel dettaglio viaggio (`trip-ai-card`, catalogo `TRIP_LAYOUT`) e card nella Live home (`lt-ai-card`, catalogo `LT_LAYOUT`): riusano `WaveAiInsight.mount`, quindi mostrano il testo salvato o il modo di scriverlo; si riempiono di nuovo solo quando cambia il viaggio. Sulla pagina Notifiche le soglie hanno ora il proprio intervallo (`PARAM_RANGE`) e i testi dei preferiti non parlano più del browser.

## Conseguenze

Una chiamata a Gemini a settimana per dispositivo, nella quota già prevista (modelli Flash). Il primo avvio dopo l'aggiornamento invia subito il riepilogo dell'ultima settimana se è già passato il lunedì all'ora scelta. Il consumo e il costo del carburante consumato restano stime e il messaggio lo dice.

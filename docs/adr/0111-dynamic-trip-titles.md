# ADR-0111 — Titoli dinamici dei viaggi

Data: 2026-11-12. Stato: accettato (richiesta esplicita dell'utente, WI-132). Si appoggia su [ADR-0110](0110-assistant-route-eco-weather-telegram-rating.md) (coordinate arrotondate verso Gemini).

## Contesto

I viaggi finiti si chiamavano «Viaggio 18»: un numero che non dice niente. L'utente vuole titoli come «Viaggio pomeridiano da Moncalieri a Torino»,
«Uscita a Torino da Moncalieri» o «Giro serale per Moncalieri» (stesso paese), generati a fine viaggio dalla posizione GPS.

## Decisione

| Tema | Decisione |
|---|---|
| Dove nasce | Campo `title` nella **stessa risposta** a Gemini del testo di fine viaggio (nessuna richiesta in più). Prompt v5: fascia oraria da `viaggio.when.part`, località dalle coordinate di `viaggio.route` solo se il modello ne è sicuro, giro se partenza e arrivo sono nella stessa zona, mai «Viaggio» seguito da un numero. Massimo 70 caratteri, senza punto finale, stessi controlli del resto (niente coordinate o link, numeri presenti nei dati). |
| Dove vive | Tabella nuova `trip_titles(trip_id, title, source 'auto'\|'ai', created_at_ms)`, **non** `physical_trips.name`: il nome è dell'utente, ha versioni, anteprima e annulla. |
| Priorità in lista e dettaglio | nome dell'utente › nome scelto dalla Live › titolo dell'assistente › «Viaggio N». `automatic_name` diventa il titolo (segnaposto del rinomina). |
| Senza modello | `auto_title` (nessuna chiamata): «Viaggio serale di venerdì» o «Giro serale di venerdì» se partenza e arrivo distano meno di ~3 km. Si salva a fine viaggio anche con l'assistente spento o senza quota; il titolo del modello lo sostituisce, mai il contrario. Senza geocodifica il ripiego non nomina località. |
| Telegram | L'intestazione «Viaggio 18 concluso» diventa «<titolo> · concluso» quando arriva il testo dell'assistente; `/ultimoviaggio` usa il nome mostrato. |
| Viaggi unificati o rimossi | Niente titolo (chiave esterna): torna «Viaggio N» finché non se ne genera uno. |

## Conseguenze

- `PROMPT_VERSION` 5: i testi salvati si riscrivono alla richiesta successiva (ogni riscrittura costa una richiesta Gemini).
- I viaggi già conclusi restano «Viaggio N» finché non hanno un titolo: «Riscrivi» nello Storico lo genera.
- Il messaggio Telegram parte ancora con «Viaggio N concluso» e si corregge pochi secondi dopo.
- La notifica in-app (campanella) mantiene il titolo originale.

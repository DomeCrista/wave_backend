# ADR-0117 — Cruscotto dell'assistente: registro delle chiamate a Gemini e griglia personalizzabile

Data: 2026-11-13. Stato: accettato (richiesta dell'utente, GUI-059). Estende [ADR-0107](0107-gemini-driving-assistant.md) e [ADR-0116](0116-gemini-official-sdk.md).

## Contesto

La pagina Assistente mostrava solo le richieste di oggi per modello. La console di Google (AI Studio) mostra invece richieste, successi, errori, token e latenza nel tempo, ma è un altro sito e non sa quale modello della nostra catena ha risposto davvero. Si vuole la stessa vista nel sito, con la griglia personalizzabile delle altre pagine.

## Decisione

- **Registro delle chiamate**: tabella additiva `gemini_calls` (`at_ms`, `model`, `outcome`, `latency_ms`, `input_tokens`, `output_tokens`, `detail`; indice su `at_ms`; `user_version` invariato), creata al primo avvio anche su database già esistenti. Ogni chiamata **reale** a Google ne scrive una riga (`AiInsights._try_model`): esito `ok`, `rejected` (la risposta ha rotto le regole e un altro modello ha avuto il turno) o il tipo di `GeminiError` (`retry`, `timeout`, `quota`, `minute`, `gone`, `auth`, `thinking`, `invalid`). Le richieste negate dal budget non sono chiamate e non si registrano. Scrivere il registro non può mai far fallire una generazione. Si conservano 35 giorni.
- **Token** dalla risposta dell'SDK (`usage_metadata`): input e output, quest'ultimo con il ragionamento (si paga come l'output). Vuoti se il servizio non li dichiara.
- **API**: `GET /api/insights/ai/stats?range=1h|24h|7d|30d&model=` restituisce totali, serie a intervalli (5 min, 1 h, 6 h, 1 giorno), ripartizioni per modello e per tipo di errore e gli ultimi errori. Solo lettura, mai la chiave. `ai/status` resta com'è.
- **Pagina** `/assistant` a griglia (`WaveLayoutGrid`, layout nel browser come Costi): periodo e modello, 8 card (richieste, successo, errori, latenza, token di input e output, richieste rimaste oggi, azzeramento quota) e 6 grafici (richieste e successo, errori per tipo, richieste, token di input e token di output per modello, latenza), più i pannelli di prima (quota, stato, ultimi giorni, ultimi commenti) e gli ultimi errori.
- **Label dei modelli**: `model-label.js` ricava un nome leggibile da qualunque id («gemini-4-hydrogen» → «Gemini 4 Hydrogen») e il ruolo nella catena (Principale, Alternativo, Ripiego); usato anche nella nota dei commenti dei viaggi.

## Conseguenze

Il cruscotto mostra solo ciò che è successo **dopo** l'aggiornamento: lo storico precedente non esiste e le serie partono vuote. Costo: una riga per chiamata (poche decine al giorno). I numeri possono differire da AI Studio: qui non si contano i tentativi bloccati prima di partire né le chiamate fatte da altri progetti con la stessa chiave.

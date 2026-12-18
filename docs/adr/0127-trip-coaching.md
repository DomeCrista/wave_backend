# ADR-0127 — Coaching per viaggio nell'assistente

Data: 2026-11-13. Stato: accettato (richiesta dell'utente). Estende [ADR-0107](0107-gemini-driving-assistant.md) e [ADR-0110](0110-assistant-route-eco-weather-telegram-rating.md).

## Contesto

Il commento dell'assistente dice com'è andato il viaggio e dà un consiglio finale, ma non dice **su cosa lavorare** né se ci si sta riuscendo. I dati per farlo ci sono già nei digest dei viaggi (manovre per tipo, tempo oltre 130 km/h, motore acceso da fermo, rilascio). Il free tier di Gemini lascia poche richieste al giorno: niente chiamate in più.

## Decisione

- **Il confronto è con il solito dell'utente, mai con un ideale** (`backend/coaching.py`, funzione pura `build_coaching`). Per sei abitudini (frenate, accelerazioni e curve decise ogni 100 km; minuti oltre 130 km/h ogni 100 km; motore acceso da fermo in % del viaggio; rilascio con iniezione tagliata in % del tempo in marcia) il viaggio si confronta con la **mediana degli ultimi 10 viaggi precedenti** (servono almeno 3, e il viaggio deve fare almeno 3 km). Peggio del solito di almeno il 25 % **e** oltre una soglia assoluta (per non gonfiare rumore: 1,5 manovre/100 km, 1 min/100 km, 2 %, 5 %) = da migliorare (al massimo 2, in ordine di scarto); meglio di altrettanto = punto di forza (al massimo 1). Le manovre contano tutte le gravità: il confronto è con la stessa guida, la miscela si annulla.
- **Obiettivo deterministico**: tornare al solito dell'abitudine più peggiorata («Frenate decise: restare sotto 5 ogni 100 km»). **Andamento**: con almeno 6 viaggi, ultimi 3 contro i 7 prima (±15 %): in miglioramento, stabile, in peggioramento. Senza stato né tabella nuova.
- **Gemini lo racconta nello stesso commento, senza richieste in più**: lo schema ha il nuovo campo `coaching` (`focus`, `steps` 1–2, `goal`), il prompt passa a versione 7 e riceve `coaching` nei dati (chiavi italiane, numeri arrotondati). I numeri citati sono controllati come gli altri (devono esistere nei dati); il consiglio finale (`tip`) resta sull'ambiente. I commenti già scritti, senza `coaching`, restano validi; si riscrivono con «Riscrivi».
- **Anche senza assistente** la scheda mostra i numeri: `GET /api/insights/devices/{device}/trips/{id}/coaching` (nessuna chiamata al modello) restituisce stato (`ok`, `few_trips`, `too_short`), `focus`, `strengths`, `goal`; la scheda «Commento dell'assistente» (dettaglio viaggio, Storico, Live home) ha sotto una sezione «Coaching» con una riga per abitudine (valore, tuo solito, scarto in %, andamento) e l'obiettivo.
- **Telegram**: se c'è l'obiettivo, il blocco dell'assistente aggiunge una riga `🎯` con l'obiettivo.
- **Fuori ambito**: punti precisi del percorso («qui hai frenato forte», richiederebbe le coordinate delle singole manovre), obiettivi salvati con verifica sul viaggio dopo, punteggio del coach.

## Conseguenze

- Costo invariato: una richiesta per viaggio come prima. Il prompt è più lungo (qualche decina di token in più).
- Con meno di 3 viaggi precedenti il coach lo dice e non inventa; un viaggio sotto i 3 km non viene giudicato.
- Le soglie (25 %, minimi assoluti, 10 viaggi) sono scelte prudenti **[D]**: vanno tarate sull'uso reale.

# ADR-0129 — Previsione di spesa e consumo del mese

Data: 2026-11-14. Stato: accettato (richiesta dell'utente). Usa i costi FIFO di [ADR-0113](0113-fuel-refuels-and-costs.md) e le domande di [ADR-0126](0126-ask-your-data.md).

## Contesto
L'utente vuole sapere quanto spenderà e consumerà nel mese in corso «in base ai viaggi abituali».

## Decisione
- **Abitudine = km medi per giorno della settimana** nelle ultime 8 settimane (ogni giorno contato 8 volte, anche quelli senza viaggi); se lo storico è più corto si parte dal primo viaggio. Servono almeno 14 giorni e 5 viaggi, altrimenti si mostra solo il «finora».
- **Resto del mese** = per oggi quanto di solito si fa ancora (km del giorno meno quelli già fatti), poi ogni giorno rimasto col suo giorno della settimana.
- **Litri** = km × consumo medio degli stessi viaggi (stima del modello carburante, almeno 20 km); **euro** = litri × prezzo dell'ultimo rifornimento con prezzo, altrimenti €/L pagato dai viaggi degli ultimi 60 giorni.
- **Fascia** = quartili 25 e 75 dei km delle settimane intere (≥ 3) rapportati alla media, applicati solo alla parte prevista.
- **Funzione pura** `backend/month_forecast.py`, servita da `GET /api/costs/forecast`; la stessa risposta alimenta la card di Costi e la domanda `previsione_mese`.

## Alternative scartate
- Media piatta km/giorno: sbaglia molto chi guida solo nei feriali o solo nel fine settimana.
- Regressione o modello stagionale: troppo pochi mesi di dati; il risultato non sarebbe spiegabile all'utente.
- Previsione dei rifornimenti (spesa alla pompa): dipende da quando si fa il pieno, non da quanto si guida; si mostra il costo del carburante bruciato.

## Conseguenze
- È una stima dichiarata come tale; eredita l'incertezza del consumo stimato (KNOWN_ISSUES F3).
- I viaggi ancora da elaborare (digest mancanti) non entrano finché non sono pronti (`digests_missing` nella risposta).

# ADR-0139 — Cambi di dato morbidi in Next

Data: 2026-11-25. Stato: accettato (richiesta dell'utente: «rendere in tutto il sito i cambi di dati più dolci, interpolando tra un dato e l'altro; i decimali solo per i dati che già li hanno»).

## Contesto
I dati arrivano circa una volta al secondo (Live) o a ogni aggiornamento: i numeri saltavano. La regola del progetto è «nessuna interpolazione silenziosa» sui **dati**; qui si tratta solo di come si **mostra** il passaggio fra due dati veri.

## Decisione
- **Un punto solo** (`next/soft.js`): un osservatore riconosce quando cambia il testo di un valore (tessere, coppie, cruscotto, elenchi, chip), anche quando la scheda viene rifatta (stesso posto = stessa etichetta), e fa scorrere il numero. Le schede non cambiano.
- **Il dato vero c'è subito**: il testo nel DOM è quello nuovo; il numero che scorre è disegnato sopra (`::after` con un attributo). Griglia, lettori di schermo e prove leggono il valore vero; niente si rimisura.
- **Decimali del dato**: un intero resta intero per tutto il passaggio; raggruppamento, unità e segno sono quelli del testo.
- **Solo fra due testi uguali tranne un numero.** Passano di colpo: «—» (assente ≠ zero), orari, date, marce, versioni, coordinate, testi con due numeri che cambiano o che cambiano unità.
- **Durata** = tempo fra due arrivi dello stesso valore (0,25–1,1 s, velocità costante); 0,65 s per i cambi rari. Con «riduci movimento» nessun passaggio.
- `W.soft.drive` fa lo stesso per arco della velocità, giri e posizione sulla mappa della Live (salto oltre 400 m).
- **Grafici della Live** («Ultimi 60 secondi», «Andamento»): scorrono di continuo, con la finestra che finisce un intervallo prima di adesso; ai bordi la linea si taglia fra due campioni veri, oltre 4 s senza dati si interrompe.
- **Replay**: già interpolato sul tempo del viaggio (`data-soft="off"`); ago, giri, pedale e punto delle forze ora seguono ogni fotogramma.

## Conseguenze
- In Live il numero letto è in ritardo fino a circa 1 s sul dato appena arrivato (è il tempo dello scorrimento); il testo per i lettori di schermo no.

## Aggiornamento 2026-12-03 (WI-178)
- Tetto alla durata: `drive(fn, {max})` e `data-soft-max="ms"` su una zona. Oltre il tetto il passaggio dura `max` e rallenta in arrivo (non più a velocità costante).
- Cockpit e quadro strumenti della Live usano 300 ms (`LIVE_GLIDE_MS` in `dash.js`): arrivano al dato nuovo in 0,3 s invece di restare ~1 s indietro. Mappa, scena e grafici della Live restano come sopra.
- Vale per l'interfaccia Next (sito e app); la UI classica resta com'è.

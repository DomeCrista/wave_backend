# ADR-0128 — Pagina Coaching con il coach, skeleton di caricamento e grafici animati

Data: 2026-11-13. Stato: accettato (richiesta dell'utente). Estende [ADR-0127](0127-trip-coaching.md) e [ADR-0126](0126-ask-your-data.md).

## Contesto

Il coaching viveva solo sotto il commento di un viaggio. L'utente lo vuole come sezione a parte, con KPI, card, grafici e un modo di fare domande (anche come «pet»). Nello stesso giro ha chiesto lo skeleton di caricamento su tutti i componenti che ne erano privi e l'animazione di tutti i grafici.

## Decisione

- **Pagina `/coaching`** (voce «Coaching» nel menu, ruolo icona `nav.coaching`, griglia personalizzabile come Assistente e Costi). `GET /api/insights/coaching?range=7d|30d|90d|all` (e la variante con `devices/{device}`) restituisce, senza chiamare il modello, `build_overview` (`backend/coaching.py`): per ogni viaggio del periodo (≥3 km) le sei abitudini di ADR-0127 contro il **solito del momento** (mediana dei 10 viaggi prima, anche fuori dal periodo), con stato `worse/better/ok`; per abitudine serie, viaggi da correggere/migliori, mediana e solito del periodo, andamento (prima metà contro seconda, ±15 %) e un consiglio fisso (`TIPS`); KPI (viaggi, % in linea, serie di viaggi senza correzioni, abitudini in miglioramento/peggioramento, abitudine su cui lavorare), obiettivo, «umore» del coach (`contento` ≥70 % in linea o 3 viaggi di fila, `preoccupato` con due o più abitudini da correggere e meno del 50 % in linea, altrimenti `neutro`), ultimi 40 viaggi e una linea del tempo compatta (fino a 500) per i grafici.
- **Contenuto**: coach con fumetto e obiettivo, filtro del periodo, 6 card KPI, 4 grafici (viaggi per abitudine in barre impilate, andamento di un'abitudine con il solito tratteggiato e i punti colorati per esito, settimane in linea/da correggere, ciambella degli esiti), elenchi «Su cosa lavorare» (con consiglio), «I tuoi punti di forza» e «Ultimi viaggi» con link al dettaglio.
- **Il coach (mascotte)**: un robot nel tondo con un'espressione (contento, tranquillo, preoccupato) che dondola; bottone fisso in basso a destra su tutta la pagina che apre un popup di chat (a tutta larghezza sul telefono). Usa `POST /api/insights/ask` (ADR-0126) con domande suggerite; il piano della domanda ha tre intenzioni nuove, **calcolate dagli stessi numeri della pagina e senza altre richieste al modello**: `coaching_lavorare`, `coaching_progressi`, `coaching_obiettivo`. Nessuna icona nuova: solo Font Awesome del template (`fa-robot`, `fa-face-*`, `fa-bullseye`).
- **Skeleton condiviso** (`gui/wave/src/loading.js`, caricato su ogni pagina): card KPI (due righe), grafici (blocco che luccica sopra il canvas fino ai primi dati o all'errore), elenchi e corpi di tabella dichiarati con `data-skeleton-rows="N"` (Assistente, Notifiche, Costi, Sistema, Manutenzione, Coaching; liberati comunque dopo 20 s se la richiesta non risponde). Le pagine che li avevano già (Storico, dettaglio viaggio, Live, Driving) restano come sono.
- **Grafici animati**: `Chart.defaults.animation` = 700 ms `easeOutQuart`, nessuna animazione con «riduci movimento» attivo; tolti gli `animation:false` dei grafici di Assistente, Costi, Sistema, Coaching, Driving, Manovre, Storico (ciambella degli eventi e linea) e Live home; gli aggiornamenti periodici delle pagine a cruscotto ora transitano invece di saltare. **Restano istantanei** i grafici in streaming della Live (`chart.js`, aggiornati più volte al secondo) e gli aggiornamenti per zoom/pan del grafico del viaggio.

## Conseguenze

- Nessuna tabella, nessuna richiesta a Gemini in più. La pagina legge i digest già in memoria: costo trascurabile anche con `all`.
- Le soglie del coaching restano **[D]**; la pagina le mostra per quello che sono (confronto con sé stessi, «servono almeno 4 viaggi»).
- Un grafico che riceve dati con intervalli molto brevi ora si anima a ogni aggiornamento (30–60 s nelle pagine a cruscotto): accettabile; se disturba si può limitare a `update('none')` per pagina.

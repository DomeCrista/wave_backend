# ADR-0137 — Griglia dinamica di Next: file piene o posizione libera

Data: 2026-11-24. Stato: accettato (modello approvato dall'utente su playground, con la richiesta di poter scegliere la posizione). Supera, per le pagine a schede di Next, la «griglia a quadrati» della consegna 8 di GUI-063 (altezze a celle, minimo = contenuto). Resta valido [ADR-0131](0131-next-ui-design-system.md).

## Contesto
Con celle quadrate, primo posto libero e altezze arrotondate, a 1440 px restavano dal 12 al 24 % di buchi tra le schede; i grafici scalavano con la scheda (testo da 3 a 19 px); un elenco lungo fissava l'altezza della scheda; una scheda non scendeva sotto il suo contenuto, quindi 1×1 riusciva solo alle tessere corte. Vincolo dell'utente: cambiare **solo la logica**, nessun CSS e nessun tema.

## Decisione
- **Larghezze a mezze celle** come prima (16/12/8 colonne). Due modi per pagina, scelti in «Personalizza»:
  - **Riempi** (predefinito): le schede, nell'ordine della pagina, formano file larghe quanto la pagina. Una fila è divisa in colonne, ogni colonna impila fino a 4 schede, tutte le colonne finiscono alla stessa altezza: niente buchi per costruzione. Altezza = contenuto. La divisione è quella di costo minimo (programmazione dinamica). La griglia può spostare una scheda di al massimo 3 posti, mai dopo che l'utente ha scelto l'ordine. Trascinare cambia l'ordine.
  - **Libera**: ogni scheda sta nella cella e con la misura scelte dall'utente, larghezza a mezze celle (da una cella), altezza a righe fisse di 24 px (da 84 px, vedi Aggiornamento); niente riempimento né allungamenti, i buchi restano; una scheda posata su un'altra la spinge in basso. Ridimensionare in Riempi passa a Libera partendo dalle posizioni viste. Cruscotto, 3D principale e moduli (`hero`, `full`): almeno mezza pagina e mai sotto il contenuto.
- **La scheda si adatta alla misura ricevuta** (`W.b.fitter`, uguale per ogni scheda fatta di blocchi): grafici ridisegnati a pixel veri (`svg.redraw`, testo sempre 10 px), elenchi con le righe che ci stanno e «Altri N», coppie ed elenchi su due colonne se larga, etichetta sopra il valore se stretta; sotto il contenuto resta l'essenziale, ogni pezzo intero o niente; i blocchi composti marcati `data-fit="scale"` (cruscotti) si rimpiccioliscono interi con `zoom` (fino a 0,35) e non spariscono mai (GUI-075). Solo stili in linea di disposizione, nessuna regola SCSS.
- **Schede ferme**: dati nuovi adattano il contenuto nella misura che c'è; cresce al massimo la fila. La pagina si ricompone solo se una scheda non entra più in larghezza (al massimo ogni 10 s dopo l'apertura).
- **Salvataggio** per dispositivo e numero di colonne, chiave `wave-next-grid6`: `{mode, user, ids, row, free}`. Le disposizioni personalizzate della griglia di prima (`grid5`) diventano posizioni libere; le altre tengono le schede presenti.

## Conseguenze
- Le funzioni di disposizione (`fill`, `toFree`, `resolve`, `slot`, `spread`) sono pure e provate in Node.
- Una pagina in Riempi può essere un po' più alta di prima (grafici mai sotto 96 px); in Libera la responsabilità dei buchi è dell'utente.
- Aggiungere una scheda non cambia: blocchi di `W.b`, `kind` solo dove non c'è larghezza naturale. Un blocco nuovo che può accorciarsi va aggiunto all'ordine di `fitter`.

## Aggiornamento 2026-11-24 (1.27.1): altezza in righe fisse
In Libera anche l'altezza era a mezze celle, e la cella cresce con la finestra mentre il testo no: la stessa tessera scendeva a 84 px sul telefono e si fermava a 129, 151 o 177 px sul sito (1440, 1100, 1900 px). Ora `y` e `h` sono in righe fisse di 24 px (`ROW`), minimo 4 righe = 84 px (`MIN_H`) su ogni schermo; `x` e `w` restano in mezze celle. Le disposizioni senza `row` si convertono una volta alla prima apertura (`toRows`): bordi allineati e schede a contatto restano tali; sotto 48 px di passo (telefono) mezza cella = 2 righe esatte. In Libera l'altezza di una scheda non cambia più con la larghezza della finestra.

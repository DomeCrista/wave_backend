# ADR-0102 — Modello 3D: mondo fermo costruito dalla mappa, l'auto si muove

Data: 2026-11-07. Stato: accettato. Richiesta esplicita dell'utente (GUI-054). Aggiorna ADR-0100 e ADR-0101: la scena in coordinate della
strada resta solo come ripiego.

## Contesto

Con ADR-0100/0101 la scena era disegnata nel riferimento dell'auto: la strada si piegava con sterzo e linee della telecamera e tutto il
paesaggio la seguiva. L'utente vuole il contrario: un ambiente fermo, generato dalla mappa (rotatorie, incroci), in cui si vede l'auto
svoltare. Il primo tentativo georeferenziato (GUI-049) falliva perché solo gli edifici venivano dalla mappa e la strada no.

## Decisione

- **Tutto dalla mappa, in metri reali**: strade (larghezza per classe), segnaletica, marciapiedi, rotatorie, verde ed edifici sono
  costruiti dai tile già caricati, nello stesso riferimento. Strade ed edifici sono coerenti fra loro; edifici della mappa che toccano una
  carreggiata e modelli del kit su celle di strada o marciapiede sono esclusi per costruzione.
- **L'auto è agganciata alla strada** che percorre (map matching per posizione e direzione), nella corsia indicata dalle linee della
  telecamera, e portata avanti lungo la strada con la velocità delle ruote fra un fix e l'altro: l'errore GPS non la porta fuori strada.
- **La telecamera è una scelta dell'utente** (segui con ritardo, rigida, nord in alto, dinamica); l'auto ruota rispetto al mondo, il
  mondo non si piega.
- **Edifici configurabili**: misti (mappa + kit dove la mappa è vuota), solo mappa, solo kit. Asset del kit come in ADR-0100.
- Senza strade nei tile vicini resta la scena generata (ADR-0100/0101).

## Conseguenze

- La resa dipende dai dati OSM: corsie stimate, ponti e rampe piatti, gallerie assenti.
- Una ricostruzione del mondo ogni 150 m (frazioni di secondo sul thread principale).
- Le linee della telecamera restano disegnate attorno all'auto: dove la stima delle corsie della mappa è sbagliata non coincidono con la
  segnaletica disegnata.

# ADR-0140 — Link condivisi: un viaggio o la Live in corso, e nient'altro

Data: 2026-11-25. Stato: accettato (richiesta dell'utente: «tasto condividi per la sessione live e per i viaggi passati», «solo link però deve dare accesso solo a quella risorsa e non deve navigare il sito», «non appena il viaggio finisce e viene definito chiuso, quel link non sarà più valido»). Lavoro: WI-149.

## Contesto
Tutto il sito chiede la sessione (ADR-0132). Serve far vedere una sola risorsa a chi non ha un account, senza aprire rotte esistenti a chi non è collegato.

## Decisione
- **Token** casuale da 256 bit; il database conosce solo lo SHA-256 (tabella `share_links`, creata se manca, `user_version` invariato). Il link si vede una volta sola, alla creazione.
- **Spazio separato** `/s/<token>` (pagina) e `/s/<token>/{data,live,track,tiles/…}` (dati): nessun'altra rotta accetta il token. Dispositivo e viaggio vengono dalla riga del link, mai dalla richiesta; parametri aggiunti all'indirizzo non hanno effetto.
- **Risposte a elenco esplicito di campi**: viaggio = titolo, data, distanza, durata, velocità, consumo, percorso con velocità; Live = posizione, velocità, giri, marcia, distanza, durata. Mai id del dispositivo, costi, commenti, rete, altri segnali. Aggiornamento 2026-12-02: i link di viaggio espongono anche le serie della scheda Grafici (`/s/{token}/charts`, senza posizioni), vedi [ADR-0162](0162-trip-charts.md).
- **Live legata al viaggio fisico aperto** (quello dell'ultimo tratto dell'avvio in corso dell'ESP, non `COMPLETED`; non l'id più alto, perché modificare un vecchio viaggio crea righe nuove). Finisce quando il viaggio è `COMPLETED`, unito o rimosso, quando ne comincia un altro, dopo 15 minuti di silenzio (un ESP senza corrente non arriva mai a `COMPLETED`) e comunque dopo 24 ore. La chiusura si **scrive**: unioni e modifiche successive, che riportano lo stato a `PARTIAL`, non riaprono il link. La fa ogni richiesta e, se nessuno apre il link, il ciclo `system-events` (5 s).
- **Un dato mostrato in diretta deve appartenere a quel viaggio**: stesso boot e dopo l'inizio del suo tratto; altrimenti la pagina resta in attesa.
- **Letture periodiche (2 s), non SSE**: gli stream sono 8 in tutto (`live_stream.py`) e restano a chi è collegato; una cache di 1 s rende indifferente il numero di spettatori. Viaggio: un calcolo alla volta, in cache finché il viaggio non cambia.
- **Pagina propria** (`next-share.html`, un solo script): nessun collegamento al sito, CSP `default-src 'none'`, `no-referrer`, `noindex`, `no-store`, non incorporabile. Pubblici in più solo codice e stile (`next-share.*`, Leaflet). Le tile passano dal link (`/s/<token>/tiles`), quindi `/map/tiles` resta chiuso; per un viaggio solo entro 8 riquadri dal percorso (ovunque fino allo zoom 8) e al massimo 400 tile da scaricare per link, che si ricaricano a una al secondo.
- **Il token non finisce altrove**: tolto dai log «slow GET», etichetta Prometheus `/s/{token}`.
- Creazione, elenco e disattivazione: `/api/shares`, con sessione e stessa origine. Scadenze di un viaggio: 1, 7 (predefinita), 30 giorni o nessuna. Massimo 50 link attivi.

## Conseguenze
- La sessionizzazione gira ogni 30 s circa: il link della Live si può creare da mezzo minuto dopo la partenza e si chiude entro circa mezzo minuto dal quadro spento. Fino ad allora il viaggio non è «chiuso».
- Dopo un riavvio dell'ESP la pagina resta in attesa finché l'analisi dice di quale viaggio è: se lo continua il link va avanti, se ne apre uno nuovo si chiude.
- Chi ha il link di un viaggio vede partenza e arrivo reali: il taglio delle estremità è una possibile aggiunta.
- Il link porta l'indirizzo pubblico (`WAVECAR_PUBLIC_URL`) se configurato, altrimenti quello da cui si sta usando il sito.
- Se nel Caddyfile si accendono i log di accesso, gli indirizzi `/s/…` conterrebbero i token: escluderli **[V]**.

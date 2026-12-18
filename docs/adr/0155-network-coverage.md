# ADR-0155 — Copertura della rete mobile: punti per viaggio e celle aggregate dai riassunti

Data: 2026-12-01. Stato: accettato (richiesta dell'utente). Lavoro: WI-169, GUI-093. Base: [ADR-0149](0149-trip-signal-accumulators.md).

## Decisione
- Accumulatore `coverage` (`coverage-1.0.0`): una misura vale solo quando cambia `power.observation.observed_uptime_ms` (la stessa potenza è ripetuta in ogni busta); si abbina alla posizione del campione (età mediana della misura nuova 0,45 s, 90° percentile 0,8 s [C], quindi nessuna interpolazione). Un punto ogni ≥ 150 m (`points`, max 400: oltre si dirada raddoppiando la distanza), con `dbm` e tecnologia.
- Buco di ricezione = (a) intervallo > 5 s fra acquisizioni consecutive con l'auto a ≥ 5 km/h da almeno un lato, (b) potenza invalidata dal modem (`NO_SERVICE`) con durata dalla prima all'ultima busta invalidata. Inizio e fine sono `points` di tipo `gap`.
- Fra i viaggi: `GET /api/insights[/devices/{d}]/coverage?range=` aggrega i `signal_points['coverage']` dei riassunti in celle di ~250 m (mediana dBm, misure, viaggi, tecnologia, buchi). Nessuna lettura delle acquisizioni; le coordinate restano nella parte privata dei riassunti (mai a Gemini).

## Limiti dichiarati
- Il firmware accoda i messaggi quando manca la rete e li invia dopo: le acquisizioni restano regolari e il buco si vede solo come ritardo di consegna. Dal `coverage-1.1.0` si usa `Sample.received_ms` (messaggio più tardivo dell'acquisizione) meno l'UTC della busta: sopra `DELAY_EXCESS_S` = 10 s oltre il **minimo del segmento**, con l'auto a ≥ 5 km/h, il tratto dal primo all'ultimo campione in ritardo è un buco `delivery_delay` (≥ 3 s). Motivo dei numeri sulla copia di produzione 2026-12-01 (117 798 messaggi): ritardo mediano 1 s, 90° percentile 1,5 s; tre boot hanno un offset fisso di ~25 s (orologio del dispositivo, non rete: 7480 messaggi fra 15 e 30 s) e per questo la soglia è relativa al minimo del segmento; il resto della coda (> 10 s) sono le consegne dopo una pausa. Durata = minimo (gli ultimi secondi prima della riconnessione arrivano in orario). Sui viaggi 1–92 della copia: 17 buchi in 10 viaggi su 79, da 5 s a 241 s [C]; nessuna verità a terra [V].
- Potenza ogni ~10 s (KNOWN_ISSUES F18): a 100 km/h ~ una misura ogni 170 m.

# ADR-0159 — Velocità rispetto al limite letto dalla telecamera (misura sì, score non ancora)

Data: 2026-12-02. Stato: accettato (decisione dell'integratore). Lavoro: WI-173, GUI-097. Base: [ADR-0149](0149-trip-signal-accumulators.md). Analisi: speed-limit-camera-re.

## Contesto
Lo score v3 misura la velocità con soglie assolute (oltre 110/130/150 km/h, KNOWN_ISSUES F1). La telecamera frontale scrive sul bus il limite che legge dai cartelli: byte 3 di 0x5F2, confidenza alta sul campo, media sull'uso (il limite resta «agganciato» fino al cartello successivo; 80 % d'accordo con OSM sulla copia di produzione; coincidenza con il quadro strumenti non verificata).

## Decisione
- Accumulatore `speed_limit` (`speed_limit-1.0.0`, `backend/trips/signals/speed_limit.py`) sull'ultimo 0x5F2 del segmento (in modalità PARTIAL il frame arriva solo quando cambia): secondi e km con limite noto e ignoto, secondi e km oltre il limite per fasce (fino a +10, +10–40, oltre +40 km/h, come il Codice della Strada), eccesso massimo, tempo per limite, «limite dubbio», ≤ 40 punti dei tratti oltre (i più gravi) in `points` (privati).
- Tolleranza max(5 km/h, 5 %). Regole anti-aggancio: i primi 150 m dopo un calo non contano; dopo un calo l'eccesso resta in sospeso finché la velocità non scende entro +10 km/h dal limite, altrimenti dopo 400 m il tratto diventa «limite dubbio» (non eccesso) fino al cambio successivo. I limiti sotto 30 km/h (10 e 20, [V] nell'analisi: letti in poche zone e poi tenuti anche a 60 km/h) contano come tempo noto ma il loro eccesso è sempre «dubbio». Taratura sulla copia di produzione al 2026-12-01: l'eccesso nei tratti dove OSM ha un limite più alto di quello della telecamera scende da 1971 a 646 s; quello dove OSM coincide da 6577 a 5632 s; i 591 s di eccesso e i 63 punti a 10/20 km/h diventano dubbi. Stessi numeri tenendo solo i frame con età ≤ 2 s, come la panoramica.
- Il limite si mostra: scheda «Limiti di velocità» del viaggio, cartello nei cockpit di Replay e Live, livello «Oltre il limite» nei punti critici. Sempre con la dicitura «letto dalla telecamera».
- **Lo score non cambia.** Proposta per quando la coincidenza con il quadro sarà verificata su strada: nuova versione dei parametri v3 in cui la categoria velocità usa i secondi oltre il limite per fascia (pesi 1/3/7 come le severità) quando il limite è noto per almeno il 60 % del tempo in marcia; altrimenti resta il modello a soglie assolute come ripiego. Va attivata con un ADR che aggiorna questo.

## Conseguenze
- Costo nella panoramica: ~1,5 µs per campione (decodifica solo al cambio di payload).
- Un guidatore che ignora davvero un cartello più basso senza mai rallentare finisce in «limite dubbio»: preferiamo non accusare a torto (confidenza media). La quota dubbia è mostrata.
- Il Replay legge l'ultimo 0x5F2 del boot fino a ogni pagina (una scansione dei frame 0x5F2 del boot, ~40 ms su un boot lungo).

# ADR-0152 — Pressione gomme indiretta dagli impulsi delle ruote (sperimentale)

Data: 2026-12-01. Stato: accettato, **sperimentale** (da validare sull'auto). Lavoro: WI-166, GUI-090. Contesto tecnico: ADR-0149 (accumulatori dei segnali).

## Contesto
Come i TPMS indiretti: una gomma sgonfia ha un raggio di rotolamento minore e, a parità di strada, gira più veloce delle altre. Il bus è passivo e arriva un'acquisizione al secondo: servono contatori cumulativi, non velocità istantanee.

## Decisione
- **Fonte**: `0x40D` WHEEL_SPEED_RAW_2 (fuori DBC, PSA-RE `HS.IS/40D.yml`): 4 contatori a 14 bit, ~48 impulsi/giro (~25 impulsi/m), giro ogni ~650 m; bit di guasto per ruota. Layout verificato sui byte reali [C]. `0x2ED` (11 bit, 96 impulsi/giro, giro ogni ~40 m) è ambiguo a 1 Hz sopra ~140 km/h e non si usa; `0x30D`/`0x44D` sono velocità istantanee.
- **Tratti puliti** (entrambi gli estremi dell'intervallo): 30–150 km/h, volante `0x305` |≤ 3°|, accelerazione `0x38D` |≤ 0,6 m/s²|, pressione freno `0x3CD` ≤ 2 bar, nessun bit di guasto, 0,2–2 s fra due `0x40D` (oltre è un buco, ADR-0142), nessuna ruota a più del 3 % dalle altre. Km puliti = ∫ velocità.
- **Per viaggio** (`signals.tyres`, `tyres-1.0.0`): impulsi sommati per ruota e rapporti in ‰: sinistra/destra per asse, diagonale (FL+RR)/(FR+RL), anteriore/posteriore; incertezza stimata `max(0,2; 0,9/√km)`.
- **Taratura**: «Ho controllato le gomme» salva una riga in `tyre_calibrations` (data, odometro se c'è); la base sono gli impulsi **sommati** (media pesata sui km) dei viaggi successivi con ≥ 5 km puliti fino a ≥ 50 km.
- **Deviazione per ruota** = variazione del rapporto sinistra/destra del suo asse rispetto alla base (FL +, FR −, RL +, RR −): positiva = gira più veloce. Il rapporto anteriore/posteriore **non** entra: dipende dalla velocità (trazione anteriore, correlazione 0,57 con la velocità media, ~0,04 ‰ per km/h).
- **Stato «da verificare»**: la stessa ruota ≥ 1,5 ‰ **e** diagonale spostata ≥ 0,5 ‰ nel verso atteso, in 3 viaggi consecutivi con ≥ 5 km puliti. Mai da un viaggio solo. Notifica `tyres_check` **spenta di default**.

## Perché queste soglie (misure sulla copia di produzione al 2026-12-01)
56 viaggi, 33 con rapporti, 24 con ≥ 5 km puliti (361 km). Fino al 2026-11-26 (16 viaggi): dispersione fra viaggi sinistra/destra anteriore 0,26 ‰, posteriore 0,38 ‰, diagonale 0,13 ‰; anteriore/posteriore 0,76 ‰ (per questo solo informativo). Soglie 1,5 ‰ e 0,5 ‰ ≈ 4–5 volte la dispersione: con 3 viaggi di fila un falso allarme è improbabile. Variare i filtri (2°/0,4 m/s² ↔ 5°/1 m/s²) cambia la dispersione di pochi centesimi di ‰.
Dal 2026-11-27 la ruota anteriore destra gira ~1,9 ‰ più veloce (2 viaggi), poi ~1,1–1,3 ‰ stabile: un cambio vero (pressione?) visto dal metodo, sotto la soglia di 3 viaggi. Da chiedere all'utente [V].

## Limiti
Quattro gomme sgonfie insieme, o le due di un asse in egual misura, non si vedono. Una gomma sgonfia dello 0,5 % di raggio dà ~5 ‰; la relazione pressione → ‰ per la 208 non è misurata [V]. Campioni a 1 Hz: tratti puliti brevi sottostimati. Cambio o rotazione delle gomme ⇒ nuova taratura.

## Alternative scartate
- Deviazione «ruota contro media delle altre tre»: mescola il rapporto anteriore/posteriore, che varia con la velocità.
- Base automatica senza taratura: non distingue la normalità da una gomma già sgonfia.
- Avvisi da un singolo viaggio: il rumore di viaggi brevi supera 0,4 ‰.

## Aggiornamento 2026-12-02 (1.47.1)
Verità a terra dell'utente: spia pressione dell'auto il 27/11/2026, gonfiaggio il 28/11 verso mezzogiorno. I viaggi 73 e 74 (27/11, 39 km puliti) danno anteriore destra +2,1 ‰ con diagonale −1,05 ‰, e il rapporto sinistra/destra anteriore rientra dal viaggio 79 (28/11). Con la sola regola dei 3 viaggi l'avviso non sarebbe scattato. Scorciatoia: ultimi 2 viaggi che segnalano la stessa ruota con scarto insieme ≥ 2,0 ‰ (`STRONG_PPT`), oppure ≥ 1,5 ‰ con almeno 30 km puliti (`FAST_KM`); un viaggio solo non basta mai. Rigiocata sui 33 viaggi reali: scatta al viaggio 74 (anteriore destra, 2 viaggi) e a gomma gonfiata torna «ok». Dopo un gonfiaggio la taratura va rifatta.

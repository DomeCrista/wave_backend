# ADR-0150 — Clima acceso dalla sonda dell'evaporatore; nessun costo attribuito al clima finché il modello non vede il compressore

Data: 2026-12-01. Stato: accettato. Lavoro: WI-164, GUI-088. Quadro: [ADR-0149](0149-trip-signal-accumulators.md) (accumulatori dei segnali).

## Contesto
Si vuole sapere per quanti minuti l'aria condizionata è accesa in un viaggio e quanto carburante costa. Sul bus passivo non c'è un bit «compressore acceso»; il DBC ha solo `P211_AirC_pClnt` (0x348, scala dubbia: fattore 1 contro 11 di PSA-RE) e nessun segnale della 0x3CE.

## Evidenze (copia di analisi e snapshot di produzione 2026-12-01, 7,6–17,8 °C esterni)
- `0x3CE` (PSA-RE `HS.HS1/3CE`): aria a monte dell'evaporatore = temperatura esterna (0x5B2), sonda dell'evaporatore **bimodale**: 1–7 °C (obiettivo del sistema 3 °C, costante) contro 12–23 °C, con poche misure intermedie [C].
- Nei tratti con la sonda fredda la sonda e la pressione (`0x348`, `raw×11+110` kPa) fanno un dente di sega regolare di circa 14 s: la sonda sale da 3,3 a 6,6 °C, poi la pressione salta di 60–100 kPa e la sonda scende in 4–5 s (compressore che si innesta); correlazione sonda/pressione +0,55 su 674 finestre [C]. Quota di discesa ≈ 30–40 % [D].
- Nei viaggi con sonda fredda la pressione media è più bassa che nei tratti con il ventilatore ma senza regime AC (nella grande maggioranza dei viaggi con entrambi) [C]; il **livello assoluto** della pressione non separa acceso/spento (dipende dalla temperatura del vano motore).
- Soglia scelta: sonda ≤ 8 °C e ≥ 2 °C sotto l'aria a monte (copre il ciclo fino a 7,3 °C; ritardo di decine di secondi allo spegnimento). Confidenza: media-alta nel range 8–18 °C [D]; estate e inverno da verificare [V].

## Negativi (non riprovare)
- `0x348` richiesta di riduzione potenza compressore (byte 4 bit 7-5): 0 anche a clima spento e motore acceso (461 campioni), 6 quando il motore è spento: non indica il compressore.
- `0x3F2 AC_BLOWER_SPEED` e `0x3CE` portata: replicano il ventilatore, acceso quasi sempre (anche senza raffreddare, riscaldamento): «ventilazione», non clima.
- `0x58E` (temperature d'aria soffiata) e `0x5AE` (sonda evaporatore, diagnosi compressore): sempre 0, non popolati. Nessuna temperatura abitacolo sul bus. `0x56E`, `0x412`, `0x4CE`, `0x1E8`: sempre 0 nei campi di interesse.

## Decisione
- «Clima acceso» = regime di raffreddamento dalla sonda (sopra). Il ventilatore è mostrato a parte. Il compressore a scatti (`duty_percent`) è la quota di sonda in discesa [D].
- **Nessun costo in litri attribuito al clima**: prova interna al viaggio (`idle_cycle`): da fermo, a motore caldo e in regime AC, i l/h del modello con compressore innestato (sonda in calo) o staccato differiscono di 0,02 L/h (639 s contro 2533 s su 92 viaggi di produzione; 0,004 sulla copia): il modello `user_puretech_warm_v1` non vede il carico del compressore. I confronti con/senza clima in marcia sono dominati da altre differenze (viaggi più corti, a freddo) e danno segni opposti. Si espongono i litri **durante** il clima (stima) e, se un domani la prova mostra ≥ 0,1 L/h, una stima del solo caso «da fermo» (`climate_stats.build`, `cost.status = estimated`).
- Per il confronto fra viaggi, ogni riassunto porta secondi/litri/km per regime di marcia e stato (a motore caldo ≥ 300 s); aggregazione per fasce di 4 °C in `GET /api/costs/climate`.
- Privacy: nessuna posizione; la serie per i grafici sta solo nella panoramica (ADR-0149).

## Conseguenze
Versione accumulatore `climate-1.0.0`: i riassunti si ricostruiscono al primo accesso (nessun cambio di schema). Costo per campione ≈ 2,4 µs (tuple, nessun dict). Per avere un costo vero servono un modello di consumo calibrato sul carico del compressore o dati d'estate.

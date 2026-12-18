# ADR-0156 — Profilo altimetrico dalla quota GPS filtrata (non dal barometro)

Data: 2026-12-01. Stato: accettato (richiesta dell'utente). Lavoro: WI-170, GUI-094. Base: [ADR-0149](0149-trip-signal-accumulators.md).

## Decisione
- Accumulatore `elevation` (`elevation-1.0.0`) sulla quota `gps.altitude_m` (0,1 m, un fix al secondo). Si usano solo fix validi 3D con `vdop ≤ 5` e `pdop ≤ 6` (DOP a 0 = campo assente: scartato).
- Filtro: mediana mobile di 5 campioni; dislivello con isteresi di 3 m (il rumore intorno a una quota non si somma).
- Pendenza sull'ultima finestra di 150 m di strada (velocità integrata, niente integrazione sopra 2 s di buco): > 2,5 % salita, < −2,5 % discesa, altrimenti piano. Per classe: km, secondi, litri della stima `fuel_l_h` e L/100 km (solo da 0,3 km).
- `series.profile`: ≤ 300 punti `[km, quota]` (solo nella panoramica, fuori dal riassunto).

## Barometro scartato
`0x588 P338_EnvP_p` ha 5 bit con passo 15 hPa (DBC `(15,685)`): circa 130 m per gradino, inutilizzabile per un dislivello da decine di metri [C].

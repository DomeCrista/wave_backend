# ADR-0093 — Percentuale carburante misurata (0x54E)

Data: 2026-11-06. Stato: accettata su richiesta utente. Sostituisce la parte "percentuale derivata" di ADR-0087.

**Contesto.** La Live calcolava la % come litri ÷ 44 L dal galleggiante 0x612 (passo 0,5 L), che non coincide con la % mostrata dall'auto. Il firmware invia già tutti i frame CAN; nel DB (boot 5947697942259516551, uptime 16846 ms) 0x54E ha il settimo byte `0x28` = 40 %.

**Decisione.** 0x54E `FILTERED_FUEL_LEVEL` (PSA-RE AEE2010.full HS1/IS, byte 7, start DBC 55, 0–100 %, 0xFF non valido) è aggiunto come estensione in `vehicle_signal_extensions.py` (il DBC non si modifica). `LiveModel.fuelLevel` usa questa % se valida; altrimenti ripiega su litri ÷ capacità. I litri restano da 0x612.

**Conseguenze.** I campioni già salvati non hanno il segnale decodificato; vale dai nuovi. Nota: in AEE2010.ev non esiste alcun frame carburante.

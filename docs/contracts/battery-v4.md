# Batteria 18650 della scheda — estensione V4

Data: 2026-10-06. Richiesta utente e revisione **V2** confermata.

Nota operativa 2026-10-10: acquisizione batteria temporaneamente commentata
nel firmware su richiesta utente (WI-093, timeout I2C persistente).
Il producer omette la sezione battery; contratto e supporto ricevitore
restano validi per ripristino e dati storici.
Decisione: [ADR-0063](../adr/0063-board-battery-v4.md).

`TelemetryEnvelopeV4.battery`, tag **19**, opzionale. Versione envelope **4**;
tag18 resta riservato. V3 e vecchi golden V4 senza batteria restano validi.
Binding Python/nanopb rigenerati dai generatori esistenti.

Fonte: [Waveshare BAT](https://docs.waveshare.com/ESP32-S3-SIM7670G-4G/Arduino),
[schema V2](https://files.waveshare.com/wiki/ESP32-S3-A-SIM7670X-4G-HAT/ESP32-S3-A-SIM7670X-4G-V2.pdf),
[MAX17048 Rev7](https://www.analog.com/media/en/technical-documentation/data-sheets/max17048-max17049.pdf).
I2C address0x36, SDA15/SCL16; V1 usa3/2 e non è il target di questa build.

| Campo | Fonte e significato |
|---|---|
| voltage_v | VCELL0x02 unsigned16 ×78,125µV |
| state_of_charge_pct | SOC0x04 unsigned16 /256, limitato a100; originale conservato |
| rate_pct_per_hour | CRATE0x16 signed16 ×0,208%/h; approssimazione della variazione SOC |
| vcell_raw, soc_raw, crate_raw | Registri originali, formula validata nel backend |
| status_raw, config_raw | STATUS0x1A e CONFIG0x0C; allarmi memorizzati, nessuna cancellazione |
| version_raw, mode_raw | VERSION0x08 (`0x001_`) e MODE0x06 (ibernazione) |
| has_observation, observed_uptime_ms | Ultima lettura completa valida, uptime uint64 |
| has_attempt, attempt_uptime_ms, read_status | Ultimo tentativo: NEVER/OK/I2C_ERROR/INVALID |

I tre campi fisici sono optional: zero SOC e zero CRATE sono valori reali.
Nessuna osservazione implica assenza di valori/registri; i tempi devono
precedere il publish e osservazione≤tentativo. Successo richiede tempi uguali.
Errori conservano atomicamente l'ultimo snapshot completo e la sua età.
API con tempi/età batteria in stringhe decimali lossless, TTL15000ms;
fresh richiede lettura OK ed età<15000ms. Live avanza età col clock monotono;
storico resta al tempo del publish. Errore/stale/offline non affermano carica.
La freschezza riguarda la lettura dei registri: il gauge aggiorna VCELL
ogni250ms in attività e45s in ibernazione; SOC/rate sono stime del sensore.

Poll5s, primo tentativo dopo1s, I2C100kHz, timeout10ms per trasferimento;
sette letture (selezione registro + ricezione, al massimo14 trasferimenti,
budget conservativo140ms), nessun retry nel singolo poll. Proprietario task rete,
nessun mutex CAN durante I2C, nessuna UART/AT aggiuntiva, heap dinamico assente
nel core. Solo selezione registro/lettura: niente reset, quick-start, sleep,
scrittura config o controllo del caricatore. Snapshot e cache sono statici.
Bound generato envelope1112B (2224HEX) entro3800HEX.

La API espone `battery` in Live e dettaglio publish/replay dal raw già
archiviato; nessuna migrazione DB. `trend` charging/discharging/steady è
**stimato dal segno CRATE**, mai stato fisico del caricatore. Stato a zero
non significa carica completa. `charger_connected`, `external_power_present`,
`current_ma`, `temperature_c` sono null e `power_source` unknown. Il MAX17048
non misura corrente/temperatura; i segnali del caricatore nello schema sono
indicatori hardware e non ingressi ESP disponibili. Non è possibile provare
quale sorgente alimenta la scheda con questi soli dati.

Allarme SOC basso: STATUS.HD bit12; allarme attivo: CONFIG.ALRT bit5;
ibernazione MODE.HibStat bit12. I registri degli allarmi restano latched,
quindi la GUI esplicita che possono riferirsi a eventi precedenti.

Aggiornare **prima backend**, poi firmware: il vecchio ricevitore rifiuta
tag sconosciuti anche con versione4. Frontend tollera publish senza sezione.
Nessun backfill o modifica dei dati storici. Quattro widget CoolAdmin con
icone esistenti provvisorie, tre mini-grafici e scelta nel grafico principale;
config label additiva, preferenze locali migrate una sola volta alla versione2.

Validazione fisica da eseguire con scheda/batteria reali: boot, letture seriali,
USB collegato/scollegato, trend dopo assestamento, errori sensore e confronto
con tensione misurata. Non sono stati eseguiti upload/restart/deploy.

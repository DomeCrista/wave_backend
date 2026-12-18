# ADR-0037 - Diagnostica RF separata e correlazione delle loss

Data: 2026-10-04  
Stato: superseded per la nuova funzionalita da ADR-0039; riferimento storico v1  
Work item: WI-061

La v1 resta implementata come base legacy, ma non soddisfa la richiesta
completa confermata dall'utente. Nuova decisione:
[ADR-0039](0039-mobile-network-visible-end-to-end.md), WI-065..069.

## Decisione

Usare AT+CSQ per RSSI/BER. Nessuna conversione CPSI attiva nella prima
implementazione: richiede transcript della revisione SIM7670G e verifica
unita. RSSI non viene presentato come RSRP, SINR o potenza trasmessa.


Unico owner UART, polling nominale5s, TTL15s, budget query200ms solo con
canale idle/sincronizzato e almeno250ms residui dopo snapshot e GNSS dovuto.
Il timeout breve e intenzionale: il manuale ammette5s, quindi sostenibilita
da verificare fisicamente. Errore: backoff30s, nessun recupero dei poll saltati.
Nessun nuovo comando RF durante recovery o registrazione; in offline si
mantiene solo l'ultima osservazione e un riepilogo dell'ultima loss in RAM.

Invio diagnostica max1/5s dopo snapshot riuscito, condividendo il budget extra
con le query GNSS. GNSS ha priorita; diagnostica dovuta usa quella
occasione. Un solo extra MQTT per intervallo snapshot, stessi timeout/fence;
extra lento>250ms sospende tutti gli extra10s. Una query RF non ammette un
publish extra nello stesso intervallo, per non sommare costi senza budget.

Conservare raw, osservazione uptime e limiti RSSI0/31;99 e assente. Segnale
vecchio, errore query e osservazione precedente a loss sono distinguibili.
Riepilogo di una sola loss con contatore cumulativo saturo e ultima misura:
nessun backlog, replay offline o garanzia di consegna. Boot ID invariato nelle
reconnessioni. Cause osservate MQTT/PDP/registrazione/modem separate da cause
fisiche non determinate. Il segnale basso non attribuisce causalita automatica.

Contratto normativo: [radio-diagnostics-v1](../contracts/radio-diagnostics-v1.md).

## Conseguenze e verifica

Implementazioni distinte: WI-062 backend, WI-063 firmware, WI-064 dashboard.
Cap binario512B/HEX1024 e RAM firmware extra4096B da dimostrare con generatori
e build. Vecchi trip senza diagnostica restano interrogabili e mostrano assenza.
Non sono stati eseguiti query modem, migrazione DB o test fisici in WI-061.
Gate WI-048/049 restano aperti; CPSI rinviato senza bloccare il percorso CSQ.

Fonte: [manuale SIM767XX V1.01](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf),
sezioni3.2.2/4.2.6; scheduler/fencing ADR-0022/0023/0033 e identita ADR-0029.

## Riscontro implementazione WI-062/063

Schema SQLite4, terzo topic radio e API dedicata implementati. `latest` radio
riguarda l'intero trip, indipendentemente dai filtri della pagina; snapshot e
snapshot mantiene il proprio contratto. Counter loss saturo conserva
l'ultimo riepilogo, evitando una stessa identita con contenuti diversi.
Firmware: cache e staging statici, un solo proprietario UART, budget extra
con cooldown10s dopo operazione lenta. La registrazione
copia l'uptime solo alla nuova osservazione AT, evitando falsa freschezza dopo
rollover millis(). CPSI, recovery MQTT e storico offline restano fuori scope.
Bound C310B e conservativo Python339B entro512B; collaudo fisico WI-048/049
aperto, producer default OFF. Misure e verifiche in toolchain/radio-budget.

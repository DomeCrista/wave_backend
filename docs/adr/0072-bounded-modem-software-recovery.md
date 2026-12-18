# ADR-0072 - Recupero modem con limite di mancato progresso

Stato: accepted. Data: 2026-10-11. WI-112.
Richiesta utente: fix stop telemetria con scheda ancora funzionante.
Estende ADR-0022 per escalation software; pin/hardware invariati.

## Decisione

Watchdog operativo indipendente dall'heartbeat: richiede reset software
modem dopo120s di canale non sincronizzato oppure300s senza publish
confermato. Tempi di policy locali, non massimi del produttore. Controllo
prima del backoff FSM; richieste successive distanziate60s. Publish riuscito
rinnova scadenza. CAN e task ESP restano attivi; nessun reset ESP.
RDY confermato rinnova la finestra di avvio300s e l'orologio pending,
per consentire anche riconnessioni lente dopo un reset. Il solo OK di
CRESET non concede questa finestra.

Prima di CRESET si consuma RX e si richiedono500ms senza ricezioni.
Risultato terminale gia ricevuto conclude recovery normale. Se upload a
lunghezza fissa ha byte ancora da inviare, completare esattamente i byte
immutabili annunciati una sola volta (anche dopo prompt perso), senza PUB.
Scrittura parziale impedisce CRESET finche input incompleto. CRLF termina
eventuale testo in command mode, poi AT+CRESET. Completamento senza prompt
e strategia di escalation basata sul framing, non garanzia collaudata.

Dopo richiesta OK/ERROR/risultati precedenti non sbloccano il canale.
Solo RDY osservato rimuove fencing e segnala nuovo boot modem. FSM torna
a inizializzazione, GNSS, registrazione, PDP, CA/TLS e MQTT. Boot ID ESP
e sequenza consumata conservati. Budget query e recovery normale invariati.
Log bounded comando/attesa/esito, nessun payload o segreto.

## Fonti e limiti

[SIMCom V1.01](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf):
3.2.4 CRESET (reset software, OK, massimo5s), 16.2.10/11 topic/payload
con lunghezza annunciata, prompt e OK. RDY gia confine boot in ADR-0022;
riscontro di questa revisione dopo CRESET da collaudare sulla scheda.

Nessun GPIO reset/power-cycle verificato implementato. Consultate
[risorse Waveshare V2](https://docs.waveshare.com/ESP32-S3-SIM7670G-4G/Resources-And-Documents),
senza dedurre controlli da etichette/schema non verificati fisicamente.
Modem fisicamente bloccato, UART guasta o RDY assente non recuperabili
con garanzia software: canale resta fenced, CRESET ritentato con limite
frequenza. Conferma publish QoS0 non prova ingestione backend.

## Verifica

Test host deadline/wrap, risposta tardiva, input completato una volta,
reset idle/query/PUB, risultati vecchi ignorati, scrittura parziale,
ripresa TLS e nuova identita publish nello stesso boot ESP.
Collaudo CRESET/RDY e prova prolungata ancora necessari.

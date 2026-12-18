# ADR-0039 - Rete mobile completa e visibile end-to-end

Data: 2026-10-04  
Stato: superseded da ADR-0040 per scope e trasporto; requisiti precedenti conservati come storia
Work item: WI-065/066/067/068/069  
Sostituisce: scope funzionale ADR-0037/0038 per la nuova versione; v1 legacy preservata

## Problema verificato

L'utente segnala assenza dati in UI. Il codice corrente conferma: producer
radio compilato OFF nella build standard, pannello chiuso inizialmente e
proto v1 senza operatore/PLMN/RAT o metriche LTE. Non e stata verificata la
configurazione effettiva del dispositivo/backend dell'utente; queste sono
cause/limitazioni presenti nel repository, non diagnosi remota completa.
I test host v1 restano validi per il loro scope, ma non dimostrano la funzione
richiesta. WI-062/063/064 invalidati come completamento, non cancellati.

## Decisione

La nuova funzionalita mostra insieme rete servente (operatore/PLMN/RAT,
registrazione e servizio), potenza ricevuta e qualita radio. RSSI/RSRP non
sono potenza trasmessa; VALID/STALE/UNAVAILABLE descrivono qualita del dato,
non qualita LTE. RSRQ e rapporto segnale/rumore richiedono fonte/unit verificata;
RSSNR non rinominato automaticamente SINR. Assenza, unsupported, errore e
scadenza hanno motivi propri. Rete osservata, non dedotta da APN o SIM.

WI-065 definisce radio-v2, proto/generatori e golden prima dei componenti.
WI-066 aggiorna ricevitore/storage/API con compatibilita v1, poi WI-067
firmware e WI-068 UI. Il nuovo producer e attivo nella build standard dopo
ricevitore compatibile; variante OFF esplicita per diagnosi. Frontend con
riepilogo visibile automaticamente; solo lo storico dettagliato opzionale.
Gate elettrico WI-048 vincola prova/upload fisici, non la disponibilita della
funzionalita nella build software. Nessun cambio CAN/pin/APN o selezione rete.

Mantenere topic radio/trip identity e paginazione se compatibili con contratto
v2; decoder v1 strict non deve accettare campi nuovi senza dispatch versionato.
Conservare storage/payload storici senza backfill. Budget e timeout delle
nuove query vanno definiti e misurati, non ereditati ciecamente da CSQ200ms.
Un solo owner UART, priorita CAN/GNSS/snapshot, cache bounded e fencing.

WI-069 richiede percorso AT -> C++ encoder -> backend -> API -> UI e un
riscontro reale del modem/dispositivo per dichiarare funzionamento reale.
Test sintetici integrati e collaudo fisico hanno esiti separati; impedimenti
hardware/accesso non diventano PASS. Software e documenti v1 conservati come
base; la nuova serie non e gia implementata dalla sola creazione dei WI.

## Fonti e punti da risolvere in WI-065

[Manuale SIM767XX V1.01](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf),
sezioni3.2.2,4.2.2,4.2.6: COPS? legge operatore selezionato e tecnologia;
CPSI? descrive rete servente e campi LTE RSRQ/RSRP/RSSI/RSSNR.
Formato, scale, sentinel e supporto della revisione effettiva vanno verificati.
Esclusi scansione COPS=? e comandi di scrittura/selezione operatore.

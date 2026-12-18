# ADR-0064 - Ripristino controllato del profilo PDP incompatibile

Stato: accettato, 2026-10-08; WI-096, autorizzazione esplicita utente.
Integrato da [ADR-0065](0065-empty-pdp-list-in-verified-offline-recovery.md):
lista CGACT completamente vuota ammessa solo dopo CFUN0 verificato.
Estende ADR-0031 per il solo caso di CID1 valido ma incompatibile.

## Evidenza

SIM Vodafone confermata. Dopo riavvio e upload diagnostico, CEREG=1 e
`pdp_apn_and_type_mismatch` persistenti, AT success e nessun timeout/overflow.
Il controllo rigoroso di ADR-0031 impedisce MQTT. La causa del cambiamento
del profilo e i valori osservati non sono dimostrati dal log.

## Decisione

NetworkTask puo richiedere a ModemLink un solo ripristino per boot ESP,
solo dopo fallimento esplicito dei controlli APN/tipo del profilo CID1.
Consumo del tentativo prima del cleanup; initialize, UART reopen e RDY
non lo rinnovano. Nessun ripristino per profilo assente/malformato, timeout,
configurazione invalida o normale profilo compatibile.

Chiudere MQTT, CFUN=0, readback CFUN0 e CGACT CID1 inattivo, CGDCONT CID1
IP con APN configurato, readback del profilo compatibile, CFUN=1 e readback1.
Mai scrivere un contesto osservato attivo. Fallimento di qualunque verifica
non abilita MQTT. Ripartire da registrazione (o handshake se escalation),
poi verifica PDP prima della connessione. Il normale percorso attivo
compatibile di ADR-0031 rimane quello preferito.

CFUN massimo locale26s (manuale25s), query6s. Attese cedono CPU e aggiornano
heartbeat tramite AtIo esistente. No GPIO reset, factory reset, nuovi APN,
erase flash, cambio CAN passivo, identita trip o modifica backend/DB.

## Errori e URC

AtChannel accetta la finestra di radio offline solo se sincronizzato e
senza loss pendenti dopo poll. Durante la finestra sono attese soltanto
CEREG0/2/4, ME DETACH e ME PDN DEACT1. Resta visibile lo stato registrazione;
RDY, NW DETACH/DEACT, CEREG3 e altre perdite non vengono soppresse.
La finestra termina dopo readback online verificato; RDY la annulla e
la recovery la riapre esplicitamente prima di CFUN1.

Prima di CFUN0 si conserva radio_restore_pending. Su errore definitivo
sincronizzato si tenta CFUN1 e readback1; in caso di timeout/overflow si
mantiene fencing. Dopo risync e gestione loss, initialize completa solo
il ripristino online prima del normale handshake, senza ripetere la
scrittura profilo. Finche pending, NetworkTask forza recovery modem;
activatePdp non puo abilitare PDP. Fallimento di CFUN1/readback conserva
pending. Non dichiarare successo senza conferma.

Diagnostica bounded senza APN/payload/credenziali. Dopo ripristino completo
`pdp_profile_reconfigured` indica configurazione verificata, non consegna MQTT.
Se configurazione fallisce ma radio ripristinata, preservare comando/status
e motivo originale; `radio_restore_failed` segnala ripristino non confermato.

## Fonte e limiti

[SIM767XX AT Manual V1.01](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf),
3.2.1, 5.2.3/5.2.4 e nota13.2 CDNSCFG: CFUN0, configurazione CGDCONT,
CFUN1. Il suo impiego come ripristino IP e una scelta progettuale autorizzata,
non una garanzia di accettazione dell'APN da parte dell'operatore.
Test mock verificano protocollo e limiti; la compatibilita con URC/profilo
reali e la consegna MQTT richiedono upload utente e collaudo sul dispositivo.

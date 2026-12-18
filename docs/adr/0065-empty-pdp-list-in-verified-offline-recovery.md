# ADR-0065 - Lista PDP vuota nel ripristino offline verificato

Stato: accettato, 2026-10-09; WI-097, prosecuzione del ripristino autorizzato.
Integra ADR-0064 senza cambiare il normale percorso CID1 di ADR-0031.

## Evidenza

Log reale7eeb331a: il ripristino passa CFUN0/readback0 ma fallisce CGACT?
con status error e modem_error vuoto. Il parser tratta come errore anche
OK senza riga CID1. Non e dimostrato se la risposta reale sia vuota,
contenga altri CID o righe malformate; ipotesi ancora da collaudare.
Il profilo non viene scritto, la radio torna online e il mismatch persiste.

## Decisione

Solo nel ripristino dopo CFUN0/readback0, considerare CGACT? terminato
con OK e senza alcuna riga CGACT come lista vuota, quindi CID1 non attivo.
La concessione e una interpretazione progettuale nel contesto di radio
offline verificata, non un'accettazione generale delle query prive di dati.
Richiedere ancora configurazione/readback CGDCONT, ripristino CFUN1/readback1,
nuova registrazione e verifica PDP prima di MQTT. Un solo tentativo per boot.

AtChannel abilita l'opzione soltanto per comando/prefisso CGACT? nella
finestra radio offline richiesta dal chiamante. Qualunque riga CGACT vista
impedisce l'eccezione per lista vuota. Altri CID senza CID1, righe malformate,
duplicati CID1, ERROR/CME, timeout, overflow e loss non autorizzano scritture.
CID1 esplicitamente attivo resta rifiutato. In modalita normale CID1 resta
obbligatorio. Nessuna sintesi di una risposta CID1 inventata.

Diagnostica `pdp_state_missing_or_invalid` distingue rifiuto locale del
readback da ERROR testuale del modem, senza stampare APN o raw sensibili.

## Fonte e limiti

[SIM767XX AT Manual V1.01](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf),
5.2.3: CGACT? lista CID/stato seguita da OK; 3.2.1: CFUN0 minimo.
La fonte non dimostra quale risposta abbia emesso questo modem nel log.
Test mock verificano lista vuota, normale percorso rigoroso e rifiuti;
successo hardware ancora da verificare con upload utente.

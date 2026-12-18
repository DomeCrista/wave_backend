# ADR-0030 — Stato PDP osservato prima della disattivazione

Stato: accettato, 2026-10-03; WI-059, integra il lifecycle PDP di ADR-0022.

Il dispositivo reale supera handshake, SIM e registrazione (`CEREG=1`), ma
fallisce in activate_pdp con ERROR su CGACT. La sequenza WI-036 imponeva sempre
`AT+CGACT=0,1`, anche senza sapere se CID1 fosse attivo. Il log precedente
non distingueva query, attivazione e disattivazione né conservava CME.
Il fallimento della disattivazione è un'ipotesi coerente con tempi e codice,
non una causa fisica dimostrata. APN e configurazione utente non sono cambiati.

Prima della configurazione si legge `AT+CGACT?`, richiedendo CID1 valido.
Se inattivo, non si disattiva. Se attivo, si conserva la disattivazione
esplicita; un ERROR ammette prosecuzione soltanto quando un nuovo readback
conferma CID1 inattivo. Un ERROR non prova lo stato: se ancora attivo, fermarsi
prima di CGDCONT. Timeout/overflow/loss conservano fencing e recovery.
Configurazione APN, attivazione `AT+CGACT=1,1` e readback finale attivo restano
obbligatori. CID diversi o mancanti e query fallite non diventano successi.
Nessun riuso cieco di un contesto attivo o modifica APN su contesto attivo.

Fonte primaria, comandi già presenti nel progetto:
[SIM767XX V1.01 §5.2.3–5.2.4](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf).
Il manuale definisce query CID/stato e operazioni activate/deactivate; non
identifica la revisione AT effettiva o la causa del suo errore sul banco.

La diagnostica conserva terminale ERROR/CME/CMS in 96 byte, azzerati a nuova
transazione. Nome comando senza argomenti privati; soltanto CGACT espone la
variante numerica CID/stato. ERROR di deattivazione resta visibile se readback
blocca il seguito. Il raw errore è testo del modem, non APN/payload/credenziali.
Nessun nuovo pin/reset, trasmissione CAN, migrazione backend o backlog offline.
La verifica fisica richiede ricaricare la build e raccogliere il nuovo log.

Aggiornamento WI-060: policy di teardown del CID attivo superata da
[ADR-0031](0031-reuse-verified-active-pdp.md) dopo errore reale Last PDN
disconnection not allowed. Stato osservato e diagnostica restano validi.

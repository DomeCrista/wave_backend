# ADR-0069 - Verificare il profilo PDP prima di configurarlo

Stato: accettato, 2026-10-10; WI-106, richiesta esplicita utente.
Estende ADR-0031 al profilo inattivo; conserva ADR-0064/0065.

Il percorso iniziale verifica AT/SIM e registrazione CEREG prima del PDP.
activatePdp legge CGACT e CGDCONT CID1 prima del cleanup MQTT e delle
scritture. APN deve coincidere con configurazione, tipo IP/IPV4V6.

- Attivo compatibile: riuso senza scritture CGDCONT/CGACT/CFUN, readback
  CGACT attivo dopo cleanup MQTT prima di proseguire.
- Inattivo compatibile: solo CGACT=1,1, readback stato e profilo.
- Inattivo incompatibile valido: dopo cleanup ricontrollare CGACT;
  configurare solo se ancora inattivo, con readback profilo prima
  dell'attivazione e readback stato/profilo dopo. Se diventa attivo
  incompatibile, usare recovery controllato preesistente una volta/boot.
- Profilo assente, malformato o non leggibile: fallimento senza scritture.

Cleanup MQTT e sessione nuova confermata restano necessari per broker e
client correnti dopo reboot ESP. Handshake ATE0/CMEE/CEREG conservato;
profilo persistito da solo non prova disponibilita dati. Nessun nuovo
comando AT, factory reset o controllo GPIO modem. Timeout/loss/overflow
restano fenced; query non rappresentano uno snapshot atomico del modem.

Log solo dopo successo: action=reuse_active/activate_existing/configure_inactive,
APN_match1, CID1, active1, senza APN/broker/credenziali. Riduce scritture
inutili; non garantisce minor tempo totale perche' aggiunge readback.
Tempi reali e comportamento radio richiedono collaudo hardware.

Fonte: [SIM767XX AT Manual V1.01](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf),
5.2.1 CEREG, 5.2.3 CGACT, 5.2.4 CGDCONT e AUTO_SAVE del profilo.

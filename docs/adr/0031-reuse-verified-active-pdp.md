# ADR-0031 - Riuso del contesto PDP attivo verificato

Stato: accettato, 2026-10-03; WI-060.
Esteso da ADR-0069 il 2026-10-10: leggere anche il profilo inattivo e
attivarlo senza riscrivere APN quando gia' compatibile.
Esteso da [ADR-0064](0064-controlled-pdp-profile-recovery.md) il 2026-10-08:
ripristino autorizzato una volta per boot, solo dopo radio offline e CID1
inattivo verificati; la policy di riuso del profilo compatibile resta valida.
Supera la policy di teardown del CID1 attivo di ADR-0030; conserva osservazione
dello stato e diagnostica bounded. Integra il lifecycle di ADR-0022.

Il modem reale rifiuta CGACT=0,1 con `Last PDN disconnection not allowed`.
La registrazione e riuscita ma il teardown impedisce ogni publish. Non e
necessario disconnettere un contesto gia attivo e compatibile per usare MQTT.

Leggere CGACT?; con CID1 attivo leggere CGDCONT? e selezionare CID1 fra tutti
i profili. Richiedere APN esattamente uguale alla configurazione e tipo IP o
IPV4V6 (capacita IPv4 del percorso configurato). Richiedere un nuovo CGACT?
attivo prima di abilitare MQTT. Nessuna scrittura/disattivazione/attivazione
sul contesto gia attivo. Profilo diverso o non verificabile blocca il percorso
con diagnostica, senza mutarlo o stampare APN. CID1 inizialmente inattivo
mantiene CGDCONT configurato, CGACT=1,1 e readback finale attivo.

Parsing bounded di CID/tipo/APN quoted e selezione CID1 nel canale AT.
Timeout, overflow, loss e risposte mancanti mantengono fallimento/fencing;
nessun ERROR viene interpretato come successo. Identita trip, CAN passivo,
configurazione rete e backend invariati. Test mock non provano compatibilita
del profilo reale o consegna al backend: serve prova fisica con nuovo firmware.

Fonte primaria: [SIM767XX AT Command Manual V1.01, sezioni 5.2.3/5.2.4](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf),
query CGDCONT? (CID, PDP_type, APN e campi opzionali), tipi IP/IPV6/IPV4V6 e
query CGACT? (CID/stato). L'errore di disconnessione e evidenza del log utente.

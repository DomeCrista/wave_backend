# ADR-0070 - Verifica immediata dopo ripristino APN riuscito

Stato: accettato, 2026-10-10; WI-107, richiesta ottimizzazione avvio.
Integra ADR-0064/0069 senza cambiare comandi modem o timeout.

Il log utente mostra ripristino verificato827ms seguito da circa16s
prima del nuovo CEREG. NetworkTask trattava il ripristino riuscito come
failed(registration), aumentando il contatore e imponendo backoff.

Dopo reconfigurePdp riuscito e in assenza di loss o radio_restore_pending,
usare profileReconfigured: solo dalla fase activate_pdp, passaggio diretto
a register_network, senza incrementare o cancellare la storia dei guasti.
Non abilitare MQTT: registrazione/PDP devono ancora essere verificati.
Loss e radio non ripristinata hanno precedenza; successivi errori reali
mantengono backoff/escalation. Ripristino profilo una volta per boot.
La fase activate_pdp resta diagnosticata non pronta finche' non attiva:
il suo risultato non viene trasformato in successo della connessione.

Misurare separatamente cleanup/start/acquire/config/connect MQTT via
clock AtIo monotono uint32 con sottrazione resistente al wrap. Dati locali,
non nuovi campi telemetrici; zero significa immediato o non eseguito.
Log solo durate, niente parametri AT privati. Timeout e optimeout invariati.
L'attesa12.862ms della fase MQTT non identifica da sola il comando lento;
non attribuirla a broker, DNS o rete senza la nuova misura.

Guardia iniziale2s e batteria disabilitata conservate. Nessun GPIO/reset
hardware o modifica CAN/backend. Test mock e collaudo dispositivo distinti.

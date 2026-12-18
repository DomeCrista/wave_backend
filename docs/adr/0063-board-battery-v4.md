# ADR-0063 — Batteria della scheda nel protobuf V4

Data: 2026-10-06. Stato: accettata su richiesta utente.

L'utente ha installato una18650 e confermato la scheda Waveshare V2.
Richiede dati batteria, contratto V4 conservato e widget come le misure CAN.

Estensione additiva optional tag19, senza riusare tag18. Lettura MAX17048
su I2C15/16 con core testabile e adapter Arduino nel proprietario rete.
Misure fisiche e registri originali nello stesso publish CAN/GPS/rete.
Cache atomica bounded e TTL distinto da CAN. Raw archiviato già sufficiente,
nessuna nuova tabella o migrazione; validazione stretta coerente con formule.

Percentuale ModelGauge, tensione e trend CRATE: lo stato carica/scarica è
una stima esplicita. Fonte alimentazione/caricatore/corrente/temperatura
non osservabili rimangono sconosciuti/null. Niente formule arbitrarie di
autonomia o capacità, GPIO inventati, AT+CBC sul modem o controlli carica.

GUI CoolAdmin: quattro widget, icone esistenti placeholder, qualità e
grafici bounded; preferenze precedenti preservate e migrazione una sola volta.
Nuovi label facoltativi per compatibilità con configurazioni precedenti.
Il vecchio backend rifiuta tag19: aggiornamento ricevitore prima del producer.

[Contratto/fonti/limiti](../contracts/battery-v4.md).
La verifica host non certifica valori fisici o calibrazione della18650.
Serie separata: WI-092 contratto, WI-093 firmware, WI-094 backend, GUI-014 UI.

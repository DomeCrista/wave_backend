# ADR-0084 — Tolleranza UTC 5s e presenza ESP 2s

Data: 2026-11-02. Stato: accettata su richiesta utente. GUI-030.

Il clock dei viaggi accetta uno spread massimo di 5.000.000 microsecondi
fra gli offset UTC−uptime osservati nello stesso boot, prima limitato a 1s.
Restano necessari almeno due riferimenti UTC validi e l'offset mediano.
Oltre 5s si conserva il clock monotono senza inventare date; restano le
verifiche di coerenza dei viaggi multi-boot. Descrizione affidabilità aggiornata.
Nessuna migrazione: date e clock sono calcolati in lettura.

Nella Live l'ESP è online fino a 2000ms inclusi dall'ultimo publish telemetrico
acquisito; diventa offline oltre tale età. Per «eventi ricevuti» si intende la
telemetria periodica del dispositivo, non la presenza di una manovra Driving
Events. Un polling riuscito senza nuovo publish non rinnova la presenza.

Allineare API, controller e modello Live, cap di avanzamento della durata e
mappa Live. La shell conserva il refresh dello stato a 250ms, indipendente
dalla richiesta di rete: il cambio visivo avviene al successivo tick, anche
se il polling è fermo/in attesa. Un nuovo publish fresco ripristina online
senza attesa aggiuntiva. Nessuna modifica ai TTL dei singoli segnali CAN/rete.

La vista Debug che condivide lo snapshot API usa lo stesso timeout, evitando
due criteri di presenza contraddittori sullo stesso dispositivo.
Nessuna modifica firmware, MQTT, formule fisiche, dati o schema DB.

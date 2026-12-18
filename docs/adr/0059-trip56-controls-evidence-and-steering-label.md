# ADR-0059 — Evidenze Trip 56 e label angolo volante

Data: 2026-10-06. Stato: accettata. WI-088.

Richiesta: analizzare gli eventi fisici dichiarati dall'utente in Trip56
SEQ2990..3877 e rinominare0x2F5:ANGLE come ANGOLO VOLANTE.
Report.

Decisione: registrare l'associazione sgancio cintura passeggero2→1 e la
conferma porta anteriore PASSENGER_DOOR1=aperta/0=chiusa. Porta posteriore
destra candidata in0x412 byte6 bit6, modo veicolo candidato in0x56E byte1
bits7..6 (2 ECO,0 Normal/Comfort,1 SPORT). La plausibilità temporale confermata
dall'utente rafforza le ipotesi, non verifica tutti i codici o funzioni.

Mantenere i candidati nei documenti di evidenza: nessuna aggiunta di formule
raw alternative al DBC, enum decoder, mapping firmware o stato UI verificato.
Il codice0 dopo spegnimento/uscita motore in funzione non prova una selezione
Normal. Normal e Comfort non sono distinti. Altre porte/cinture richiedono
prove indipendenti; il producer non raccoglie tutti gli ID del bus.

Implementare soltanto la label richiesta mediante DISPLAY_OVERRIDES
del backend, chiave esatta(0x2F5,ANGLE). Preservare nome tecnico, identità
API/persistenza, categoria, unità, scala signed0,1, zero e stato di verifica.
Il segnale omonimo0x305 resta invariato. DBC/hash/storage restano invariati.

Il generatore inventario offre --catalog-only per rigenerare il catalogo
conservando l'audit storico registrato e senza leggere il DB operativo.
Gli output si rigenerano dal sorgente; non si correggono manualmente.
Analisi con snapshot SQLite read-only; nessun costruttore storage/restart.

Handoff: prove mirate porte posteriori e selezione modalità ripetuta a motore
acceso con marcatori; un futuro mapping richiede una decisione esplicita
e aggiornamento del DBC o di un suo meccanismo di estensione documentato.

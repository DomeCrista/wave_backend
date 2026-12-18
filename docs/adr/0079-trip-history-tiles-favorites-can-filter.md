# ADR-0079 — Tile storico, filtro CAN e preferiti

Data: 2026-11-02. Stato: accettata su richiesta utente. GUI-025.

Ogni tile CoolAdmin mostra nome, distanza CAN osservata, inizio/fine assoluti
se disponibili, durata e Drive Score restituito dal servizio. Il link copre
la tile; stella e cestino sono pulsanti indipendenti e accessibili.

Il filtro GUI predefinito richiede almeno un frame CAN osservato, non RTR,
con payload e anzianità non superiore a 2000 ms, acquisito entro i segmenti
del viaggio. È evidenza minima, non certificazione di completezza. Zero km,
assenza di eventi e score non valutabile non escludono il viaggio.
Le acquisizioni senza questa evidenza sono sotto «Eventi incompleti»;
«Tutte le acquisizioni» rimuove questo filtro. Nessuna soglia di copertura
o punteggio arbitraria. Le API precedenti conservano il default senza filtro.

Preferiti locali al browser in localStorage, con ID fisico del viaggio;
nessuna sincronizzazione fra browser. Filtro ID applicato sul server prima
di conteggio e paginazione, insieme agli altri filtri. Nessuna migrazione DB.
Questa estensione API è necessaria alla GUI e autorizzata nello stesso item.

Il cestino rosso Font Awesome di CoolAdmin riusa remove con preview server,
versione e conferma Bootstrap. Rimozione logica reversibile come ADR-0077:
le acquisizioni rimangono conservate. Nessuna DELETE fisica introdotta.

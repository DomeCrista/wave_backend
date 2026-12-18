# ADR-0081 — Colonne storico, azioni essenziali e skeleton

Data: 2026-11-02. Stato: accettata su richiesta utente. GUI-027.

La lista storico usa una sola intestazione: Viaggio, Distanza, Inizio, Fine,
Durata, Drive Score, Azioni. Intestazione e righe condividono la stessa griglia
CSS; i valori fanno riferimento alle intestazioni tramite aria-describedby.
La riga espansa aggiunge solo contesto e accesso al viaggio, senza duplicare
nome, metriche o etichette delle colonne.

Schermi piccoli e caratteri grandi mantengono le colonne leggibili tramite
scorrimento orizzontale confinato nella regione lista, raggiungibile da tastiera.
Non disporre valori senza intestazione su righe arbitrarie. Nessun overflow
orizzontale della pagina.

Espansione, preferiti e rimozione condividono una cella azioni allineata.
Usare le icone CoolAdmin esistenti, senza bordo, fondo o contenitore visibile;
aree interattive uniformi di 2.75rem, focus da tastiera e nomi accessibili.
Stella e cestino restano pulsanti HTML per accessibilità; il loro click non
espande la riga. Il summary nativo conserva espansione e tastiera.

Durante richieste lista usare skeleton-line di CoolAdmin, adattate alla stessa
griglia o alla vista tile. Stato aria-busy e paginazione disabilitata; sostituzione
con dati alla conclusione della richiesta corrente. Errori rimuovono lo skeleton
e conservano l'ultimo elenco acquisito. Cambiare vista durante il caricamento
non deve mostrare dati precedenti. Rispettare movimento ridotto.

Nessuna modifica a dati, API, score, filtri o rimozione logica. Su istruzione
utente non produrre immagini né screenshot nei collaudi di questa consegna.

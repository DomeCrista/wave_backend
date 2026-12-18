# ADR-0060 — Label modificabili da configurazione

Data: 2026-10-06. Stato: accettata. Riferimento: WI-089.

## Contesto

I nomi esposti dal backend erano incorporati nel formatter Python e alcuni
nomi semantici e titoli widget erano duplicati nel frontend. L'utente richiede
un file modificabile, letto da backend e frontend.

## Decisione

`config/frontend-labels.json` è la fonte delle label personalizzate DBC,
dei nomi semantici e dei titoli widget. Le chiavi sono identità stabili:
CAN ID/nome segnale, ID semantico e ruolo widget. Le descrizioni DBC rimangono
il fallback per i segnali senza override. Categoria e confidenza rimangono
metadati del codice, distinti dai testi modificabili.

Il backend valida e rilegge il file per il catalogo e il formatter console,
conservando per processo l'ultima versione valida in caso di errore. Il catalogo
API aggiunge `semantic_labels` e `widget_labels` alla risposta esistente;
il frontend applica i testi tramite `textContent` al caricamento della pagina.
La GUI supporta anche la risposta precedente tramite fallback locali.

## Conseguenze

Cambiare una label richiede solo salvare il JSON e ricaricare la pagina,
una volta caricato il nuovo codice nel backend. Nessuna modifica a DBC,
misure persistite, unità o chiavi delle preferenze. Titoli brevi dei widget
e nomi completi dei parametri possono essere diversi nello stesso file.
La configurazione è un file necessario dell'installazione; una prima lettura
invalida non può usare una precedente versione valida.

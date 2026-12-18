# ADR-0143 — Registro unico delle sezioni e ricerca globale in Next

Data: 2026-11-26. Stato: accettato (richiesta dell'utente: «riorganizzare tutte le sezioni del sito per avere più coerenza»; «espandi la barra di ricerca … a tutte le funzionalità del sito e nomi di viaggi / date»). Lavoro: GUI-072.

## Contesto
- Sito (`desktop.js`) e telefono (`mobile.js`) avevano ognuno la propria lista di sezioni, di titoli e di pagine del pet. Le liste erano già diverse: «Profilo» in testa ad «Altro» sul telefono, numero delle notifiche mai mostrato sul sito.
- Le schede interne (Guida → Percorsi, Notifiche → Zone…) non avevano un indirizzo: non si potevano aprire da un link né dalla ricerca.
- La ricerca (Ctrl+K) esisteva solo sul sito. Trovava le pagine e i titoli degli ultimi 40 viaggi del periodo scelto, non le date. Sul telefono non c'era.

## Decisione
- **Registro unico** `gui/wave/src/next/sections.js` (`WaveNext.sections`). Ogni sezione ha chiave, nome, icona, descrizione, gruppo, sinonimi, flag tab bar, pagina del pet e schede `[chiave, nome, icona, descrizione, sinonimi]`. Sito e telefono ne ricavano navigazione, titoli e rotte.
- **Gruppi**: In auto (Auto, Live, Viaggi), Analisi (Guida, Spese), Servizi (Notifiche, Assistente, Sistema), Account (Profilo, Impostazioni/Altro, Glossario). Sul sito un filetto li separa nella barra laterale; sul telefono «Altro» li elenca con il nome del gruppo. Scelta dell'utente: «scegli tu come raggruppare le sezioni con un senso logico e coerente. Non fare riferimento alla vecchia interfaccia».
- **Spese** = Costi e Manutenzione come due schede (Carburante, Manutenzione) di una sezione: tutto ciò che l'auto costa sta insieme, e sul telefono la manutenzione entra nella tab bar. Le griglie interne tengono i loro id (`costs` e quella della manutenzione), così le disposizioni salvate restano. `costs`, `costi`, `maintenance`, `manutenzione` restano alias di `spese/fuel` e `spese/maint`; la pagina del pet si sceglie per scheda (`pets`).
- **Nomi**: «Aiuto» → «Glossario» (è un glossario; il titolo «Guida di consultazione» si confondeva con la sezione Guida). Sul sito «Altro» si chiama «Impostazioni» (campo `wide`): lì contiene solo quelle; sul telefono resta «Altro» perché raccoglie anche le sezioni fuori dalla tab bar. «Guida» resta il nome dello stile di guida.
- **Rotte con scheda**: `#/sezione/scheda`. La shell chiama `open(scheda)` sulla vista, anche se è già aperta. Toccando una scheda l'indirizzo si aggiorna con `history.replaceState`, senza nuova voce di cronologia né `hashchange`.
- **Ricerca** `gui/wave/src/next/search.js`, la stessa sul sito e sul telefono. Cerca in:
  - pagine e schede;
  - tutti i viaggi;
  - comandi;
  - «Cerca nel glossario», che filtra il Glossario;
  - «Chiedi all'assistente», che precompila la domanda e la lascia da inviare: una domanda consuma quota Gemini.
- **Viaggi nella ricerca**: arrivano da `/api/costs/summary` su 10 anni (il massimo del server è 3660 giorni), chiesti alla prima apertura e tenuti 5 minuti, più quelli già caricati per il periodo. Al massimo 30 risultati, dal più recente, con il totale.
- **Regole del confronto**: senza accenti né maiuscole, tutte le parole devono comparire. La data è scritta in più forme (giorno della settimana, giorno e mese, formati numerici, ISO, ora, oggi/ieri). Il campo di Viaggi usa lo stesso confronto.
- Nessuna API nuova.

## Conseguenze
- Una sezione o una scheda nuova si aggiunge al registro, e il test `next-sections.test.cjs` controlla che esista in entrambe le shell e nella pagina. Le schede devono avere la stessa chiave nel registro e nel `segmented` della pagina.
- Il primo uso della ricerca chiede il riepilogo dei costi su 10 anni: costa quanto aprire Costi su 12 mesi più il filtro, perché il server calcola comunque tutti i viaggi. **[V]** tempo sul database reale.
- Le pagine non sono ancora tutte uguali dentro: Notifiche, Altro e Glossario non usano `tabbed()` + griglia come le altre.

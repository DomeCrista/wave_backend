# ADR-0113 — Rifornimenti rilevati dal livello, prezzo ufficiale alla pompa, costo dei viaggi FIFO

Data: 2026-11-12. Stato: accettato (richiesta dell'utente, WI-135). Estende il modello carburante di ADR-0082 senza cambiarlo.

## Contesto

Il sito stima i litri di ogni viaggio, ma non dice quanto sono costati davvero. Serve sapere quando si fa il pieno, a quale distributore (dal GPS) e a che prezzo, e addebitare
ai viaggi il prezzo del carburante che hanno consumato, anche quando nel serbatoio ci sono rifornimenti a prezzi diversi.

## Decisione

| Tema | Decisione |
|---|---|
| Rilevamento | Livello in litri `0x612 INFO_NIV_CARB` (passo 0,5 L). Per ogni ciclo di accensione (trip legacy `boot + trip_number`): ultimo livello prima dello spegnimento = **mediana delle ultime 5 letture valide** del ciclo precedente; livello dopo la riaccensione = **mediana delle prime 3 letture valide** raccolte dopo `settle_ms` (1 s) dall'inizio del ciclo. Rifornimento se `dopo − prima ≥ soglia` (predefinita **4 L**, il galleggiante in marcia oscilla fino a ~1,5 L sui dati reali). Solo letture con qualità 1, valore 0–127. |
| Elaborazione | Scansione incrementale dei messaggi (finestre di 200 000 id, cursore e stato per dispositivo in `cost_state`), thread `refuel-scan`, letture su connessione di sola lettura. Il primo avvio recupera tutta la storia. Unicità per ciclo (`fuel_refuels_cycle`): nessun doppione anche se il cursore si perde. |
| Posizione | Ultimo fix GPS (`driving_trip_observations`) prima della riaccensione; se manca, il primo dopo. Confidenza `low` se tra le due letture ci sono altri cicli o manca il GPS. |
| Fonte prezzi | Dati aperti **MIMIT** (Osservatorio prezzi carburanti, IODL 2.0): `prezzo_alle_8.csv` e `anagrafica_impianti_attivi.csv`, senza chiave, scaricati una volta al giorno (e a richiesta) in `fuel_stations`/`fuel_prices`. Si salvano solo i prezzi che cambiano (storico che MIMIT non offre), 120 giorni più l'ultimo di ogni impianto. **mappacarburanti.it scartato**: niente flag self/servito, CSV statico fermo a ottobre, nessuna ricerca per punto. |
| Privacy | La ricerca è sulla copia locale: nessuna coordinata esce dal backend. |
| Prezzo del rifornimento | Impianto più vicino entro `radius_m` (150 m) con prezzo self (o servito, impostazione) del carburante scelto; prezzo = l'ultimo comunicato **prima** del rifornimento (il primo dopo se non ce n'è uno prima). Vale fino al rifornimento successivo. Un rifornimento di oltre 3 giorni fa non si prezza con i file di oggi (prezzo da inserire a mano). Dopo ogni import si ricalcolano i rifornimenti recenti non modificati. |
| Correzione manuale | Litri, prezzo, distributore (tra i vicini), conferma, scarto, rifornimento aggiunto a mano. Ogni modifica blocca (`locked`) il rifornimento: nessun prezzo automatico lo sovrascrive. Nessun DELETE fisico: scartare = `status='dismissed'`. |
| Costo viaggio | **FIFO** sui lotti del serbatoio: il carburante più vecchio si consuma per primo, un viaggio a cavallo di due lotti è diviso (`10 L a 1,899 + 2 L a 2,299`). LIFO scartato: addebiterebbe ai primi viaggi dopo il pieno il prezzo del pieno appena fatto e lascerebbe il fondo del serbatoio al prezzo più vecchio per sempre. I litri di ogni viaggio sono la stima del modello utente (`digest.fuel.liters`), quindi il costo è **una stima**. |
| Riallineamento | A ogni rifornimento i lotti del modello si riallineano al livello misurato (`level_before_l`): litri bruciati senza che il modello li vedesse escono dal lotto più vecchio; un livello più alto del modello aggiunge un lotto di apertura. Viaggi prima del primo rifornimento: nessun prezzo (`no_refuel`). Litri senza prezzo: costo parziale, mai inventato. |
| Impostazioni | `cost_state.settings`: soglia, attesa dopo la riaccensione, raggio, carburante, self/servito, rilevamento on/off, tutte con intervalli validati; pagina nuova `/settings`. |
| Persistenza | Tabelle additive (`fuel_refuels`, `fuel_stations`, `fuel_prices`, `cost_state`), `user_version` invariato, create solo se mancano (l'avvio normale non scrive). |

## Conseguenze

- Il costo reale dipende da prezzi dichiarati dai gestori (possono essere in ritardo di ore) e dal GPS vicino alla pompa: stazioni vicine possono confondersi, per questo la GUI mostra confidenza e distanza e permette di scegliere.
- I campioni `0x612` sono sparsi nel DB: un rifornimento tra due cicli senza campioni non è visibile; se l'ultimo ciclo con campioni non è quello subito prima, la confidenza è bassa.
- Il consumo stimato non è validato fisicamente (KNOWN_ISSUES F3): anche il costo dei viaggi lo eredita.

# ADR-0061 — Segnali selezionabili e label DBC non raccolte

Data: 2026-10-06. Stato: accettata. Riferimento: WI-090, ADR-0060.

Il dropdown mostrava tutto il catalogo, mentre il JSON configurava solo
i segnali acquisibili. Su richiesta utente, ogni riga del catalogo aggiunge
`collected`, derivato da `RAW_CAN_IDS` e dalle esclusioni decoder già esistenti.
Live filtra solo le selezioni grafico/widget; catalogo e diagnostica restano
completi. Il flag indica acquisizione configurata, non ricezione nell'ultimo
publish. I parametri semantici e i widget predefiniti sono conservati.
API precedenti senza flag mantengono il comportamento compatibile.

`config/frontend-labels.json` conserva i nomi personalizzati dell'utente.
`config/frontend-labels-uncollected.json` configura i restanti segnali,
con schema `version: 1` e `dbc`. Il backend legge/valida entrambi a ogni
richiesta catalogo, conservando l'ultima versione valida per singolo file.
Le label raccolte vengono dal primo file, le altre dal secondo. Non si
introducono nuovi nomi o interpretazioni; il secondo file parte dalle label
predefinite esistenti. Contatori/checksum esclusi non diventano selezionabili.

L'attivazione richiede il nuovo codice backend; successive rinomine richiedono
salvataggio JSON e reload pagina. Nessuna modifica firmware, DBC, formule,
unità, DB o chiavi delle preferenze. I widget già salvati restano conservati.

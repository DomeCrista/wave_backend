# Label della dashboard

Modifica `frontend-labels.json` per cambiare i nomi visualizzati dal backend
e dalla dashboard Live. Salva il file in UTF-8 e ricarica la pagina: il backend
rilegge la configurazione alla richiesta del catalogo, senza rebuild o restart
per le successive modifiche. La prima attivazione di questa funzionalità richiede
che il backend in esecuzione carichi il nuovo codice.

Le tre sezioni hanno questi scopi:

- `semantic`: nomi dei parametri semantici, identificati dagli ID `1`–`5`.
  Ad esempio, modifica `"5": "Pedale acceleratore"` per rinominare il parametro
  nei segnali, nei grafici e nei widget aggiunti. Usati anche dal formatter console.
- `dbc`: nomi personalizzati dei segnali DBC. La chiave è l'identità tecnica,
  ad esempio `"0x2F5:ANGLE": "ANGOLO VOLANTE"`. Puoi aggiungere altre chiavi
  con CAN ID esadecimale a tre cifre maiuscole e nome segnale esatto.
  I segnali senza override conservano la descrizione/nome predefinito del DBC.
- `widgets`: titoli brevi dei widget predefiniti e del riepilogo velocità.
  Ad esempio `"rpm": "Giri motore"`. Questi titoli sono indipendenti dai nomi
  completi dei parametri in `semantic` e `dbc`.

Mantieni `version: 1`, tutte le chiavi di `semantic` e `widgets`, le virgole
e le doppie virgolette del JSON. Non sono ammessi commenti, chiavi duplicate,
label vuote o più lunghe di 512 caratteri. Puoi eliminare un override `dbc`
per ripristinare il nome predefinito.

La sezione `dbc` contiene ora tutte le 151 label dei segnali decodificabili
nei 20 CAN ID configurati per l'acquisizione (`RAW_CAN_IDS`). Non è l'intero
catalogo DBC: i segnali di altri CAN ID conservano il fallback. Un segnale
configurato può essere assente nei singoli viaggi se il suo frame non arriva.
I campi contatore/checksum esclusi dal decoder non sono inclusi.

`0x56E:DRIVER_SELECTED_DRIVE_MODE` è l'estensione raw confermata dall'utente:
secondo byte, bit7..6; valori0 NORMAL,1 SPORT,2 ECO,3 non definito.
Il nome è modificabile qui; l'enumerazione è definita nel decoder.
Il riepilogo del viaggio mostra questa modalità dai nuovi publish decodificati.

`frontend-labels-uncollected.json` contiene le altre 254 label del catalogo
DBC, per i CAN ID non configurati per l'acquisizione. È un secondo file
modificabile con `version: 1` e la sola sezione `dbc`, con le medesime chiavi
e regole di validazione. Questi nomi si applicano al catalogo completo;
non aggiungono segnali all'acquisizione o ai dropdown. Eliminare un override
ripristina la descrizione/nome predefinito del DBC.

I dropdown Live per aggiungere widget e scegliere il grafico offrono i segnali
DBC dei CAN ID configurati in `RAW_CAN_IDS`, anche se un frame non è ancora
arrivato nel viaggio. Il catalogo diagnostico conserva tutti i 404 segnali.
Parametri semantici e widget predefiniti restano selezionabili.
Il filtro usa il metadato API `collected`, non la presenza di una label nel JSON.

Se una modifica è invalida, il processo conserva l'ultima configurazione valida
e registra un errore nel log. Correggi il JSON e ricarica la pagina. Al primo
caricamento, senza una configurazione valida precedente, il catalogo segnala
un errore. Entrambi i file devono essere inclusi nell'installazione del backend.

Le label viaggiano nell'API `/dbc-catalog`, che restituisce `items`,
`semantic_labels` e `widget_labels`. La configurazione riguarda la dashboard
Live corrente; le viste legacy Debug/Backup conservano i loro testi.
Identità tecniche, valori, formule, unità e preferenze salvate restano invariati.
I file generati e gli inventari di documentazione non richiedono rigenerazione
per vedere un nome nuovo nell'applicazione.

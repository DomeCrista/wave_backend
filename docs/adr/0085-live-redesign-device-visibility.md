# ADR-0085 — Live coerente con lo storico e dispositivi nascosti

Data: 2026-11-02. Stato: accettata su richiesta utente. GUI-031 / WI-120.

## Presentazione Live

Ripensare la Live mantenendo CoolAdmin e riferimenti dello storico: superfici
bianche, bordi leggeri, griglie, etichette/unità leggibili, azioni essenziali,
skeleton e spinner reali. Nessuna nuova dipendenza o immagine generata.

Ordine: sessione/dispositivo e navigazione locale; viaggio corrente + mappa;
misure real-time personalizzabili; Driving Events; andamenti, catalogo e
diagnostica. La personalizzazione e i dettagli tecnici sono disclosure secondarie.
Preservare identificativi DOM/controller, preferenze browser, freschezza e
assenze, mappa/controlli, grafici, segnali e diagnostica precedenti.

Driving usa lo stesso dispositivo della Live, sincronizzato anche al termine
dell'avvio asincrono. Il default è il dispositivo più recente restituito dall'API,
senza preferenze sul prefisso del nome. Feed prima delle analisi, ricerca base e
filtri avanzati espandibili, griglia/lista condivise con lo storico. Analisi con
quattro schede, campi qualità e tabella categorie; codici/soglie/pacchetti restano
nei dettagli. Non trasformare score non calibrati in numeri.

Gli aggiornamenti incrementali ricaricano anche le analisi disponibili senza
ripartire dal feed. La consultazione di un viaggio/evento passato non sospende,
sposta o sostituisce il tracciato Live: il suo percorso si apre nella schermata
viaggio dedicata. Gli indicatori eventi sulla Live riguardano solo il feed Live.

## Visibilità dispositivo

L'utente ha scelto «Rimuovi dagli elenchi, conserva i dati». Nessuna DELETE:
configurazione locale ignorata `config/device-visibility.local.json`, con lista
`hidden_device_ids`, letta dalle query dei selettori /devices e /driving/devices.
Applicare esclusioni prima della paginazione, anche ai dispositivi provenienti
dai soli pacchetti Driving. Non modificare accesso diretto ai dati, viaggi o
acquisizioni storiche; questa preferenza non è un controllo autorizzativo.

Configurazione validata, ID parametrizzati SQL; file invalido conserva l'ultima
versione valida. Per ripristinare la visibilità rimuovere l'ID dalla lista; la
rimozione del file ripristina tutti i dispositivi. Nessuna migrazione/schema.
Il contenuto del file è locale e non va incluso negli asset generati o in Git.

Applicata preferenza per wave-ac75d78fcba4; DB operativo aperto esclusivamente
mode=ro/query_only, verificati prima/dopo 10396 messaggi e20 physical_trips.
Il nuovo codice è stato attivato con riavvio esplicitamente autorizzato:
entrambi i selettori escludono il dispositivo, storico diretto conservato.
La preferenza si ricarica dalle richieste successive senza ulteriori riavvii.
Backup SQLite coerente prima del riavvio, record del dispositivo identici dopo.
La ricezione MQTT resta in attesa della raggiungibilità del broker (timeout TCP);
nessuna modifica al profilo di connessione.

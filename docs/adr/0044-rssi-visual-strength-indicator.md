# ADR-0044 - Tacche e classi indicative della potenza RSSI

Data: 2026-10-04. Stato: accettata su richiesta utente.

## Decisione

La richiesta aggiorna lo scope UI di ADR-0040/0043: aggiungere una
rappresentazione grafica comprensibile oltre ai dBm. Cinque tacche e testo
Molto debole/Debole/Discreto/Buono/Forte nella scheda RSSI, sempre presenti
Live/replay. Nessun grafico storico, nuova API, polling o cache aggiuntiva.

Classi indicative basate su tecnologia osservata e RSSI, con soglie
documentate nella legenda. Non sono percentuali, misure di qualita LTE,
garanzie di velocita o diagnosi di disconnessione. Fonte di orientamento:
[Teltonika RSSI](https://wiki.teltonika-networks.com/view/RSSI), relativa ai
suoi dispositivi e con dipendenza da modem/operatore; non e una calibrazione
del nostro SIM7670G. Gli estremi condivisi sono resi univoci come segue:

| Tacche / classe | 4G RSSI | 2G/3G RSSI |
|---|---|---|
|1 Molto debole|<=-95|<=-110|
|2 Debole|>-95 e <-85|>-110 e <-100|
|3 Discreto|>=-85 e <-75|>=-100 e <-85|
|4 Buono|>=-75 e <=-65|>=-85 e <-70|
|5 Forte|>-65|>=-70|

Unita dBm. Tecnologia assente/invalidata non viene dedotta: scala non
disponibile. CSQ99, assenza,NO_SERVICE,v3 e valori invalidi non accendono
tacche. Limiti canonici CSQ0/31 conservati: <=-113 resta classe1,
>=-51 classe5; un limite interno che attraversa classi non viene classificato.

La classificazione si riferisce allo stesso publish e agli stessi due clock
di ADR-0043. Scadenza di power o tecnologia rende il colore neutro e mostra
scaduto; offline indica ultima lettura. Invalidazione nasconde le tacche.
Barre decorative e aria-label con classe/conteggio/dBm, oltre al testo:
informazione disponibile anche senza distinguere colori. Legenda HTML
details accessibile da tastiera, senza dipendenze grafiche esterne.

## Verifica

WI-070:47 Node PASS incluse soglie/limiti/assenza/TTL/offline, Edge desktop
e mobile PASS con legenda aperta e aria-label verificato, nessun overflow.
DOM/layout p95 0,5ms desktop/0,6ms mobile, finestre e richieste invariate.

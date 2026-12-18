# ADR-0028: Finestre dashboard e clock di replay

Stato: accettato, 2026-10-03. Ambito: WI-045, solo frontend.

Le API esistenti ordinano per sequenza e paginano con `limit/offset`; includono
anche i fix invalidi nel track, quindi indice e GPS hanno lo stesso offset.
Scaricare tutto prima del dettaglio rende il costo dipendente dalla durata.

La dashboard conserva una finestra di **100 publish** e fino a **100 record GPS**,
con offset allineato alla pagina. Lo slider rappresenta l'indice globale tramite
`message_count`; le sequenze mancanti non diventano campioni inventati. Apertura
sull'ultimo publish, salto e replay richiedono pagine solo quando necessarie.
La mappa archivio mostra esplicitamente la finestra, senza promettere il percorso
completo. Il replay guarda un solo timestamp oltre il confine prima dell'attesa.
Offset conserva il costo O(offset) lato storage; nessuna nuova API/cursor o
migrazione DB è introdotta. Se arrivano inserimenti fuori ordine mentre si
naviga, Aggiorna archivio riallinea gli offset al nuovo elenco.

Il live conserva **al massimo 1.000 fix**. Al superamento, elimina dalla sola
vista la metà più vecchia; resta una finestra da 500 a 1.000 punti. È un limite
di memoria visuale, non retention o downsampling dei dati salvati. A 2 Hz copre
nominalmente 250–500 s se ogni publish contiene un fix. Cambio device/trip/vista
azzera la traccia live. La polilinea/marker sono riusati: append normale di un
punto, sostituzione bounded quando viene troncata la finestra. Leaflet mantiene
la propria semplificazione visuale; raw/coordinate archiviate non cambiano.
Pubblicazioni con la stessa identità non ricostruiscono card, segnali o mappa.
Fix fuori ordine non vengono inseriti dietro l'ultimo fix live; restano in DB.

Il replay usa differenze UTC positive e safe integer; se indisponibili o
regressive usa uptime crescente nello stesso boot/trip. Uptime zero è valido
quando il successivo cresce. Se entrambi mancano/non avanzano (CSV), usa la
cadenza UI preesistente di **800 ms**, etichettata come ordine, senza attribuire
una durata alla cattura. Non usa `received_at_ms`, che nel CSV è import time.
Velocità selezionabili 0,25/0,5/1/2/4/8×. Deadline monotone accumulate compensano
latenze di fetch; non vengono saltati publish per recuperare ritardo. Gap lunghi
non sono compressi; timer superiori al limite JS vengono attesi a blocchi.
Cambio velocità ferma il replay; cambio selezione/vista invalida anche le
risposte pendenti della selezione precedente.

Polling **500 ms**, TTL API/frontend **1.500 ms**, invariati rispetto al firmware
nominale 2 Hz; nessuna isteresi aggiuntiva. Il banner invecchia anche durante
fetch pendenti. Offline al primo tick oltre TTL; recovery quando arriva uno
snapshot API online. Il clock controllato verifica offline a 2.000 ms per un
campione di età zero a t=0 e recovery al completamento della risposta (80 ms
nella fixture). Rete, event loop e background browser possono aggiungere ritardo:
nessuna nuova garanzia fisica è dedotta dalle simulazioni.

Tile offline non rimuovono il percorso. Nessun GPS evita il loader Leaflet;
CDN esauriti non vengono ritentati a ogni poll, ma con Aggiorna archivio.
Budget e limiti misurati: report.

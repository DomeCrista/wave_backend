# ADR-0078 — Gruppi visivi e mappe statiche nelle tile Driving

Data:2026-11-01, Europe/Rome. Richiesta utente successiva all'analisi del boot
5610089203940034485: semplificare tile CoolAdmin, punto evento su mappa fissa,
accorpare rilevazioni vicine conservandone la consultazione.

Il componente condiviso Live/storico raggruppa esclusivamente gli eventi
caricati, con stessa identità dispositivo/boot/sessione e stesse associazioni
viaggio. Tempi monotoni confrontati con BigInt: gap massimo3s, durata massima
gruppo12s. Quando sono disponibili più posizioni valide, tutte le coppie devono
restare entro100m. Senza GPS la prossimità è solo temporale ed è dichiarata.
Questi sono parametri di presentazione, non soglie fisiche del detector.

Il gruppo è una sequenza espandibile, disattivabile tramite switch. Non modifica
eventi, episodi analitici, score, conteggi o confini del DB. La paginazione può
separare gruppi potenziali; il numero mostrato è riferito agli eventi caricati,
senza pretendere completezza dell'intero viaggio. Le identità originali restano
selezionabili per evidenze, timeline, marker e replay.

La tile mostra tipo in italiano, tempo/durata, fino a due misure pertinenti e
un badge qualità. Il gruppo mostra le misure di una rilevazione identificata,
senza creare picchi o velocità sintetici. Qualità e motivi tecnici restano in
un dettaglio espandibile. Weighted RPM non è presentato come RPM istantaneo.

La mini mappa è un ritaglio raster fisso zoom15 del provider OSM già usato
dalla mappa principale, con immagini lazy e attribuzione/link OSM visibili.
Niente WebGL aggiuntivo, controlli, trascinamento, zoom o intercettazione dello
scroll. Il punto usa soltanto location associata dal backend a GNSS osservato.
Per un gruppo usa la posizione della rilevazione riassunta, oppure un'altra
rilevazione realmente localizzata, con ID esplicito; nessun centroide inventato.
Senza GPS: Posizione non disponibile. Errore tile provider: Cartografia non
disponibile. Le mappe principali Live/replay restano operative e indipendenti.

CoolAdmin resta base obbligatoria: m-card, bottoni, switch Bootstrap, spinner
e icone del catalogo esistente. Nessuna nuova libreria, icona o API introdotta.
Implementazione e verifiche in GUI-024.

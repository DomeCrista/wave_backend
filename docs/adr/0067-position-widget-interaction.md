# ADR-0067 — Interazione e stato del widget posizione

Data: 2026-10-09. Stato: accettata. Richiesta utente: tutte le proposte
per il widget posizione, implementate in sequenza in GUI-015.

## Decisione

La mappa conserva CoolAdmin, OSM/MapLibre e il percorso di ADR-0058.
Segui e Percorso selezionano camera automatica; i gesti utente sospendono
la camera, senza sospendere ricezione, geometria o marker. Centra sposta
la vista una volta; Riprendi inseguimento riattiva la navigazione.
Movimenti programmatici non sospendono la camera. Il cambio trip/dispositivo
azzera l'esplorazione libera. Gli eventi di movimento con originalEvent
e l'evento wheel coprono i gesti, come da [API MapLibre](https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/MapEventType/).

La vista 2D segue con nord in alto e inclinazione zero; 3D conserva la
camera a60° e gli edifici di ADR-0057. Panoramica sempre dall'alto;
la selezione 2D/3D resta in memoria durante il ciclo della mappa, senza
introdurre nuove preferenze persistenti. Il fallback è sempre schema GPS2D.

Il badge distingue fix attuale valido/fresco, fix assente e ultima posizione
stale/offline. L'età si riferisce alla ricezione dell'ultima posizione valida,
usando età monotona del publish e differenza fra timestamp di ricezione;
senza timestamp si usa il tempo monotono dalla lettura valida disponibile.
Un nuovo publish senza fix non ringiovanisce la posizione precedente.
Timestamp ignoti restano —; non si dichiara l'età di acquisizione GNSS.

Legenda e stato sono separati. Partenza e ultimo punto sono etichettati;
il marker direzionale usa un'icona Font Awesome già inclusa in CoolAdmin.
Verde e gradiente rosso mantengono dati ricevuti e interpolazione distinti.

Schermo intero usa l'API nativa ove disponibile, con pannello espanso
nel viewport come fallback. Focus confinato, sfondo inert preservato,
Escape/pulsante ripristinano focus e scroll; disposal chiude la vista.
ResizeObserver ridimensiona MapLibre senza forzare la camera esplorata.

## Conseguenze

Solo sorgenti frontend, rigenerazione tramite build ufficiale e test
proporzionati. Nessuna modifica a firmware, backend, DBC, DB o servizi.
Le icone sono centralizzate nella matrice locale. Il guasto cartografico
mantiene badge, legenda e pannello espanso utilizzabili.

## Seguito GUI-016 — overlay (2026-10-09)

Su richiesta utente, i controlli diventano overlay nei quattro angoli:
2D/3D alto-sinistra, fullscreen alto-destra, Segui basso-sinistra e
Centra a sola icona basso-destra. Percorso resta sopra Segui.
I controlli inferiori lasciano spazio alle attribuzioni cartografiche.
Nome accessibile e titolo accompagnano i pulsanti a sola icona.

Un contenitore relativo separa canvas/schema GPS e toolbar: MapLibre e
fallback possono sostituire i propri nodi senza cancellare gli overlay.
La superficie toolbar non intercetta gesti; i singoli controlli restano
interattivi. Fullscreen espande lo stesso contenitore della mappa.
Solo HTML/SCSS sorgenti e rigenerazione ufficiale, camera/dati invariati.

## Seguito GUI-017 — fondo mappa (2026-10-09)

Su nuova richiesta utente, Segui è centrato in basso; Percorso e Centra
occupano gli angoli inferiori sulla stessa linea. Riga descrittiva estesa
sotto la mappa solo per screen reader, con badge/età GPS visibili conservati.

Crediti cartografici conservati ma compatti dietro il pulsante informativo.
Si usa [AttributionControl compact della versione5.6.0](https://github.com/maplibre/maplibre-gl-js/blob/v5.6.0/src/ui/control/attribution_control.ts),
chiudendo il details iniziale dopo load, senza accedere a proprietà private
del controller. Link OSM/OpenFreeMap e controllo apribile restano presenti.
Lo stile summary44px della shell è limitato a24px nel controllo cartografico,
con background non ripetuto, evitando il doppio simbolo nello screenshot.
Nessuna attribuzione cancellata; pulsanti inferiori lasciano spazio al
controllo compatto. Fonte/work item: GUI-017.

## Seguito GUI-018 — switch unico (2026-10-09)

Su richiesta utente, il centro inferiore ospita un solo form-switch Bootstrap
incluso in CoolAdmin (`switch.html`): ON Segui, OFF Percorso. Rimossa l'azione
Percorso separata. Checkbox nativo role switch con nome accessibile stabile;
checked sincronizzato dal modello, senza generare eventi di cambio durante
il render. Gesti utente spengono il follow conservando esplorazione libera;
ON riprende esplicitamente, OFF scelto dall'utente seleziona panoramica.
Centra conserva il comportamento singolo ed è sotto Fullscreen nella stessa
colonna destra, gap8px. Focus nel pannello espanso include il nuovo input.
Icone, dati, ricostruzione e lifecycle conservati.

## Seguito GUI-019 — toggle alto-centro a icone (2026-10-09)

Su richiesta utente, switch in alto al centro con sole icone CoolAdmin
map.route/map.follow. Nome accessibile e tooltip conservati; ON/OFF e
Centra sotto Fullscreen invariati. Sotto576px il selettore2D/3D resta testuale
ma perde l'icona decorativa e usa larghezza48px, lasciando spazio al toggle
centrato senza sovrapposizioni. Modifiche soltanto HTML/SCSS e build ufficiale.

## Seguito GUI-020 — attesa posizione (2026-10-09)

Senza posizione live, ultima posizione valida o punto storico, mostrare
lo spinner `btn-spinner` già incluso in CoolAdmin e un messaggio di attesa
GPS centrato sotto i comandi. L'overlay è separato dalla superficie della
mappa e scompare quando esiste un punto valido, anche storico. La perdita
del fix conserva la mappa e non riattiva il loading se è disponibile
un'ultima posizione. Nessun timeout demo o coordinata sostitutiva.
Lo stile reduced motion già applicato alla shell interrompe l'animazione.

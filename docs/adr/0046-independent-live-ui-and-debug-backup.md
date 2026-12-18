# ADR-0046 — Live indipendente, backup e presentazione dei dati

Data: 2026-10-04. Stato: accettata nell'avvio autorizzato WI-072.

Aggiornamento 2026-10-05: la direzione grafica custom/mockup è sostituita
da [ADR-0049](0049-cooladmin-gui-foundation.md), CoolAdmin come base GUI.
Il testo seguente conserva la decisione storica. Restano validi isolamento
Debug/Backup, regole dati e requisiti cartografici; il pannello corrente
segue ADR-0048, senza ripristinare il twin. Nuovo piano GUI,
implementazione non ancora autorizzata.

## Contesto

Rifacimento della sola sezione Live secondo mockup approvato, con firmware,
conversioni e protobuf invariati. Il frontend corrente deve restare funzionante
come Debug/Backup. Il catalogo e le API esistenti coprono i dati necessari.

## Decisione

Live nuovo a `/` e `/live`, legacy a `/debug` e `/debug/`. `index.html`,
`app.js` e `app.css` preservati byte-identici. Solo routing statiche aggiunto;
modello/controller/twin/mappa e CSS nuovi isolati, senza framework/build npm.
I contenuti delle altre due sezioni non definiti restano slot disabilitati.

Il mockup in docs/design è base visiva, non specifica di valori/nome segnali.
Twin SVG locale animabile illustrativo di Peugeot208GT grigia, due viste
guida/frontale dall'alto, ruote e uscita corsia; non modello fotorealistico
o ricostruzione della dinamica reale. Fari rinviati. Porte/ancoraggi senza
mapping verificato restano sconosciuti e non animati come stati confermati.
Gli episodi Trip38 sono regressioni per departure valido indipendente da
STATUS4 fuori range: nessuna promozione della qualità o correzione DBC.

Interpolazione numeri solo tra valori continui validi dello stesso contesto,
500ms smoothstep; discreti/enum non interpolati fisicamente. Reset su device,
boot, sequenze mancanti/pause>5s; preferenza reduced-motion rispettata.
Campioni grafico reali, tempo di ricezione esplicito, gap preservati.
Finestre:120 publish grafico,180 schede segnali per pagina, catalogo completo
ricercabile/paginato; riuso DOM sui poll duplicati e stato dettagli/focus.

Freschezza:online1500ms,DBC2000ms fallback,mobile15000ms. Età monotone;
due anchor mobile BigInt per osservazioni indipendenti secondo ADR0043/44.
BootID stringa opaca; valori mancanti distinti da0. Diagnostica preserva
valori enum/invalidi con qualità esplicita, senza attivarne spie fisiche.

Mappa MapLibreGL5.6.0 caricata lazy da UNPKG, tile raster OSM con attribuzione;
camera pitch60/bearing GPS, prospettiva senza inventare edifici o terreno3D.
API track paginata1000, tutte le pagine caricate serialmente/incrementalmente.
Geometria renderizzata<=2000 vertici, estremi/gap conservati; omissione segmenti
esplicita se necessari al bound. Snapshot no-fix/seq gap/pause>5s interrompono
linea e animazioni. Offline+ultima velocità valida0 produce overview dei dati
ricevuti, non fine trip persistita; riconnessione stessa identità riprende.
CDN/tile/WebGL indisponibili: schema GPS2D dichiarato, non cartografia fittizia.

Fonti cartografiche primarie:
[camera inclinata](https://maplibre.org/maplibre-gl-js/docs/examples/set-perspective/),
[raster OSM](https://maplibre.org/maplibre-gl-js/docs/examples/map-tiles/).

## Conseguenze e verifica

Nuovo Live utilizzabile senza npm/toolchain firmware, legacy verificabile
separatamente. CDN/tile richiedono Internet; dati e fallback restano locali.
Non si contatta broker, riavvia servizio o modifica DB reale per verificare.
Test Node, API su DB temporanei e browser offline in WI-079 distinguono
fixture/cartografia mock da evidenza veicolo; validazione fisica separata.

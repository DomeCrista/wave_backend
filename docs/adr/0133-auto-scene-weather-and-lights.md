# ADR-0133 — Meteo e luci realistiche nella scena 3D della scheda Auto

Data: 2026-11-17. Stato: accettato (richiesta dell'utente: luci «reali, dinamiche e volumetriche» per frecce, stop, anabbaglianti e abbaglianti; ambiente che cambia con il meteo dell'ultima posizione nota; scelte: garage con il gradiente trasformato dal meteo, luci reali più anteprima manuale). Lavoro: WI-147, GUI-064.

## Contesto
La scheda Auto di Next (desktop e telefono) mostra la 208 in un «garage» stilizzato sopra il gradiente del login (GUI-063); la scena era ferma per non consumare sul telefono. Le luci della 208 erano materiali emissivi e coni semitrasparenti; il meteo esisteva solo per l'assistente (ADR-0110, previsione della zona di arrivo).

## Decisione
- **Meteo dal backend**: `GET /api/app/weather` usa Open-Meteo (`backend/weather.py`, stesso modulo e stesso interruttore `WAVECAR_WEATHER` dell'assistente) sull'ultima posizione del viaggio più recente; cache 15 min per zona di ~1 km. Il browser non chiama servizi esterni e non conosce coordinate non arrotondate.
- **Modulo separato** `gui/wave/src/car-atmos.js`, creato solo quando una pagina chiama `weather()` (oggi la scheda Auto): le altre scene 3D (Live classica, viaggi, manutenzione) non cambiano costo.
- **Luci**: fasci volumetrici calcolati per pixel (ray marching dentro il cono, taglio asimmetrico dell'anabbagliante, diffusione in avanti) con densità che cresce con nebbia, pioggia e neve; la luce a terra e sulla pioggia è calcolata dalle stesse 14 sorgenti della 208 (nessuna luce three.js in più: il costo resta indipendente dal numero di materiali). Frecce a 85 lampi/min con fronti da LED.
- **Pozzanghere**: riflesso planare vero (seconda passata con camera speculare a metà risoluzione) solo con asfalto bagnato.
- **Nuvole** fuori dal WebGL: strato HTML sotto la scritta di stato (canvas generato una volta, spostato in CSS), così la scritta resta leggibile e le nuvole non costano fotogrammi.
- **Gocce sul vetro**: simulazione in JS (al massimo 70) e quadrati che rifrangono una copia del fotogramma.
- **Ciclo di disegno**: frecce e meteo tengono vivo `requestAnimationFrame` ma si ridisegna solo al passo del meteo (60 fps desktop, 30 telefono) o quando la freccia cambia livello; fuori schermo si ferma. «Riduci movimento»: tutto fermo ma visibile.
- **Anteprima**: menu sulla scheda per accendere luci e scegliere un cielo; resta nella pagina, l'anteprima accende e non spegne mai una luce reale; all'auto non arriva nulla (CAN passivo).

## Alternative scartate
- **Luci three.js vere (SpotLight)** per ogni fanale: 10+ luci ricompilano tutti i materiali fisici e costano su ogni pixel della carrozzeria; il pavimento del garage non è illuminato.
- **Nuvole volumetriche in WebGL**: costose e coprirebbero la scritta di stato, che sta sotto il canvas.
- **Meteo chiamato dal browser**: esporrebbe la posizione al servizio esterno e duplicherebbe cache e gestione degli errori.

## Conseguenze
- Con pioggia o luci accese la scheda disegna di continuo mentre è visibile (misurato 6–8 ms a fotogramma sulla GPU di sviluppo); **[V]** consumo su telefoni reali.
- Il lampeggio delle frecce cambia anche nelle altre scene (stessa frequenza reale, niente `setInterval`).

## Aggiornamento 2026-11-28 (WI-157)
Stesse regole per il meteo di un viaggio passato (`/api/app/weather?trip&at`, `Weather.at`):
- **Privacy**: il client manda solo viaggio e istante, mai coordinate; il backend usa l'ultima posizione del viaggio arrotondata a ~1 km (un'area per viaggio **[D]**) e la risposta ne riporta 2 decimali.
- **Fonte**: Open-Meteo senza chiave; ore fino a 85 giorni fa dall'API forecast, più vecchie dall'archivio `archive-api.open-meteo.com`. Cache per area e ora (30 giorni per ore di oltre 2 giorni fa, 3 ore per le recenti **[D]**); nessun dato nel futuro.
- `WAVECAR_WEATHER=0` spegne anche questo; errori o servizio muto = `weather:null`, la scena resta serena.

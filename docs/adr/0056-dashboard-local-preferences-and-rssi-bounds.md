# ADR-0056 — Preferenze locali dashboard e limiti RSSI

Data: 2026-10-05. Stato: accepted. Ambito: GUI-010, richiesta utente.

La finestra dei grafici è configurabile: default30, opzioni30/60/120/300,
custom10..600. Il buffer contiene al massimo600 publish, distinto dalla
finestra visualizzata; avanzamento a ogni publish, reset per contesto come
prima. Non sono intervalli temporali in secondi.

L'utente sceglie, rimuove e riordina fino a20 widget da misure semantiche
e catalogo DBC, con ripristino dei sette widget iniziali. Preferenze
versionate in localStorage `wave.dashboard.v1`: finestra e identificatori
ordinati, senza telemetria. Si applicano al browser/origin, condivise tra
dispositivi osservati; nessun account o salvataggio backend. Valori fuori
limite, chiavi invalide e duplicati vengono filtrati. Storage bloccato:
configurazione in memoria e messaggio esplicito. Enum/flag non interpolati.

I limiti RSSI AT_MOST/AT_LEAST sono campioni disponibili alla soglia ricevuta,
con relazione ≤/≥ mantenuta nel testo, tooltip e tabella; non si convertono
in una misura esatta. Resta il controllo TTL del modem. Questa decisione
supera il filtro EXACT di GUI-008, responsabile della serie vuota quando
il modem riporta ≥−51 dBm. Nessuna soglia o formula del modem cambia.

Le sole mini-serie mantengono ricostruzione visiva e gradienti di ADR-0055.
Campioni originali, qualità e gap del grafico principale rimangono distinti
dalla curva ricostruita. Le istanze nascoste/rimosse vengono rilasciate.
Il modulo è incluso nell'asset Chart.js WAVE già autorizzato: nessuna nuova
route, dipendenza, icona o modifica operativa del backend.

Work item GUI-010.

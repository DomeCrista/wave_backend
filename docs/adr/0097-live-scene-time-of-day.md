# ADR-0097 — Ora del giorno e qualità della scena 3D

Data: 2026-11-06. Stato: accettato. Richiesta esplicita dell'utente.

## Decisione

- **Sole calcolato, non fasce orarie**: `solarPosition` (formule NOAA a bassa precisione) da orologio del browser, data e GPS, così alba e tramonto seguono stagione e luogo. Senza fix: latitudine 42° e longitudine del fuso orario standard del browser.
- **Una sola tabella** (`SKY_KEYS`) lega altezza del sole a sole, cielo, riflessi, asfalto, linee e fari, interpolando sempre: non esistono scatti tra fasi. Il nome mostrato (`dayPhase`) è solo un'etichetta.
- **Riflessi** da una piccola scena rigenerata (CubeCamera + PMREM) solo quando il sole si è spostato di oltre 1°, perché è costosa.
- **Ombra reale** con shadow map aggiornata solo se sole o porte si muovono; il modello non viene ridisegnato nella mappa a ogni fotogramma.
- **Menu nella scena** con scelta manuale dell'ora (aggiunta per poter vedere la notte di giorno), risoluzione, luci/riflessi, ombre, texture asfalto. Scelte in `localStorage`: se manca valgono i predefiniti.
- **Zoom** con pulsanti e tasti + e −, tra 0,6x e 2,6x.

## Conseguenze

- Direzione reale dell'auto non usata: il nord della scena è sempre davanti all'auto, quindi l'ombra non ruota con le curve.
- L'ora è quella del browser, non dell'ESP. Nuvole e meteo non sono rappresentati.
- «Texture» riguarda l'asfalto generato: il modello non ha texture di immagine.

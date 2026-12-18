# ADR-0053 — Adapter Live Chart.js e ciclo della pagina

Data: 2026-10-05. Stato: accettata in GUI-004. Integra ADR-0048/0051/0052.

## Decisione

Usare Chart.js 4.5.1 già incluso in CoolAdmin, copiato dalla baseline nella
pipeline WAVE. Adapter sorgente `gui/wave/src/chart.js`, output generato;
nessun dataset demo. Asse lineare sul tempo di ricezione, ultimi 120 publish,
misure fresche valide al publish e precisione originale. Zero è un campione;
assenza, fuori intervallo e età CAN >=2s sono null. Un gap di sequenza
inserisce una separazione null prima del campione seguente, `spanGaps:false`.
Massimo 240 punti con separatori; nessuna interpolazione o curva sintetica.
Tabella accessibile bounded agli stessi 120 publish, con qualità e gap.

Riutilizzare un'istanza Chart.js con aggiornamento `none`; distruggerla su
pagehide e ricrearla su pageshow. Il controller cancella le richieste e
incrementa la generazione, ricrea la mappa con lo stesso motore, conservando
history, selezione e snapshot. L'età non riparte da zero al ritorno.

Non adottare snapshot di un altro dispositivo, sequenze inferiori della
sessione corrente, trip inferiori o contesti appena ritirati. Conservare
un set bounded di 32 contesti ritirati, svuotato al reset esplicito del
dispositivo; le risposte asincrone sono inoltre protette dalla generazione.
I mapping CAN, uint64, formule, freschezze e baseline rimangono esistenti.

## Conseguenze e verifica

Il controller alimenta catalogo/card e diagnostica con classi CoolAdmin;
raw CAN distingue stato osservazione, DLC e HEX in colonne separate.
Nessuna API aggiunta e nessun cambio di motore cartografico.
Report: test adapter/controller,
Chart.js reale in Edge, lifecycle simulato, asset API e Debug/Backup.
Gli stati di caricamento e toast completi rimangono GUI-005.

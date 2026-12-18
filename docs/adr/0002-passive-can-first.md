# ADR-0002 — CAN passivo come prima modalità

Stato: accettato  
Data: 2026-09-25

## Decisione

La prima versione acquisisce esclusivamente frame CAN già presenti sul bus e configura il controller in listen-only. Richieste OBD, ISO-TP e qualunque trasmissione CAN sono fuori scope finché un ADR successivo non le autorizza.

## Motivo

L'obiettivo iniziale è verificare acquisizione e DBC senza introdurre traffico o comportamento attivo sul veicolo.

## Conseguenze

- il fallback OBD passivo della baseline non è considerato una sorgente garantita;
- i test iniziali devono misurare ricezione, perdita e qualità dei frame;
- un futuro componente diagnostico dovrà essere separato dal ricevitore passivo.

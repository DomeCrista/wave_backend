# ADR-0001 — Rifondazione incrementale

Stato: accettato  
Data: 2026-09-25

## Decisione

La nuova architettura verrà costruita incrementalmente mantenendo nel repository la baseline corrente, il DBC, il corpus CAN e i test. Nessuna cancellazione o migrazione massiva avverrà prima che il componente sostitutivo abbia test e criteri di accettazione.

## Motivo

DBC e catture reali sono asset utili; una riscrittura distruttiva eliminerebbe il confronto con il comportamento precedente e renderebbe più difficile attribuire regressioni.

## Conseguenze

- i nuovi componenti possono convivere temporaneamente con quelli legacy;
- ogni sostituzione deve indicare esplicitamente cosa rende obsoleto;
- il codice legacy non è una fonte autorevole quando contraddice DBC o ADR.

# ADR-0005 — Store dello stato veicolo con qualità esplicita

Stato: accettato

Data: 2026-09-25

## Contesto

Il modello legacy separava valori e timestamp in array indicizzati implicitamente e rappresentava la validità soltanto al momento della pubblicazione. Zero, mai osservato, stale e fuori range non erano distinguibili nel modello dati.

## Decisione

- i segnali selezionati sono conservati in `VehicleStateStore` come valore, qualità, sorgente e tempo di osservazione;
- le qualità sono `not_observed`, `valid`, `stale` e `out_of_range`;
- una batch di aggiornamenti proveniente dallo stesso frame incrementa una sola generazione;
- lo snapshot applica la freschezza senza mutare l'ultimo campione memorizzato;
- sul firmware, `g_vehicle_mutex` è l'unico confine di sincronizzazione per store semantico, stato legacy e GPS;
- l'adapter legacy converte temporaneamente lo snapshot nei cinque campi e bit previsti dal Protobuf corrente.

## Conseguenze

- zero è un campione valido e non è più usato come sentinella;
- un valore fuori range è osservabile senza essere pubblicato come valido;
- gli snapshot già acquisiti non cambiano quando arriva una nuova generazione;
- il formato Protobuf resta compatibile durante WI-005, ma continua a perdere la parte frazionaria degli RPM;
- array PID e registro DBC completo restano temporaneamente presenti soltanto per consumer legacy non ancora migrati.

# ADR-0015 — Cadenza telemetrica e campi di integrità CAN

Stato: accettato

Data: 2026-10-02

## Contesto

Lo snapshot v3 veniva pubblicato nominalmente a 1 Hz e ogni publish interrogava
anche il GNSS sulla stessa UART usata da MQTT. Checksum e contatori CAN venivano
inoltre materializzati come normali serie temporali, pur essendo già conservati
nei byte del frame raw.

## Decisione

- il firmware usa una cadenza MQTT nominale start-to-start di 500 ms (2 Hz);
- il polling GNSS resta indipendente e limitato a 1 Hz;
- il task CAN svuota il controller prima di aggiornare lo snapshot condiviso,
  accoda soltanto i 20 ID selezionati e il fallback OBD passivo, e mantiene i
  contatori di overflow/errori;
- checksum, CRC e contatori di processo non diventano misure DBC persistite né
  voci della dashboard;
- l'envelope raw resta integro: i bit tecnici non vengono cancellati o azzerati.

## Conseguenze

- la dashboard può ricevere due snapshot al secondo senza interrogare il GNSS
  due volte al secondo;
- lo storage time-series non cresce per valori di integrità privi di utilità
  applicativa, ma l'evidenza raw resta rielaborabile;
- 2 Hz migliora la freschezza dello snapshot, non equivale a registrare ogni
  frame CAN; la prova su veicolo deve controllare `controller_overflows` e
  `queue_dropped` e validare la stabilità del modem.

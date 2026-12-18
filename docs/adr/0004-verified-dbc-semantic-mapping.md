# ADR-0004 — Mapping semantico DBC verificato

Stato: accettato

Data: 2026-09-25

## Contesto

Il firmware legacy ricalcolava manualmente segnali già decodificati dal DBC e assegnava alcuni valori a campi semanticamente incompatibili. Il corpus disponibile non contiene tutti i CAN ID necessari per confermare temperature, velocità ECU diretta e alcuni segnali pedale.

## Decisione

- il DBC resta l'unica fonte di scala, offset, unità e range;
- il mapping semantico contiene soltanto identità del segnale, destinazione e stato di verifica;
- possono aggiornare `VehicleState` soltanto segnali `verified` osservati nel corpus e confrontati con un decoder indipendente;
- la prima versione abilita RPM, farfalla, marcia, pedale acceleratore e velocità ruota anteriore sinistra come proxy provvisorio della velocità veicolo;
- zero è valido; valori fuori dal range DBC non aggiornano lo stato semantico;
- coppia motore, frizione, stato freno e soglia carburante non vengono adattati a campi incompatibili;
- i segnali assenti dal corpus restano disabilitati fino a una cattura che consenta test e verifica.

## Conseguenze

- alcuni campi legacy restano non validi anziché contenere valori plausibili ma inventati;
- la velocità veicolo corrente è esplicitamente un proxy e dovrà essere sostituita da `P060_vECU` quando osservato e verificato;
- aggiungere un mapping richiede aggiornare il catalogo, rigenerare l'header e fornire evidenza nel replay;
- la validazione on-vehicle resta necessaria per promuovere la verifica da decoder a verifica fisica.

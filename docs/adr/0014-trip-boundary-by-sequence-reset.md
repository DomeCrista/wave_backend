# ADR-0014 — Confine trip al reset della sequenza

Stato: accettato

Data: 2026-10-02

## Contesto

Il backend deduplicava i messaggi per dispositivo, boot ID e sequence number. Un reset di sequence number senza cambio di boot ID veniva quindi scartato come duplicato e non poteva essere consultato come nuova registrazione.

## Decisione

- un messaggio con `sequence_number = 0` apre un nuovo trip quando la sequence precedente dello stesso dispositivo era avanzata;
- un payload identico già ricevuto con sequence zero resta un duplicato e non apre un trip;
- un cambio di `boot_id` apre un nuovo trip anche se la sequence non è avanzata;
- il numero trip è monotono per dispositivo e distingue anche più boot;
- le API espongono trip e publish in modo bounded, mantenendo sequence number e boot ID originali.

## Conseguenze

- la chiave di inserimento include dispositivo, boot, trip e sequence; un payload identico dello stesso dispositivo/boot/sequence è riconosciuto come replay;
- la segmentazione presuppone che i publish arrivino in ordine e che il reset sia rappresentato da sequence zero;
- se un retry e un nuovo publish di trip hanno payload, sequence e boot identici, il backend non può distinguerli senza un identificatore di trip nel contratto;
- non vengono inferiti viaggi da accensione, movimento o GPS.

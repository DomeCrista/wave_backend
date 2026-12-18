# ADR-0007 — Orchestrazione di rete a stati e GNSS opzionale

Stato: accettato

Data: 2026-09-26

## Contesto

Il task di rete conteneva cicli di retry interni per modem, fix GNSS, registrazione LTE e MQTT. Un GNSS senza fix impediva quindi ogni pubblicazione, mentre i tempi di recovery non erano modellati né testabili.

## Decisione

- `NetworkTask` resta l'unico proprietario della UART modem;
- l'orchestrazione usa azioni esplicite: modem, GNSS, registrazione, PDP, MQTT e publish;
- ogni iterazione esegue un solo tentativo limitato nel tempo;
- gli errori applicano backoff esponenziale limitato a 30 secondi;
- un errore di publish riparte dalla connessione MQTT;
- l'avvio GNSS viene tentato, ma successo e fix non sono prerequisiti per LTE/MQTT;
- la logica di transizione è un componente C++ puro separato dall'hardware.

## Conseguenze

- assenza di fix o indisponibilità temporanea della rete non ferma il task CAN;
- i timeout dei singoli comandi AT restano sincroni ma sono limitati;
- parsing UTC, identità di produzione e sicurezza MQTT richiedono work item separati.

# ADR-0120 — Preferiti dei viaggi nel database

Data: 2026-11-13. Stato: accettato (richiesta dell'utente, debito F6 di `KNOWN_ISSUES`).

## Contesto

La stella dello Storico viaggi salvava i preferiti solo in `localStorage`: telefono e PC avevano elenchi diversi e svuotare i dati del browser li perdeva. Il filtro «Solo preferiti» passava tutti gli id nell'indirizzo (`favorite_ids`).

## Decisione

- Tabella additiva `trip_favorites(trip_id PK → physical_trips, created_at_ms)`, creata anche sui database esistenti (`user_version` invariato). Un solo elenco per tutto il sito: l'accesso è già di una persona sola (Basic Auth del proxy).
- `GET /driving/trip-favorites` → `{ids}`; `POST /driving/trip-favorites` con `{add:[ids], remove:[ids]}` (al massimo 500 per lista, interi positivi) → `{ids, ignored}`; gli id sconosciuti si ignorano, le ripetizioni non sono un errore.
- `GET /driving/trips`: ogni voce ha `favorite`; nuovo filtro `favorites=true|false` letto dal database. Il parametro `favorite_ids` resta valido.
- **Migrazione dal browser**: all'apertura dello Storico la GUI invia **una volta** gli id trovati in `localStorage` e solo dopo la risposta positiva li cancella; se l'invio fallisce la copia locale resta per la visita successiva.

## Conseguenze

I preferiti sono uguali su ogni dispositivo e sopravvivono alla pulizia del browser; fanno parte del database, quindi dei backup. Un viaggio unito a un altro (`merge`) non trasferisce la stella al viaggio di destinazione. La stella richiede la rete: senza risposta del backend l'azione mostra l'errore e non cambia nulla.

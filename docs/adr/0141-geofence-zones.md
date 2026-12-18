# ADR-0141 — Zone (geofence): avvisi di arrivo e partenza

Data: 2026-11-25. Stato: accettato (richiesta dell'utente: «poi voglio implementare il geofence», «stacca branch da develop per implementare le due cose»). Lavoro: WI-150.

## Contesto
L'ESP manda la posizione circa una volta al secondo, **solo con l'auto accesa**: da parcheggiata non c'è posizione e nessun passaggio si può vedere (un'auto spostata o trainata a quadro spento non si nota finché non si riaccende). Le notifiche esistenti sono regole su valori (WI-128) ed eventi di sistema (WI-131).

## Decisione
- **Zona = cerchio** (centro, raggio 100 m–20 km, nome, avviso all'arrivo, alla partenza, attiva): tabella `geofences`, al massimo 50. Sotto i 100 m un fix al secondo a velocità da tangenziale può saltare la zona.
- **Valutazione a ogni messaggio accettato**, accanto alle regole di notifica (`service.ingest_hex_details`): zone e stato in memoria, scrittura solo quando lo stato cambia. Non solleva mai.
- **Fix attendibile**: valido, non scaduto, età ≤ 3 s, HDOP ≤ 5 quando c'è, non (0, 0). Lo stesso fix ripetuto in più messaggi conta una volta.
- **Un passaggio vale con due fix diversi di seguito**; per uscire bisogna superare il raggio più un margine (15 %, tra 30 e 150 m). Il GPS che balla sul bordo non manda notifiche.
- **La prima volta lo stato si registra in silenzio**: zona nuova, spostata, ridimensionata o riattivata, primo dato dopo l'aggiornamento. Non è una notizia.
- **Stato persistente** (`geofence_state`): la partenza da casa si vede anche il mattino dopo, a ESP o backend riavviati. Alla partenza si dice quanto l'auto è rimasta nella zona, se l'arrivo era stato visto.
- **Notifiche dagli eventi di sistema** (`geofence_enter`, `geofence_exit`): sito, Telegram (topic «viaggi») e telefono con gli interruttori esistenti; dedup sull'id del passaggio. Ogni passaggio resta in `geofence_events` (ultimi 1000), anche se la notifica è spenta.
- **Interfaccia**: scheda «Zone» in Notifiche (sito e app), con mappa, editor (tocco per il centro, cursore logaritmico per il raggio, «Dov'è l'auto»), stato attuale e ultimi passaggi.

## Conseguenze
- Nessuna protezione da parcheggiata: servirebbe un ESP sveglio a quadro spento (sleep con risvegli e consumo da misurare, WI-048), fuori da questo lavoro.
- Un arrivo a fine viaggio si vede se la zona copre il punto in cui il GPS è ancora valido prima dello spegnimento: in garage sotterranei il fix si perde prima, e serve un raggio più largo.
- Zone di più dispositivi: lo stato è per dispositivo; le zone sono di tutti.

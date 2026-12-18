# ADR-0076: Driving Events v2 su wire v1 compatibile

Accettata per implementazione software il2026-11-01 dalla richiesta end-to-end
dell'utente, successiva alle analisi architetturali. Dettagli in
`../development/driving-v2-implementation-2026-11-01.md`.

Conservare acquisizione passiva e QoS0. Estendere v1 con campi optional/additivi,
non introdurre uno schema incompatibile. Detector2 distingue nuove evidenze e
reason temporali; detector1 resta leggibile. Nessun Candidate promosso.

Feed con prima ricezione immutabile e changelog transazionale, polling incrementale,
tile condivise CoolAdmin. Migration7 solo additiva e runscorev2 separati da quelli
storici. Contratto normalizzato/unità prodotti dal backend; enum da Protobuf e
test di compatibilità/parità. Nessun numero pubblico prima della calibrazione.

Non adottati pesi/soglie score proposti da Gemini, aumento indiscriminato code,
SSE o una SPA: mancano calibrazione o necessità dimostrata. I limiti di acquisizione
e QoS0 restano visibili, senza promesse di consegna certa o rischio fisico validato.

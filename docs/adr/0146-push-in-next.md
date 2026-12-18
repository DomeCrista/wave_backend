# ADR-0146 — Notifiche push anche in Next

Data: 2026-11-29. Stato: accettato (richiesta dell'utente). Lavoro: WI-159, GUI-084. Supera, per le push, il «restano nella webapp classica» di ADR-0131.

## Contesto
Un'iscrizione push appartiene alla registrazione di un service worker (su iPhone anche a una webapp installata): solo `/app` le aveva, quindi il tocco apriva la vecchia interfaccia.

## Decisione
- Il service worker di Next riceve le push; da `/next…` ci si iscrive con quello.
- Il messaggio porta due destinazioni: `url` (webapp classica) e `next` (rotta di Next). Ogni service worker legge la sua.
- Un'iscrizione per browser: attivarne una toglie l'altra dove si può.
- La webapp classica resta com'è, come riserva.

## Alternative scartate
- Cambiare `url` in un indirizzo di Next: i service worker classici già installati aprirebbero pagine fuori dalla loro app.
- Spostare in automatico le iscrizioni: su iPhone è impossibile e il permesso si chiede solo dopo un tocco.

## Conseguenze
Chi usava `/app` deve attivare le notifiche dalla nuova app. Nessuna modifica allo schema.

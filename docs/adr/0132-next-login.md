# ADR-0132 — Accesso con utente e password per l'interfaccia Next

Data: 2026-11-17. Stato: accettato (richiesta dell'utente: «login con username e password e un tasto "ricordami"», «senza login le pagine devono restituire un errore 401 visuale», firmware invariato; poi «non voglio più fare il login con Basic Auth»). La schermata di login è quella dell'interfaccia Next; la sessione apre tutto il sito. Lavoro: WI-146.

## Contesto
Il sito pubblico era dietro la Basic Auth di Caddy (DEPLOYMENT §1); il backend non aveva utenti. L'interfaccia Next (ADR-0131) è la UI principale e deve avere un accesso vero, con profilo e «ricordami», e l'utente non vuole più la Basic Auth. Il firmware parla con il broker MQTT (porta 8883, fuori da Caddy; ed eventualmente con `POST /ingest*`) e non deve cambiare.

## Decisione
- **Utenti e sessioni nel database** (`backend/auth.py`, tabelle `auth_users`, `auth_sessions` create al primo avvio, senza toccare `user_version`). Password come hash **PBKDF2-SHA256** (stdlib, 600 000 iterazioni, sale casuale); il cookie porta un token casuale da 256 bit e il database ne conosce solo lo SHA-256.
- **Cookie** `wave_session`: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` quando il proxy dice https (`X-Forwarded-Proto`). **«Ricordami»** = cookie persistente e sessione di 30 giorni che scorre a ogni uso (rinnovo al massimo una volta l'ora); senza, cookie di sessione del browser e 12 ore di inattività. Al massimo 20 sessioni per utente.
- **Tutto il sito chiede la sessione** (`api.py`, `gate`): senza sessione valida le pagine (Next, UI classica, `/app`) rispondono **401** con una pagina visuale (`next-401.html`, pulsante «Accedi» che riporta alla pagina chiesta) e API e file rispondono 401 JSON. Liberi solo: `POST /ingest*` (firmware), `/health` (healthcheck di Docker), pagina di login (`/next/login`, `/next/app/login`) con i suoi tre file, manifest, service worker e icone `/gui/app/*` (nessun dato; il sistema può chiederli senza cookie). Le sessioni già controllate restano in memoria 30 s, così le richieste di tile e file non prendono il lock del database.
- **Basic Auth di Caddy tolta** dopo il deploy di questo codice (prima no: il sito resterebbe aperto).
- **API** `/api/auth/{login,logout,me,profile,password,sessions,sessions/revoke-others}`; scritture con controllo `Origin` = `Host`; 429 dopo 5 tentativi falliti per username o 20 per indirizzo (ultimo `X-Forwarded-For`, scritto da Caddy) in 15 minuti; pagina di login non incorniciabile (`X-Frame-Options: DENY`).
- **Utenti da riga di comando** (`python -m backend.auth --database … add-user|set-password|list`, password da stdin): nessuna credenziale nel repository né in variabili d'ambiente. Ruoli `admin` e `user` (per ora nessuna differenza di permessi).
- **Webapp offline**: il service worker cancella la pagina salvata quando il server risponde 401; all'avvio e al ritorno in primo piano la pagina chiede `/api/auth/me` e, se la sessione non vale più, toglie la copia e si ricarica sul 401. Lo stesso per `/app` (service worker classico). All'uscita si cancellano tutte le cache `wave-*`.

## Alternative scartate
- **Proteggere solo le pagine Next e tenere la Basic Auth per il resto** (prima versione di questo ADR): doppio login, che l'utente non vuole.
- **Solo Basic Auth**: niente profilo, niente uscita, niente «ricordami» controllabile; la webapp installata su iOS la gestisce male (ADR-0130).
- **JWT senza stato**: non si possono chiudere le sessioni (uscita, cambio password, «esci dagli altri»).
- **Utente iniziale da variabile d'ambiente**: metterebbe una password in un file di configurazione; la riga di comando la legge da stdin una volta sola.

## Conseguenze
- Senza almeno un utente creato con la riga di comando il sito resta inaccessibile (401).
- Chi usava le API con la Basic Auth (script, utente `WAVE_MACHINE_*` del proxy) riceve 401: serve una sessione (login con `POST /api/auth/login` e cookie).
- La UI classica non ha una schermata di login propria: dal suo 401 si passa al login di Next e si torna alla pagina.
- `make_handler(require_login=True)` per default; i test e i server di prova su dati finti passano `require_login=False`.
- Il cambio password chiude le altre sessioni dell'utente; `set-password` da riga di comando le chiude tutte.

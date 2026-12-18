# ADR-0066 - Disponibilita AT senza attesa fissa della UART

Aggiornamento 2026-10-10: utente osserva accensione modem in1-2s e richiede
guardia iniziale2s. NetworkTask usa2000ms solo al primo begin, superando
il valore3s della correzione WI-099. Retry/fencing e riaperture invariati;
collaudo a freddo del nuovo valore ancora necessario.

Stato: accettato, 2026-10-09; WI-098, richiesta esplicita utente.
Corretto da WI-099 dopo collaudo fallito: ripristinata guardia3s alla
prima apertura UART, rimossa solo dalle riaperture. Retry ERROR100ms valido.

## Contesto

NetworkTask attendeva3s dopo ogni begin UART. Il primo AT ERROR nel log
reale provocava riapertura con pausa500ms e altri3s, poi backoff FSM.
ModemLink usa gia AT con timeout2s per verificare disponibilita e un canale
con fencing. L'utente richiede di ridurre attese UART e retry iniziale,
conservando il ripristino PDP verificato.

## Decisione

begin UART non introduce attesa fissa. initialize verifica AT con timeout
esistente2s; se riesce passa subito ad ATE0/CMEE/CPIN/CEREG.
Solo dopo primo AT con ERROR definitivo consumato e canale sincronizzato,
effettuare un retry locale dopo100ms. Pausa con polling URC, yield ogni5ms
e heartbeat dell'adapter AtIo. Al massimo due AT per chiamata initialize.
Un errore in ATE0/CMEE/CPIN/CEREG non introduce retry locale AT.

Timeout/overflow/loss/desync non autorizzano il retry. Non cancellare
transazioni pendenti o loss. waitIdle interrompe la pausa su loss o input
incompleto; NetworkTask gestisce la recovery con il percorso preesistente.
ERROR persistente ritorna fallimento con diagnostica originale. Pausa500ms
fra UART end/begin mantenuta; eliminati solo i3s dopo begin.

Il retry locale non altera backoff FSM, trip identity, controllo SIM,
GNSS, PDP/ripristino autorizzato, MQTT o CAN passivo. Nessun nuovo comando
AT, pin, reset hardware o modifica backend.

## Limiti e verifica

Risparmio nominale3s se modem gia pronto. Un singolo ERROR seguito da OK
evita anche la riapertura e relativo backoff; il beneficio reale dipende
dalla disponibilita del modem. Nessuna garanzia sul tempo di registrazione,
connessione broker o fix GPS. A freddo il modem puo richiedere recovery
esistente se non risponde entro2s. Non abbreviare il timeout AT in questo task.
Test mock verificano disponibilita immediata, retry ed errori/loss/fencing;
build ESP32 e collaudo con nuovo log richiesti per il tempo effettivo.

## Correzione dopo evidenza hardware - WI-099

Build6ba9da92: primo AT senza guardia iniziale timeout2011ms, nessun
terminale osservato fino a50s, sync0. Il fencing impedisce nuovi comandi
e la riapertura UART non dimostra reset modem. Il beneficio ipotizzato
non e ottenuto: questo collaudo non supera l'avvio reale.

La decisione iniziale di eliminare ogni attesa dopo begin e quindi
superata: prima apertura del task con guardia3s, come buildd592291a che
ha completato PDP/MQTT; riapertura con pausa500ms end/begin e senza
ulteriori3s. Retry breve dopo ERROR definitivo conservato. Nessuna
concessione al fencing dei timeout, nessun nuovo comando o controllo pin.
Il caso senza risposta resta prudenzialmente bloccato se si ripresenta.
Questo cambio recupera il percorso di avvio gia funzionante, ma richiede
nuovo collaudo; nessuna promessa di risparmio3s al power-on.

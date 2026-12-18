# ADR-0123 — Pagina Sistema: campioni periodici, controlli di salute e avviso sul disco

Data: 2026-11-13. Stato: accettato (richiesta dell'utente, GUI-061).

## Contesto

Il sito mostrava lo stato dell'ESP e di MQTT solo nella Live e nelle notifiche; nessun posto diceva se il backend sta bene: quanto cresce il database (11 GB in locale), quanto disco resta, se la coda MQTT tiene il passo, se Telegram e l'assistente funzionano. Un disco pieno ferma l'ingestione senza avvisare.

## Decisione

- **`backend/system_status.py` (`SystemMonitor`)**: un thread legge ogni 60 secondi dimensione di database e WAL, spazio libero del disco dove sta il database, memoria del processo (Linux, `/proc`), carico, righe di `messages`, ultimo dato dei dispositivi, salute MQTT (coda, ritardo, contatori), code di Telegram. Una fonte che fallisce dà un valore vuoto, mai un errore; la sola scrittura è la tabella additiva **`system_samples`** (14 giorni, creata anche su DB esistenti, `user_version` invariato).
- **API di sola lettura**: `GET /api/system/status` (misure attuali, crescita e giorni alla saturazione dai campioni, controlli di salute, componenti, dispositivi, cartelle) e `GET /api/system/history?range=1h|24h|7d|14d` (serie a intervalli di 1 min, 15 min, 1 h, 3 h: messaggi al minuto, dimensioni, disco libero, memoria, coda e ritardo massimi, scarti, tempo collegato). Le velocità non attraversano un riavvio (contatori che ripartono) né un buco di campioni (monitor fermo oltre 5 minuti).
- **Controlli di salute** con livello `ok | info | warning | critical`: dati dall'auto (un'auto ferma è `info`, non un guasto), MQTT, coda, scarti, disco (avviso sotto il 15 %, problema sotto il 5 %, con la stima dei giorni alla saturazione), analisi dei viaggi, Telegram, assistente. Il livello complessivo è il peggiore tra `warning` e `critical`.
- **Nuovo evento `disk_low`** («Spazio su disco in esaurimento», soglia `free_percent`, default 10 %, 1..50): scatta se lo spazio libero resta sotto soglia per 5 minuti, con un messaggio quando rientra (stesso schema di MQTT e backend sovraccarico).
- **Pagina `/system`** a griglia personalizzabile (`WaveLayoutGrid`, layout nel browser): periodo, 8 card (stato complessivo, ultimo dato, messaggi salvati, database, spazio libero, coda, memoria, tempo acceso), 6 grafici, controlli di salute, componenti, dispositivi, cartelle. Nuovo ruolo di icona `nav.system`; voce «Sistema» nel menu sopra Debug / Backup.

## Conseguenze

Lo storico parte dal primo avvio con la nuova versione. Il campionatore è leggero (una riga al minuto, ~20 000 righe in 14 giorni). La memoria e il carico sono misurati solo su Linux (il container); altrove restano vuoti. Non c'è ancora un backup automatico: la pagina non ne mostra l'età finché non esiste.

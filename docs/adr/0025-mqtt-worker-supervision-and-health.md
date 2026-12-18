# ADR-0025 - Ingestione MQTT con worker e health osservabile

Stato: accettato

Data: 2026-10-03

## Contesto

WI-041/B02: la callback decodificava Protobuf e DBC due volte, scriveva SQLite
e stampava il report sul thread Paho. Errori DB o output potevano interrompere
la ricezione senza una diagnosi HTTP. La baseline su 100 envelope golden con
sequence distinte, DB temporaneo e output in memoria misura mediana 8,779 ms,
p95 9,749 ms, massimo 10,800 ms. Si adotta un budget locale p95 callback di
5 ms: il percorso precedente lo supera anche senza broker o console lenta.
Il budget verifica l'isolamento software; non garantisce tempi reali di rete.

## Decisione

- Una pipeline `IngestionService.ingest_hex_details` restituisce risultato,
  envelope e decodifica DBC. `ingest_hex` mantiene la risposta API JSON attuale;
  adapter e logger riusano gli oggetti e non decodificano nuovamente.
- Protobuf viene validato/decodificato una volta per chiamata. Una cache LRU
  sincronizzata mantiene 64 risultati DBC, solo per raw fino a 4096 byte.
  I replay recenti evitano la seconda decodifica DBC; dopo eviction la
  decodifica viene rifatta una volta. Non si memorizza l'esito duplicate:
  SQLite resta autorevole anche dopo delete, retry o rollback. DBC e policy
  sono stabili per istanza del servizio, senza hot reload. La cache non salva
  dati su disco e non elimina validazione, dedup o transazione storage.
- Callback MQTT: controlla topic e cap di 8192 byte, annota UTC di ricezione
  e tempo monotono, accoda senza attesa e misura tempo ultimo/massimo.
  Il cap serve a limitare memoria della coda; WI-043 armonizza i limiti del
  contratto per HTTP/MQTT e la validazione pre-parse comune.
- Un worker seriale persiste dalla coda FIFO di 64 elementi. Coda piena:
  scarta il nuovo arrivo, preserva gli elementi ammessi e incrementa
  `dropped_full`. Payload oversize e arrivi durante stop hanno contatori
  distinti. Nessun retry automatico di messaggi con errore DB, backlog
  persistente o promessa di consegna; trasporto corrente QoS 0.
- Un secondo worker gestisce i log con coda di 32 elementi: stampa lenta o
  guasta non attende nel thread MQTT o nel worker SQLite. Coda log piena:
  scarta il nuovo log e conta `log_dropped`. Default `summary`, opzioni
  `--mqtt-log off|summary|full`; full conserva il report italiano. Ogni
  record emesso viene troncato a 65536 caratteri; stato formatter limitato
  a 64 identita device/boot/trip. I duplicati non generano report.
- Errori di validazione incrementano rejected; eccezioni inattese di ingest
  (incluse SQLite/disco) incrementano storage_errors e salvano solo il tipo
  dell'errore. Il worker continua con il prossimo messaggio; un successo
  azzera l'errore corrente, conservando il conteggio storico. Errori log
  hanno stato/contatore separato. Non si stampano payload rifiutati o segreti.

## Health e reconnect

`GET /health` resta HTTP 200 e restituisce `status`, `http.healthy` e `mqtt`.
MQTT disabilitato: enabled=false, healthy=null; HTTP resta sano. Abilitato:
healthy richiede accettazione attiva, loop rete vivo, connessione e SUBACK
positivo, worker vivo, assenza di errore corrente/overflow e lag <=1000 ms.
Il lag monotono include messaggio attivo e piu vecchio in coda. Espone
capacita/profondita delle due code, tempi callback/elaborazione, contatori
esiti/drop/errori e stato thread. Un contatore storico non impedisce recovery.
Il top-level diventa degraded quando il percorso ingest MQTT non e sano.

Connessione, disconnessione, subscribe fallito e riconnessioni sono osservabili.
Paho conserva reconnect 1-120 s e risottoscrizione ad ogni connessione;
healthy attende SUBACK. Un'uscita/errore del loop rete e visibile; un loop
terminato richiede riavvio del subscriber/processo, senza retry aggiuntivi
che nascondano un guasto persistente.

`logging_healthy` e separato da ingest: un log bloccato oltre 1000 ms,
un errore di output o logger morto non impediscono dati correttamente
persistiti, ma sono visibili. `log_active_ms` misura la stampa in corso.
Il subscriber non inferisce guasti dalla sola assenza di dati: il device
puo essere offline. Non e un nuovo contratto frontend.

Precisazione WI-087 (2026-10-04): la sottoscrizione base piu `/radio` richiede
due esiti SUBACK positivi. La health espone gli ultimi motivi Paho di connect
e disconnect, limitati a160 caratteri; disconnect imposta errore corrente,
e `on_connect_fail` conta i tentativi falliti prima del CONNACK. Reconnect
positivo azzera l'errore corrente ma conserva motivo storico e contatori.
Questi campi non espongono configurazione o payload e non cambiano retry/QoS.

## Shutdown

Stop disabilita nuovi enqueue, disconnette il client, drena la coda ammessa
e attende worker/network nel budget totale predefinito di 5 s. Solo dopo
l'uscita del worker ingest viene fermato/drainato il logger. `stop` restituisce
true esclusivamente quando nessun worker puo usare SQLite. Se il timeout
lascia il worker attivo, main segnala errore e lascia SQLite aperto: non
chiude una connessione ancora in uso. Si puo ripetere stop dopo lo sblocco.
Il logger puo restare daemon se un sink si blocca oltre il budget; non usa
SQLite. Anche una rete ancora in stop non puo accodare lavoro storage.
Nessuna garanzia di drain su kill/crash del processo o di recupero offline.

## Verifica e limiti

100 fixture con DB temporaneo e output full in memoria: callback mediana
0,01275 ms, p95 0,0192 ms, massimo 0,0229 ms, 100 accepted, zero drop;
elaborazione worker massima 39,215 ms. Comando riproducibile:

```powershell
.venv/Scripts/python.exe -B test/support/benchmark_mqtt_callback.py
```

Benchmark locale, senza broker: scheduling/console/disco reali possono cambiare
il risultato. Test con Event/mock coprono DB/log bloccati, FIFO piena, callback
concorrenti, reconnect/SUBACK, errore loop, lag, shutdown timeout, cache limitata,
reingest dopo delete, log troncato, timestamp ricezione e health HTTP. Nessun
DB utente, connessione broker, upload o collaudo fisico coinvolto.

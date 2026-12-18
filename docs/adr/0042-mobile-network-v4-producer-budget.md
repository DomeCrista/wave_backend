# ADR-0042 - Producer v4 e budget delle query rete mobile

Data:2026-10-04. Stato: accettato nell'implementazione WI-067.
Attua ADR-0040/0041; hardware e conferma dei tempi restano WI-048/049.

## Producer e staging

Il firmware standard produce TelemetryEnvelopeV4 con tutti i20 ID raw CAN,
GPS, health e mobile_network componente2. Un solo publish sul topic base e
una sola identita boot/sequence riservata dal meccanismo esistente. Builder
v4 copia la cache senza aggiornarne timestamp; envelope, buffer1024B e
HEX2049B sono statici, immutabili finche AtChannel resta fenced.
Il builder v3 rimane per test/replay storici, ma non e istanziato dal task.

WAVE_MOBILE_NETWORK_ENABLED=1 e default. L'ambiente esp32-s3-mobile-off
compila con0: niente cache/query rete, sempre envelope4 senza sezione,
API not_provided. Startup e build-info.json dichiarano OFF; il solo wire
non prova perche la sezione manca. Radio-v1 resta legacy nel backend/libreria
e nei test; il task firmware non esegue piu query/publish /radio, neppure con
il vecchio flag. Nessuna nuova coda offline o riduzione dello snapshot CAN.

## UART e scheduling

Solo NetworkTask usa AtChannel. CSQ e COPS? sono query read-only; nessuna
selezione/scansione operatore. Una query per slot, dopo publish confermato,
registrazione1/5 osservata e UART sincronizzata. GNSS ha priorita: se viene
interrogato in quello slot, rete saltata. Richiesti150ms deadline+50ms guard
di idle residuo sul periodo nominale500ms. Successo: prossimo tentativo5s
dopo conclusione; errore/timeout/malformed:30s. Due deadline indipendenti,
vince la piu vecchia (COPS? sul pareggio). Nessun catch-up o contatore di
query arretrate; se manca idle i dati diventano stale dopo15s, non zero.

Il [manuale SIM767XX V1.01](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf)
documenta massimi CSQ5s/COPS60s:150ms e una scelta software conservativa per
proteggere la cadenza, non un tempo garantito dal modem. Timeout mantiene
la transazione; nessun riuso UART prima del risultato tardivo o recovery
esistente. Overflow, risposta duplicata e OK senza dati sono invalidi;
ERROR/CME ERROR distinti da malformed, senza inferire UNSUPPORTED.
Timeout possono causare pause di recovery anche oltre un periodo: la cadenza
reale2Hz richiede prove fisiche e puo degradare se il modem risponde lentamente.

## Cache e invalidazione

Ogni cache ha osservazione/tentativo indipendenti. Tempi riferiti all'inizio
query, conservativi rispetto alla latenza UART. Errore conserva vecchio raw,
valore e osservazione; solo risposta completa con OK rinnova la misura.
CSQ99 non contiene dBm; AcT omesso e UNKNOWN/NOT_REPORTED. La conversione
e quella del contratto, senza LTE quality o percentuale inventata.

Perdita registrazione invalida entrambe le cache (NO_SERVICE quando esiste
un tentativo); modem/PDP loss invalida conservativamente senza affermare
NO_SERVICE. Sola loss MQTT non prova perdita della radio. Passaggio stato
registrazione o cambiamento selezione COPS (operatore/formato/AcT, inclusa
omissione) invalida cache precedenti; la risposta COPS corrente puo ricostruire
la tecnologia, mentre RSSI resta invalidato fino al successivo CSQ valido.
La riselezione si confronta con testo bounded locale255byte e formato/AcT;
nessun nome operatore e inviato, persistito o stampato. Un cambio formato
puo invalidare conservativamente anche con la stessa rete. Campo troppo
lungo viene rifiutato, non troncato o interpretato parzialmente.

Ripresa registrazione non ripristina dati vecchi; query valide ricostruiscono
le cache separatamente. Cambi rete non osservabili fra query/URC non vengono
inventati. TTL15s e confermato per lo scheduler software5s; sotto assenza di
idle o errori i valori scadono normalmente. L'API e la futura UI distinguono
eta, esito e invalidazione. Fisicamente il RAT selezionato non dimostra
throughput, disponibilita Internet/MQTT o supporto reale2G/3G del modem.

## Budget e limiti

Sonda Xtensa: MobileNetwork464B (sezione168B, confronto selezione e scheduler);
totale envelope+wire+HEX+cache4545B contro3604B v3, piu revision counter4B.
Delta logico945B; misura finale linker/build nel WI-067. Parser locale usa
strutture bounded sullo stack del task8192B, senza heap o array wire locali.
High-water stack/heap runtime e tempi reali UART non misurati senza hardware;
si usano le metriche supervisione esistenti nel collaudo WI-049.
Sonda GCC Xtensa -Os/-fstack-usage: frame statico complete336B e parseCops336B
(piu chiamate ausiliarie); questo non misura il picco complessivo del task o
ISR. Buffer/struct grandi dell'envelope non sono sullo stack.
Pin, CAN listen-only500k/8MHz, APN e recovery restano quelli autorizzati.
Nessun upload o test fisico in questa implementazione.

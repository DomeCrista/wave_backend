# Potenza e tecnologia nella telemetria v4

Data:2026-10-04. Contratto validato WI-065; runtime nei WI-066/067/068.
Decisione: [ADR-0040](../adr/0040-unified-telemetry-power-and-technology.md).

## Contenuto e identita

`TelemetryEnvelopeV4.mobile_network` (tag17) e una sezione di un singolo
payload Protobuf, trasportato in HEX al topic telemetria base e POST `/ingest`.
Eredita device/Boot ID/sequence/uptime; schema componente2, envelope4.
Nessun ID diagnostico, publish o endpoint rete separato necessario.
`power` e `connection` obbligatori nel producer attivo anche se mai osservati.
V3 storico: sezione assente esplicita. Variante OFF: assenza con motivo noto,
senza dedurre OFF da un vecchio payload che non contiene la sezione.

## Osservazioni e valori

Ogni misura ha `Observation`: presenza osservazione, uptime osservazione,
presenza ultimo tentativo, uptime tentativo, esito, motivo assenza e invalidazione.
Timestamp osservazione/tentativo <= uptime del parent; errore non sovrascrive
la vecchia osservazione. Mai osservato implica uptime0, nessun valore opzionale
e motivo NEVER_OBSERVED. NEVER implica nessun tentativo e relativo uptime0.
Una risposta completa sconosciuta puo avere presenza osservazione senza valore
fisico. Stale/errore/loss non sono sinonimi di unsupported.
Eta = parent.uptime_ms - observed_uptime_ms; TTL15000ms confermato per
lo scheduler software WI-067 (query ogni5s, latenze fisiche da verificare).
Loss o cambio rete invalidano le cache pertinenti.
La UI Live aggiunge l'avanzamento monotono senza attribuire un clock UTC ESP.

| Sezione | Fonte / raw | Valore visualizzato |
|---|---|---|
| power | CSQ,0..31 o99 | RSSI in dBm con relazione EXACT/AT_MOST/AT_LEAST |
| connection | COPS? AcT0..8 quando presente | 2G/3G/4G; UNKNOWN ha valore API null |

CSQ1..30: RSSI=-113+2*codice;0 indica <=-113dBm;31 >=-51dBm;
99 indica non disponibile. RSSI assente non ha campo rssi_dbm: optional
preserva zero sul wire, ma dominio fisico CSQ non ammette0dBm.
AcT0/1/3 ->2G;2/4/5/6/8 ->3G;7 ->4G. Nessun AcT -> UNKNOWN,
NOT_REPORTED oppure NO_SERVICE con evidenza di perdita registrazione.
Questa e tecnologia osservata della rete selezionata, non misura throughput,
connettivita Internet, MQTT o tipo supportato dalla SIM. Registrazione persa
invalida la cache anche se COPS continua a riportare una selezione.

## Query e fonti

[Manuale SIM767XX V1.01,2023-09-25](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf),
sezioni3.2.2 e4.2.2: CSQ ritorna RSSI/BER; COPS? legge modo, formato,
operatore opzionale e AcT opzionale. Formati0/1 alfanumerici e2 numerico;
il parser deve attraversare correttamente stringhe quotate e campi omessi
anche se nome/PLMN non sono pubblicati. Non usare il primo campo modo come AcT.
Max response COPS documentato60s: non adottarlo come attesa bloccante nella
cadenza2Hz; deadline/budget/fencing saranno misurati in WI-067.
Il parser richiede terminazione AT completa; timeout/ERROR/malformed sono
distinti e non producono valori. Revisione effettiva e transcript ancora
mancanti: nessun riscontro fisico dichiarato. CPSI non serve al nuovo scope.

## Compatibilita e test

Ricevitore v3/v4 prima producer; API e persistenza associate allo stesso
publish/trip e alle metriche CAN/GPS, con dedup/conflict atomici della sequenza.
Vecchi raw/trip/radio-v1 conservati senza dati rete inventati.
Bound v4 nanopb1024B (rete100B), entro cap1900B/3800HEX.
Golden `telemetry_v4_golden`: CAN/GPS e -73dBm/4G, CSQ20/AcT7.
WI-069 deve mostrare questi valori dal vero encoder, poi dal dispositivo.
La fixture non dimostra una connessione reale. Validazione semantica e budget
statico completati sotto; scheduler/cache del producer restano in WI-067.

## Invarianti verificabili

`backend/mobile_network_contract.py` valida solo il componente, senza abilitare
ingest v4. WI-066 lo integrera nel decoder e tradurra ValueError nell'errore
di ingest. Campi wire sconosciuti (anche annidati), enum non definiti, versioni
diverse da2 e sezioni/Observation mancanti sono rifiutati.

- `has_attempt=false` richiede NEVER e uptime tentativo0; con tentativo il
  risultato non puo essere NEVER. Un'osservazione richiede un tentativo almeno
  altrettanto recente. OK richiede osservazione dello stesso tentativo.
- UNKNOWN_VALUE/NOT_REPORTED richiedono una risposta osservata completa.
  NEVER_OBSERVED puo accompagnare un primo tentativo fallito; senza tentativi
  e l'unico motivo ammesso. Gli uptime0 sono validi quando presenti.
- CSQ presente richiede osservazione e conversione esatta, inclusa relazione
  dei limiti.99 mantiene il raw ma omette RSSI; RSSI senza CSQ e rifiutato.
  AcT presente richiede osservazione e mapping coerente; AcT fuori0..8 e
  risposta invalida, non una tecnologia inventata.
- ERROR/TIMEOUT/INVALID_RESPONSE aggiornano il tentativo conservando la vecchia
  osservazione. Non diventano NOT_SUPPORTED: quel motivo richiede UNSUPPORTED
  verificato esplicitamente. Un generico ERROR modem non prova unsupported.
- LINK_LOST e NO_SERVICE richiedono invalidazione. Raw/valore precedenti possono
  restare sul wire per diagnosi, ma invalidated impedisce di mostrarli come
  valori correnti. Anche cambio rete invalida entrambe le osservazioni senza
  fingere un nuovo tentativo; riprendono separatamente dopo query valide.
- Fresco se osservato, AVAILABLE, non invalidato ed eta < TTL; a15000ms esatti
  e scaduto. L'errore dell'ultimo tentativo resta separato dalla freschezza della
  precedente osservazione. UNKNOWN/assenza non diventano mai0dBm o2G.

L'assenza della sezione v4 indica solo `not_provided`; un motivo OFF richiede
configurazione esplicita nota al consumatore. Non esiste un flag OFF sul wire.
Un v3 resta `legacy_absent`; non si puo inferire la configurazione producer.
Il validatore componente supporta uint64 massimo senza wrap. WI-066 conserva
il limite signed64 dei timestamp persistiti SQLite del parent e serializza
gli identificatori uint64 secondo la policy esistente; non troncare al uint32.

## Matrice query per WI-067

Esempi sintetici dal formato del [manuale SIM767XX V1.01, pp.35 e48-49](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf).
Non sono transcript hardware. Ogni risposta richiede il terminale OK; echo e
URC sono gestiti dal proprietario UART, non usati come risposta della query.

| Query/risposta | Risultato previsto |
|---|---|
| CSQ:20,99 + OK | -73dBm EXACT; BER ignorato |
| CSQ:0,0 /31,0 + OK | <=-113 / >=-51dBm |
| CSQ:99,99 + OK | raw99, RSSI assente, UNKNOWN_VALUE |
| CSQ fuori range, BER malformato, doppia riga o campo mancante | INVALID_RESPONSE; cache precedente conservata |
| COPS:0,0,"Example, Mobile",7 + OK | formato lungo quotato,4G |
| COPS:0,1,"EX",2 + OK | formato breve,3G |
| COPS:0,2,"00101",0 + OK | formato numerico,2G; modo0 non e AcT |
| COPS:0 oppure0,2,"00101" + OK | osservazione UNKNOWN/NOT_REPORTED, nessun AcT |
| COPS con AcT1/3 o4/5/6/8 | rispettivamente2G o3G |
| AcT9, virgolette non chiuse, campi extra/non numerici | INVALID_RESPONSE |
| NO SERVICE letterale | non e risposta COPS documentata; NO_SERVICE richiede evidenza registrazione persa |
| ERROR / +CME ERROR | ERROR, nessun nuovo valore |
| riga valida senza terminale, timeout o risposta tardiva | TIMEOUT e fencing; nessun rinnovo osservazione |
| registrazione persa durante/dopo query | invalidazione; selezione COPS non dimostra servizio |

CSQ ha massimo documentato5s, COPS60s; sono limiti del manuale, non deadline
da inserire nel loop2Hz. WI-067 deve assegnare budget UART e fencing misurabili,
testare la matrice nel parser C++ e confermare TTL/scheduler. Nessuna scansione
COPS=? o selezione COPS=... autorizzata. I RAT elencati dal manuale non provano
supporto effettivo della revisione/modem montato.

## RAM e rollout

`tools/measure_unified_ram.py` compila una sonda con Xtensa ESP32-S3 GCC8.4.0
e legge le dimensioni dei simboli oggetto (nessun upload):

| Allocazione | v3 byte | v4 byte |
|---|---:|---:|
| Envelope statico |840|1008|
| Buffer Protobuf bounded |921|1024|
| HEX con terminatore |1843|2049|
| Totale |3604|4081|

Delta statico477B. MobileNetworkData e168B, gia incluso nell'envelope; se il
producer mantiene una cache separata costa altri168B, prima di scheduler e
parser. Non e misura heap/stack runtime e non include un allineamento finale
del linker. In WI-067 mantenere envelope/buffer statici e sostituire v3,
senza trattenere due producer. Lo scheduler deve documentare cache/overhead e
high-water stack quando sara disponibile hardware validato. Bound wire1024B
prova il cap anche con GPS/health massimi, senza diminuire i20 frame.

Ordine operativo: WI-066 abilita ricezione v3/v4 su topic base e /ingest,
salva la rete nello stesso publish con transazione/dedup e la espone nel
dettaglio e Live. Poi WI-067 abilita il producer v4; WI-068 visualizza dati
API senza query separate. Old trip restano senza rete, niente backfill.
WI-069 verifica software integrato e separatamente evidenze fisiche WI-048/049.
Non cambiare database reali o riavviare servizi per verificare il contratto.

WI-066 completato: ricevitore strict v3/v4 operativo nel codice, rete
persistita nel raw atomico storage4 senza migrazione. API publish/Live
espongono power/connection e Observation (uptime/eta come stringhe decimali);
v3 legacy_absent, v4 senza sezione not_provided, valori invalidati null.
Freshness congelata al parent uptime anche in Live; il client avanza eta.
Dedup/conflict mantiene il risultato duplicate senza overwrite del v3.
Dettagli e motivazione: [ADR-0041](../adr/0041-v4-network-storage-and-publish-api.md).

WI-067 completato: build standard v4, cache rete attiva per default e singolo
publish CAN/GPS/rete. CSQ/COPS? con deadline locale150ms e guard50ms,
intervallo5s/backoff30s indipendenti, una query per slot dopo publish riuscito
e senza polling GNSS nello stesso slot. Query ritardate mantengono fencing,
possono degradare cadenza reale; nessun tempo modem garantito.
OFF esp32-s3-mobile-off senza sezione/query, not_provided sul wire.
Core464B, RAM firmware30980B (OFF30508B). Verifier vero builder fino alle API
PASS standard/OFF, nessun upload. Policy e limiti: [ADR-0042](../adr/0042-mobile-network-v4-producer-budget.md).

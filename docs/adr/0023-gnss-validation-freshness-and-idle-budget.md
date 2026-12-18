# ADR-0023 — GNSS validato, UTC monotono e budget negli intervalli liberi

Stato: accettato (software); formato della revisione fisica da confermare

Data: 2026-10-03

## Contesto

WI-037 corregge conversioni parziali `atoi/atof`, fix senza controlli e UTC
ripetuto nei publish. Completa ADR-0009/0015/0018/0022 senza cambiare il wire v3.

Il [manuale SIMCom SIM767XX V1.01](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf),
sezione 21.2.17, pp. 340–342, descrive coordinate decimali ma mostra un esempio
con coordinate ddmm. L'esempio non è una cattura della nostra scheda.
Non sono disponibili risposta fisica e revisione AT del modem.

## Decisione

- Mantenere il profilo **decimale** già usato dal firmware, coerente con la
  definizione dei parametri. Nessuna autodetection o conversione ddmm. L'esempio
  contraddittorio fuori range viene rifiutato; la conferma fisica è un gate WI-049.
  Valori ddmm numericamente entro range non sono distinguibili dai decimali:
  i controlli software non certificano il formato della revisione reale.
- Parser puro, buffer massimo 320 B, esattamente 18 campi. Mode 2/3 significano
  fix 2D/3D. Ordine delle costellazioni: GPS, GLONASS, Galileo, BeiDou. `NoSV`
  conta i satelliti utilizzati nel posizionamento, non tutti quelli visibili.
- Richiedere numeri decimali completi e finiti, emisferi esatti, coordinate
  0–90/0–180 prima del segno, UTC/calendar validi, contatori interi 0–255;
  satelliti usati almeno 3/4 per 2D/3D e non più dei visibili sommati. Velocità
  e DOP non negativi, corso 0–360, quota anche negativa. Limiti dei float e
  conversione nodi→km/h verificati; nessuna nuova soglia automotive inventata.
  Campi necessari vuoti, anche nei fix 2D, invalidano lo snapshot.
- Cache locale al task rete, osservazione con uptime uint64 all'inizio query;
  UTC pubblicato = UTC ricevuto + tempo monotono trascorso. Fix e UTC scadono
  insieme a **3.000 ms**; lo snapshot scaduto è azzerato con entrambe le validità
  false. Risposta invalida/no-fix/errore AT invalida subito. UTC del ricevitore
  ripetuto non rinnova posizione né anchor, UTC retrogrado invalida la cache.
  Una nuova osservazione con UTC maggiore riabilita il fix.
- UTC è una **stima**, non un clock sincronizzato: anchor conservativo all'inizio
  query, latenza AT fino al budget e latenza GNSS interna ancora da misurare.
  Reanchor su nuovo UTC può correggere questa stima. Nessuna precisione fisica
  in millisecondi dichiarata; freshness non misura l'istante interno del sensore.
- Publish conserva priorità. Dopo un publish confermato, polling GNSS solo se
  rimangono almeno **200 ms** prima della scadenza nominale di 500 ms. Periodo
  minimo 1.000 ms fra inizio query, nessun recupero di poll mancati. Errori AT
  applicano backoff GNSS di 30 s; una risposta no-fix completa resta un successo
  di trasporto. Se manca spazio, GNSS viene saltato e il vecchio fix scade.
- Il budget query è 200 ms, inclusa la quiete terminale di AtChannel. È una
  scelta di priorità rispetto al massimo documentato di 10 s: una risposta
  più lenta può andare in timeout. La transazione resta fenced e segue recovery
  WI-036; la UART condivisa non permette di garantire 2 Hz durante tali guasti.
  Nessun nuovo comando su UART prima della risoluzione del precedente, nessun
  mutex veicolo mantenuto durante AT, CAN continua sul task dedicato.

## Conseguenze e validazione

Il formato wire, binding, schema v3 e golden restano invariati. Età/TTL sono
locali: sul wire restano `fix_valid` e `utc_valid`, senza campi nuovi o legacy.
Il parser/scheduler/cache hanno test host; un test AtChannel copre timeout
GNSS, risposta tardiva e rifiuto di MQTT finché la UART non è sincronizzata.

Prima del collaudo acquisire `AT+CGMR`, `AT+CGNSSPROD`, risposte `AT+CGNSSINFO`
con/senza fix e posizione di riferimento. Confermare formato, campi 2D, età,
latenza query sotto carico e cadenza MQTT. Se i 200 ms non sono sostenibili,
rivedere esplicitamente budget/cadenza o il trasporto GNSS, senza bypass del
fencing. Nessuna prova fisica né conversione euristica è sostituita dai test.

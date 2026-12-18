# ADR-0022 — Transazioni AT, recovery e identità dei tentativi

Stato: accepted  
Data: 2026-10-03  
Work item: WI-036

## Decisione

La UART resta di proprietà esclusiva del task rete. Un core C++ indipendente
da Arduino assembla righe in buffer statici, separa prompt/risposte/URC e
attende OK più risultato numerico per le operazioni MQTT asincrone. Nessun
flush preventivo della RX; byte frammentati e URC sono elaborati anche in wait.
Overflow e ERROR falliscono esplicitamente, senza log di comandi o credenziali.
Per una query ordinaria OK chiude il comando: dati richiesti mancanti producono
errore con canale riutilizzabile, anziché lasciare GNSS/PDP in una falsa attesa
permanente. Per MQTT asincrono OK resta soltanto un riscontro intermedio.

I timeout sono budget del singolo comando, non delay fissi fra fasi. Un timeout
rende il canale non sincronizzato: prima di nuovi comandi si consuma il risultato
tardivo dell'operazione precedente, oppure si rileva un nuovo boot modem.
Un prompt tardivo viene completato con gli stessi byte annunciati, senza PUB,
per uscire dalla fase input; i byte restano immutabili fino alla conferma.
La riapertura UART non è un reset del modem e non cancella questa incertezza.
Se manca ogni risposta, CAN continua e la recovery ritenta con backoff;
un vero power-cycle richiede hardware verificato e resta fuori scope.

PDP richiede configurazione, attivazione e query dello stato CID 1. CEREG è
interpretato numericamente; URC di perdita MQTT/PDP/registrazione/reset
riportano la FSM al livello appropriato. Fallimenti ripetuti scalano da MQTT
a PDP, registrazione e handshake; il backoff resta limitato a 30 secondi.
Le attese UART cedono CPU e aggiornano l'heartbeat rete con tempo bounded.
Nessun mutex veicolo è mantenuto durante comandi AT.

DISC/REL/STOP sono consumati fino al loro esito, anche quando una risorsa è
già assente. Un ERROR di cleanup non dimostra che sia assente: la nuova
sessione richiede comunque START, ACCQ e CONNECT confermati. Timeout,
overflow o perdita rete interrompono il cleanup e conservano il fencing.
La URC ME PDN DEACT del CID 1 disattivato esplicitamente non viene confusa
con una perdita PDP inattesa; le altre perdite restano osservabili.

Prima del primo comando di upload si riserva l'identità del tentativo e si
avanza la sequenza anche se l'esito è fallito o ambiguo. Non si ripubblica un
payload diverso con quella identità. Un solo tentativo in volo, nessun backlog
offline; al limite UINT32_MAX una nuova sessione boot è obbligatoria prima
di un ulteriore snapshot. Il LED verde indica soltanto conferma modem QoS 0,
non una conferma di ingestione backend. Il wire rimane esclusivamente v3.

## Fonte e limiti

Profilo comandi basato sul manuale SIMCom fornito per la scheda:
[SIM767XX V1.01](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf),
capitoli 5 e 16. START ha massimo 12 s; CGACT 45 s; PUB/DISC accettano
timeout di 60–180 s. CONNECT non dichiara massimo: il budget locale viene
configurato e verificato nel work item. La revisione firmware AT effettiva
e i tempi reali richiedono WI-049; nessuna revisione viene inventata.

I test UART/FSM dimostrano il comportamento software, non alimentazione,
QoS end-to-end, assenza di perdite offline o recovery fisica del modem.

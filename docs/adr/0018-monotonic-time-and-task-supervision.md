# ADR-0018 — Tempo monotono e supervisione firmware

Stato: accepted  
Data: 2026-10-03  
Work item: WI-034

## Decisione

L'uptime di acquisizione e le osservazioni interne sono uint64 millisecondi,
derivati da esp_timer_get_time(), senza estendere millis() per conteggio di wrap.
Il timestamp di lettura CAN arriva invariato al decoder del batch, anche se
la consegna latest-state è ritardata. Anche lo store selezionato e l'ultima
pubblicazione nella diagnostica rete usano il tempo monotono.

La rete copia i raw e campiona l'uptime sotto lo stesso mutex, dopo la copia.
MAIN copia gli heartbeat prima di leggere l'ora con cui controllarli.
L'età wire rimane uint32: saturazione a UINT32_MAX, anche per osservazioni
future incoerenti, mai underflow che diventi un'età fresca. Il raw osservato
resta conservato; il contratto v3 e i binding non cambiano.
Millis() rimane nei timer brevi modulo uint32 di AT, LED e macchina rete.

Il fallback OBD resta passivo, soltanto risposta standard 0x7E8, senza
remote/error/extended. Accetta esclusivamente single frame ISO-TP con servizio
positivo 0x41, PID già supportato, lunghezza esatta del PID e DLC sufficiente.
Payload invalidi non modificano misure/freshness. RPM conserva il quarto di giro
previsto dalla formula esistente, evitando la divisione intera.

## Supervisione

Ogni iterazione CAN e rete registra progresso del task, indipendente da RX,
fix GPS o successo MQTT. MAIN controlla una volta al secondo:

- CAN: assenza di progresso per 2 secondi;
- rete: assenza di progresso per 60 secondi, margine rispetto all'azione
  MQTT corrente (attese mutex, cleanup e comandi AT, circa 37,5 secondi nel
  caso con tutti i timeout). Init UART e backoff fanno parte delle attese note.

Gli heartbeat usano sezioni critiche separate dal mutex veicolo. Lo stack
high-water mark viene campionato al massimo una volta al secondo dal proprietario,
per evitare la scansione dello stack in ogni drain CAN. La toolchain ESP32-S3
usa StackType_t uint8 e restituisce byte liberi.
Se il task manca/non progredisce oltre soglia, MAIN registra il guasto e
riavvia l'ESP32; nessun reset modem su pin presunti. L'avvio ha una grace pari
alla soglia. CAN silenzioso e retry di inizializzazione continuano a battere.
L'esaurimento delle risorse o configurazione rete invalida non viene nascosto:
errore critico locale, eventuale task terminato rilevato dalla supervisione.
Un errore persistente di configurazione può ripetere i riavvii finché corretto.

Creazione dei task, mutex veicolo/modem e attivazione watchdog sono controllate.
Il watchdog MAIN da 10 secondi rimane separato dagli heartbeat; non si aggiunge
un watchdog rete da 10 secondi incompatibile con i timeout AT correnti.
I controlli non garantiscono il recupero se un core smette completamente
di schedulare MAIN: resta il watchdog hardware/RTOS esistente.

Reset reason, heap corrente/minimo, largest block 8-bit e stack minimo CAN/NET
sono log locali ogni 10 secondi. Nessuna nuova metrica wire, pin, richiesta OBD,
politica sleep o persistenza offline.

## Limiti e verifica

I test host coprono attraversamento del wrap a 32 bit, osservazioni vecchie,
future e batch ritardati, task silenzioso/stallo e payload OBD malformed.
Un payload prodotto dal builder C++ è decodificato col binding Python indipendente.
Build e mock non provano allocazioni fallite reali, saturazione del bus, heap
dinamico o tempi modem fisici: WI-049 misura e verifica questi comportamenti.
WI-036 modifica il parser/recovery rete; le soglie di supervisione dovranno
restare compatibili con i timeout della sua implementazione finale.
WI-037 completa la freschezza GNSS e l'ancoraggio UTC.

# ADR-0017 — Servizio CAN passivo e consegna latest-state

Stato: accepted  
Data: 2026-10-02  
Work item: WI-033

## Contesto

Il MCP2515 dispone di due buffer RX; un mutex occupato o un interrupt di errore
non riconosciuto possono impedire il servizio. Il payload v3 rappresenta uno
snapshot dei 20 ID selezionati, senza promettere la consegna di ogni frame.

## Decisione

- Il livello INT governa il drain, anche all'avvio; la notifica ISR accelera il
  servizio. Se alto, attesa massima 10 ms; con snapshot pendente, 1 ms.
- Ogni burst legge al massimo 64 buffer, contando anche gli ID esclusi.
  RXB0/RXB1 vengono alternati quando entrambi pendenti. Non si conta sui filtri
  hardware per ridurre il traffico in listen-only.
- ERRIF/MERRF e overflow osservati vengono riconosciuti con BIT MODIFY
  mascherato. Nessuna scrittura azzera indiscriminatamente CANINTF/EFLG.
- Tre letture fallite consecutive o tre controlli INT basso senza RX provocano
  re-inizializzazione. Reset, bitrate 500 kbit/s con quarzo 8 MHz e listen-only
  devono riuscire in ordine. Retry fallito distanziato di 500 ms.
- CAN conserva lo stato più recente privatamente. Il mutex veicolo viene
  tentato una sola volta senza attesa per copia bounded; se occupato, CAN
  continua a ricevere e riprova la pubblicazione. Aggiornamenti intermedi
  possono coalescere; il GPS, scritto dalla rete, resta indipendente.
- Health usa una breve sezione critica distinta; UART/logger restano fuori
  dal task CAN e fuori dal mutex veicolo.
- SPI resta 10 MHz, GPIO10–14 invariati; nessuna modifica vendor.

Riferimento: [datasheet Microchip DS20001801J](https://ww1.microchip.com/downloads/en/DeviceDoc/MCP2515-Stand-Alone-CAN-Controller-with-SPI-20001801J.pdf),
registri CANINTF/EFLG, istruzione BIT MODIFY e tabella 13-6 (SPI massimo 10 MHz).
Livelli elettrici e integrità del cablaggio restano da verificare in WI-048.

## Metriche e limiti

I contatori sono cumulativi dalla partenza, uint32 nel core; possono fare wrap.
Calcolare delta unsigned fra campioni per le prove, entro un singolo wrap.
I primi cinque campi health mantengono il contratto wire esistente; le nuove
metriche sono locali e nei log periodici MAIN.

- frames_received: buffer validi letti, inclusi ID non pubblicati.
- read_errors / discarded_read_errors: buffer falliti o malformed, con
  riconoscimento del relativo RXnIF per evitare INT bloccato.
- controller_overflows: osservazioni con almeno un flag RXnOVR; rx0_overflows
  e rx1_overflows distinguono il buffer. Flag latched: non contano i frame persi
  e possono accorpare più perdite prima della lettura.
- error_interrupts / message_error_interrupts: flag osservati e riconosciuti.
- queue_dropped: push rifiutati; queue_full_events: tentativi con coda già piena;
  queue_high_watermark: massimo occupato. Il burst bounded precede il consumo
  nello stesso task: zero drop software non dimostra assenza di perdita hardware.
- snapshot_publish_skips: tentativi di copia rinviati per mutex occupato,
  senza scartare lo stato privato più recente.
- recovery_attempts: re-inizializzazioni dopo avvio riuscito; init_failures:
  tentativi falliti, inclusi startup e recovery.
- max_irq_service_delay_us: massimo ISR→inizio lettura per il primo edge pendente;
  non misura l'età di tutti i frame e può includere la fase d'avvio/recovery.
- max_read_us: massimo tempo della chiamata al ricevitore;
  max_drain_us: massimo burst completo, inclusi decode/copie/status.
  Differenze modulo uint32 dei microsecondi, per intervalli inferiori a un wrap.

Test host verificano la policy, non SPI reale né frequenza sostenibile su veicolo.
WI-034 completa timestamp/freshness e supervisione; WI-049 misura overflow,
latenze e sostenibilità del traffico intero con modem attivo. Una recovery resetta
i buffer hardware pendenti; quel contenuto non è recuperabile e non è stimato
come un numero preciso di frame persi.

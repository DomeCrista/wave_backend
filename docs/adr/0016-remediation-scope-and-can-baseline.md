# ADR-0016 — Scope remediation e baseline CAN confermata

Stato: accettato  
Data: 2026-10-02

## Contesto

L'audit WI-031 ha individuato difetti e rischi in più componenti. L'utente ha
richiesto di organizzare le correzioni con il metodo a work item della repository,
rinviando TLS e storico offline, e confermando quarzo MCP2515 da 8 MHz e bus
da 500 kbit/s.

## Decisione

- Il ciclo è organizzato nel piano di remediation
  e in work item separati con scope, dipendenze, accettazione e test.
- CAN resta listen-only su GPIO10–14, MCP2515 8 MHz e 500 kbit/s; non si
  autorizzano trasmissione, sostituzione controller o cambio timing/quarzo.
- TLS e provisioning sono rinviati a WI-050, senza modifiche al comportamento
  di laboratorio nel ciclo corrente. Il rinvio non certifica la sicurezza.
- Storico offline è una limitazione accettata per ora e rinviata a WI-051.
  SDCard è soltanto un'opzione futura; nessun pin/modulo/storage selezionato.
- Recovery AT/LTE e identità coerente dei publish restano in scope anche
  senza store-and-forward.
- Non si presume il resto dell'hardware: transceiver, livelli, revisione board,
  alimentazioni e consumi richiedono evidenze fisiche.
- Confine guida e sleep automatico non vengono dedotti da nomi DBC o silenzio
  CAN; WI-024 conserva il blocco.

## Conseguenze

La pianificazione non chiude i difetti: le modifiche richiedono i rispettivi
test e handoff; il collaudo fisico resta distinto dalle prove host.
Gli item TLS/offline non si sbloccano automaticamente. Un cambiamento di
hardware, contratto o semantica necessita del proprio ADR basato su evidenze.

Questa decisione registra scope e vincoli; non adotta ancora le soluzioni
tecniche proposte dall'audit e non sostituisce ADR-0002/0003/0013/0015.

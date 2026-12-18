# ADR-0003 — Pin MCP2515

Stato: accettato  
Data: 2026-09-25

## Decisione

La camera non viene utilizzata. I pin condivisi con il connettore camera vengono dedicati al MCP2515:

- GPIO10: CS;
- GPIO11: MOSI;
- GPIO12: SCK;
- GPIO13: MISO;
- GPIO14: INT.

GPIO17/18 restano dedicati alla UART SIM7670G.

## Conseguenze

- il nuovo firmware non deve definire GPIO14 come PWRKEY;
- non è possibile abilitare contemporaneamente la camera;
- GPIO21 non viene considerato un controllo modem verificato.

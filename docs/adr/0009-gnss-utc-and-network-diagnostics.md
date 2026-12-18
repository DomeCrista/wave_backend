# ADR-0009 — UTC GNSS validato e diagnostica rete nel payload

Stato: accettato

Data: 2026-09-26

## Contesto

L'envelope distingueva già uptime e UTC, ma il firmware lasciava sempre UTC invalido. Stato rete e latenza erano disponibili soltanto attraverso log testuali.

## Decisione

- data `ddmmyy` e ora `hhmmss.ss` dei campi 9 e 10 di `AT+CGNSSINFO` vengono validate e convertite in Unix epoch millisecondi;
- date impossibili, campi incompleti e orari fuori range producono `utc_valid=false`;
- l'envelope v1 viene esteso in modo compatibile con `NetworkHealth` al field 14;
- diagnostica rete include stato, tentativi, errori, publish, ultimo successo e ultima latenza;
- le durate usano aritmetica monotona a 32 bit compatibile con il rollover di `millis()`.

Il layout dei campi GNSS segue il manuale SIM767XX Series AT Command Manual, sezione `AT+CGNSSINFO`.

## Conseguenze

- il backend può distinguere timestamp assoluti verificati da solo uptime;
- stato e qualità della connessione diventano dati strutturati;
- l'estensione resta decodificabile da consumer Protobuf v1 precedenti, che ignorano il nuovo field.

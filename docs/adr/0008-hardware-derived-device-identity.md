# ADR-0008 — Identità pubblica derivata dall'hardware

Stato: accettato

Data: 2026-09-26

## Decisione

Il firmware deriva l'identità pubblica stabile dalla MAC eFuse ESP32 nel formato `wave-<12 hex>`. Lo stesso valore identifica envelope e client MQTT. L'identità non è una credenziale e non concede accesso.

La configurazione committata è soltanto di laboratorio; un header locale ignorato può sostituirla. La produzione dovrà usare TLS e credenziali univoche provisionate fuori dal repository.

## Conseguenze

- dispositivi differenti non collidono più sul client ID MQTT;
- backend e broker possono correlare i messaggi allo stesso hardware;
- clonare il device ID non equivale ad autenticarsi quando sarà implementato il provisioning sicuro.

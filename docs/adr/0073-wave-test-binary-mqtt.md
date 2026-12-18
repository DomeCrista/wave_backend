# ADR-0073: trasporto MQTT del firmware wave_firmware

2026-10-20, richiesta esplicita utente. Backend allineato al producer wave_firmware:
HiveMQ TCP1883, wavecar/v1/devices/+/telemetry e diagnostics/radio,
payload binari. Adapter converte in HEX prima della pipeline esistente e applica
limiti equivalenti (1900 e512 byte binari). Il filtro + permette piu dispositivi;
identita payload/topic deve coincidere. Il suffisso /telemetry nel namespace
wavecar/v1/devices identifica il trasporto binario; i topic legacy restano HEX.
HTTP resta HEX. Status e comandi non sono envelope e non vengono sottoscritti.
Schema GPS additivo sincronizzato, generazione Python riproducibile anche con
protoc locale e nanopb.proto dei libdeps PlatformIO. Nessun cambio di storage.

# ADR-0032 - Identita sorgente della build e dati locali fuori Git

Stato: accettato, 2026-10-03; WI-046.

Ogni build PlatformIO riporta versione firmware compatta con commit Git e
SHA256 dei sorgenti/configurazione, incluse modifiche locali. Versione firmware
0.1.0 distinta dal contratto3. Campo v3 firmware_version resta max23 byte,
senza nuova versione o schema DB. Log avvio e manifest ignorato rendono la
build riconoscibile. Fingerprint normalizza CRLF/LF, non dipende da date,
DB/cache/docs, e include configurazione locale senza stamparla. Manifest usa
hash completi; versione wire usa prefissi8 per rispettare il bound esistente.
Non promettere riproducibilita binaria fra toolchain diverse.

NeoPixel fissata a1.15.5 e framework Arduino alla revisione gia installata;
TinyGPSPlus, mcp_can e TinyGSM non sono importati dal codice corrente, rimossi
solo dalla lista dipendenze. Nessuna implementazione baseline/cattura cancellata.
Nanopb runtime0.4.9.2 e generator0.4.9.1 fissati, compatibilita header40 verificata
via build/native/decoder indipendente. Nessun upgrade generalizzato.

DB reale e sidecar vengono tolti solo dall'indice Git e ignorati nel percorso
attuale. Nessuno spostamento a servizio attivo, restart, reset DB o riscrittura
storia. Anche cache PowerShell/pyc rimossi soltanto dall'indice. Snapshot hash,
conteggio messaggi, quick_check e foreign_key_check read-only verificano dati.
CI rigenera in temp e confronta dieci artefatti canonicali, poi conserva binario
e manifest build. Policy operativa.

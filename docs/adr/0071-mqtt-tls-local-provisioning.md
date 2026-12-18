# ADR-0071 - MQTT TLS con provisioning locale

Data: 2026-10-11. Stato: accepted. WI-108 e WI-109.

## Contesto

L'utente ha sostituito il broker pubblico con un broker domestico Docker
raggiungibile da Internet, MQTT TCP/TLS sulla porta8883, certificato Let's
Encrypt e autenticazione username/password. Il backend resta sul PC.
Endpoint e credenziali restano esclusivamente in file ignorati da Git.
Questa richiesta autorizza il trasporto TLS prima rinviato da ADR-0016.

## Decisione

Implementazioni separate: WI-108 firmware, WI-109 avvio backend. Contratto
V4/HEX, topic telemetria e radio legacy, CAN passivo, APN e database esistenti
conservati. Nessuna modifica frontend, deploy del broker o upload ESP.

`config/mqtt.local.json` e la CA in `config/mqtt-ca.local.pem` sono locali.
`tools/configure_mqtt.py` genera `include/NetworkConfig.local.h`; nessun
editing manuale del file generato. Il profilo richiede TLS, credenziali
ASCII bounded e valori senza quote, backslash o caratteri di controllo.
I default committati restano quelli pubblici di laboratorio.

SIM767XX: `CMQTTACCQ` server_type1, `CSSLCFG` TLS1.2, authmode1 (CA server),
ignorelocaltime0, SNI1, negotiate60s e `CMQTTSSLCFG=0,0`. La URL di CONNECT
rimane `tcp://`, come prescritto dal modem anche con TLS. CONNECT contiene
le credenziali, i log mantengono soltanto il nome comando. Rifiuto della
configurazione incompleta o delle credenziali su plaintext prima dei comandi.
Un ERROR/timeout di configurazione TLS impedisce CONNECT/publish, senza
fallback; cleanup e fencing AT esistenti conservati.

La CA ha storage statico per i prompt tardivi, viene caricata con CCERTDOWN
in un solo blocco massimo3072byte (limite per pacchetto del manuale), una
volta per boot ESP/reset modem e riusata nei retry MQTT. Timeout CCERTDOWN
e CSSLCFG120s secondo manuale, CONNECT65s con negoziazione60s. Il task UART
continua a cedere CPU e aggiornare heartbeat durante le attese.
`CTZU=1` abilita aggiornamento RTC GMT via NITZ prima della registrazione:
non si disabilita il controllo delle date per compensare un RTC errato.
Disponibilita dell'orario di rete e compatibilita TLS della revisione fisica
del modem restano da collaudare. In caso di clock non aggiornato raccogliere
CCLK?/log, senza inventare una data o ignorare la scadenza.

SNI seleziona il nome server; il manuale citato non documenta un'opzione
distinta di verifica hostname/SAN per MQTT. Il codice non inventa `checkhost`
ne equipara SNI a verifica hostname. Verifica hostname del firmware non
dimostrata; da riscontrare sulla revisione modem prima di dichiarare questo
provisioning adatto alla produzione. Il backend Paho verifica CA e hostname
tramite il trust store del PC; nessun `tls_insecure_set`.

`tools/start_backend.py` legge lo stesso profilo, imposta le variabili gia
supportate dal backend e inoltra database/opzioni HTTP al main esistente,
aggiungendo `--mqtt`. Usa un client ID differente dal dispositivo. Nessun
cambio storage/ingest o nuovo servizio in background.

## Fonti e conseguenze

- [SIMCom SIM767XX AT Manual V1.01, copia fornita da Waveshare](https://files.waveshare.com/wiki/ESP32-S3-SIM7670G-4G/SIM767XX_Series_AT_Command_Manual_V1.01.pdf):
  sezioni3.2.7,4.2.8,16.2.3/5/8,17.2.1/2.
- [Let's Encrypt, CA e catene](https://letsencrypt.org/certificates/).
  Root X1 scaricata dal sito ufficiale; SHA256 DER verificato contro
  `96bcec06264976f37460779acf28c5a7cfe8a3c0aae11a8ffcee05c0bddf08c6`.
  Catena reale verificata dal PC usando soltanto questa CA e TLS1.2.

Il certificato server rinnovabile resta sul broker. Nessuna chiave privata
o certificato client necessario nel profilo corrente; mTLS non introdotto.
Credenziali in chiaro nei file locali e nell'immagine firmware: questo
provisioning locale non sostituisce NVS cifrata/secure element o rotazione
per dispositivo del futuro work item di produzione.

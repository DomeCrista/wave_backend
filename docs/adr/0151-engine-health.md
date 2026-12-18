# ADR-0151 — Spia motore e guasti dai frame trasmessi dall'auto

Data: 2026-12-01. Stato: accettato (richiesta dell'utente). Lavoro: WI-165, GUI-089.

## Contesto
L'utente vuole un avviso quando si accende la spia motore o compare un guasto, senza interrogare l'auto (CAN passivo). Nei dati reali la spia (`0x348 P344_Com_bMILOn`) è accesa per 5-6 s a ogni accensione (test delle spie, anche col motore già in moto) e il registro guasti (`0x48A`) riporta quasi a ogni accensione un codice di rete (`U1213-81`).

## Decisione
- Valutazione a ogni messaggio dopo le zone, in memoria, con decodifica diretta dei byte (`0x208`, `0x348`, `0x48A`, `0x552`, `0x588`) senza toccare il DBC; scritture solo ai cambi di stato.
- Spia: avviso se accesa a motore avviato (> 400 giri) per `lamp_s` = 30 s sul tempo dell'ESP; il conteggio si ferma (non si azzera) quando il motore è fermo (Start&Stop). Il test delle spie dura al massimo 5,4 s: margine ampio. Si avvisa solo sulle transizioni; lo stato resta nel database.
- Registro: codice permanente del frame 1 di `0x48A` letto come SAE J2012; un avviso per codice nuovo (di nuovo dopo 30 giorni); i codici U solo in cronologia.
- Tipi di notifica nuovi `engine_lamp` (parametro `lamp_s`) e `engine_fault`, con gli stessi interruttori degli altri tipi; link alla scheda in Spese → Manutenzione.

## Alternative scartate
- Avvisare a ogni lampeggio del bit senza durata minima: il test delle spie manderebbe un messaggio a ogni accensione.
- Dedurre il «guasto nuovo» solo dal contenuto del frame: il frame cambia anche per l'orologio, ogni ricezione sembrerebbe nuova.
- Avvisare anche i codici U: 43 accensioni su 86 reali, rumore.
- Interrogare l'auto in OBD/UDS: escluso dalle regole del progetto.

## Conseguenze
Decodifica dei codici e `0x768`/`0x788`/`0x4C8` da verificare con una vera spia accesa. Eventi brevi sottostimati (snapshot ~1 al secondo).

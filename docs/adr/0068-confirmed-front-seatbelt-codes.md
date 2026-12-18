# ADR-0068 — Codici confermati delle cinture anteriori

Data: 2026-10-10. Stato: accettata.

L'utente conferma per guidatore e passeggero: 1 cintura non inserita,
2 cintura inserita. Questa conferma supera il limite di semantica non
verificata delle cinture anteriori in ADR-0048 e ADR-0059.

Nel riepilogo Live, `0x572:DRIVER_SEATBELT` e
`0x572:PASSENGER_SEATBELT` mostrano Non inserita / Inserita. Codici 0 e 3
restano non definiti; assenza o qualità invalida non producono uno stato
confermato. Le ultime letture scadute/offline conservano la label con
indicazione esplicita della qualità. Cinture posteriori non disponibili.

Il mapping è di presentazione sui valori DBC esistenti: nessuna modifica
alle formule, ai dati persistiti, al catalogo, al firmware o al protocollo.

## Riscontro separato su frecce e abbaglianti

Nel DBC sorgente, `0x612` secondo byte (`data[1]`, indice zero):
`CDE_CLG_ET_HDC = (byte >> 6) & 3`; `ETAT_FEUX_ROUTE = (byte >> 2) & 1`;
`ETAT_FEUX_CROIST = (byte >> 1) & 1`.

L'utente osserva A2 per destra e 62 per sinistra. Questi byte producono
rispettivamente codici freccia 2 e 1, entrambi con bit abbaglianti 0 e
bit anabbaglianti 1. A parità degli altri bit, abbaglianti accesi portano
ad A6 e 66, senza cambiare il campo frecce. Verifica con decoder reale
del repository/cantools sui quattro byte PASS; è una verifica della
formula, non un collaudo del comportamento fisico dell'auto.

Nessun nuovo mapping frecce implementato in questo item. Codice 0/3,
quattro frecce e relazione comando/lampeggio richiedono osservazione
isolata; il significato non viene dedotto dal solo nome del segnale.

## Evidenza successiva Trip12

Su richiesta utente, WI-100 analizza SEQ2000..3090:1091 publish completi,
149467 confronti raw/persistito PASS. Byte22→26 aSEQ2624 e ritorno22
aSEQ2627, XOR04, nessun cambio dei bits direzione. A2 e62 osservati
più volte; A6/66 e codice direzione3 assenti. Confermata la variazione
indipendente del bit2 nel raw; combinazioni simultanee ancora non provate.
Range DBC dei bit fari[0|0] conservato; decoder esistente considera il
limite non definito, con qualità1 in tutti i campioni dei due segnali.
Report.

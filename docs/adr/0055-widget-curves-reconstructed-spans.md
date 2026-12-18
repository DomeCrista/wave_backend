# ADR-0055 — Curve continue e ricostruzione visiva nei widget

Data: 2026-10-05. Stato: accepted. Ambito: GUI-009, richiesta utente dopo GUI-008.

L'utente richiede linee dolci senza buchi e rosso graduale sui dati mancanti.
Le sole mini-serie dei widget usano curve monotone Chart.js, senza overshoot
fra campioni, e interpolazione temporale dei punti null tra ancore valide.
Alle estremità viene mantenuta l'ancora disponibile. Uno zero valido rimane
zero; non viene trasformato in assenza. Senza alcuna ancora la serie resta
non disponibile, senza inventare una misura.

Ogni punto ricostruito è marcato nella copia di presentazione. I segmenti
passano dal colore del widget al rosso e viceversa attraverso gradienti
locali; nessuna ricolorazione improvvisa dell'intera serie. Tooltip e testo
segnalano la ricostruzione. Tabelle, valori dei widget, qualità/TTL e API
mantengono i campioni originali. Marcia/enum non cambiano presentazione.

Questa decisione supera il disegno a gradini e i buchi delle mini-serie
GUI-008, anche per GNSS; la curva tra conteggi non è un nuovo dato GNSS.
Il grafico principale Andamento conserva i gap e le serie originali di
ADR-0053. Buffer/lifecycle restano invariati, nessuna animazione dei dati.

Verifica GUI-009.

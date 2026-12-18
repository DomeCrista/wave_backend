# ADR-0049 — CoolAdmin come base obbligatoria della GUI

Data: 2026-10-05. Stato: accettata; avvio successivamente autorizzato,
serie GUI-001..006 completata (seguito in fondo).

## Contesto

L'utente ha aggiunto `cooladmin/` e richiesto di usarlo come motore grafico
dell'interfaccia, mantenendo animazioni e simboli di caricamento. Richiede
icone già presenti, anche provvisorie; fornirà in seguito un iconpack.
La richiesta iniziale autorizzava soltanto work item e riordino documentale.

## Decisione

CoolAdmin è la base di layout, stile, componenti, navigazione e feedback
della futura GUI WAVE. Non ricreare un tema indipendente ispirato al template.
Conservare i comportamenti pertinenti del template, adattandoli agli stati
reali e all'accessibilità; dati e timer demo non diventano logica applicativa.

Usare icone incluse in CoolAdmin, centralizzate per ruolo e accompagnate
da testo/etichette accessibili. Non generare, disegnare o reperire nuove
icone ora. L'iconpack futuro non è prerequisito della migrazione.

Questa decisione sostituisce la direzione grafica custom/mockup di ADR-0046
e della specifica Live precedente, non i suoi vincoli dati, isolamento
Debug/Backup o requisiti cartografici. ADR-0048 resta vigente: riepilogo trip
al posto del twin, fonti e calcoli esistenti, mapping non verificati espliciti.
Le altre due sezioni rimangono non definite.

Il frontend usa le API esistenti; firmware, DBC, contratto, MQTT e DB reale
sono fuori scope. Lacune API dimostrate richiedono un work item separato.

La copia originale viene preservata. Prima di personalizzare, verificare
provenienza, licenza e pipeline: il README cita Pug/SCSS/Vite e LICENSE.md
assenti nella copia. Modificare sorgenti e rigenerare, mai output generati
manualmente. Una pipeline diversa richiede decisione documentata, non
un'eccezione implicita alla regola sui file generati.

## Conseguenze e verifica

Fonte corrente: docs/gui/README.md, serie GUI-001..006.
Gli item erano inizialmente proposti. La pianificazione non autorizza codice, download,
installazioni, prototipi o modifiche ai servizi. Dopo avvio autorizzato,
verificare sorgenti, componenti, dati, animazioni, accessibilità e regressioni.
I precedenti piani e report restano storico con rimando al nuovo mandato.

## Seguito del 2026-10-05

La successiva richiesta utente di iniziare il lavoro GUI autorizza l'avvio
della serie nel suo scope. GUI-001..006 completati.
[ADR-0050](0050-cooladmin-source-build-isolation.md) documenta sorgenti
recuperati e build isolata; i vincoli grafici e dati di questa ADR restano vigenti.
Consegna GUI-006: shell, dati,
feedback, regressione, cartografia e bfcache verificati. Nessun restart/deploy
o DB reale; nuove sezioni e iconpack restano lavori separati.

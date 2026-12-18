# ADR-0050 — Sorgenti CoolAdmin e build isolata

Data: 2026-10-05. Stato: accettata. Integra ADR-0049.

## Contesto

L'utente ha successivamente richiesto di iniziare il lavoro GUI seguendo i
work item. Il limite della precedente fase documentale è superato da questa
richiesta; i vincoli CoolAdmin, dati, icone e dipendenze rimangono vigenti.
GUI-001 ha verificato la copia contro il commit ufficiale
`f0ddef19fa5f9d4b7e18480ac1a9aa3395d4af46`, recuperando la pipeline mancante.

## Decisione

Preservare `cooladmin/` come riferimento originale. Conservare sorgenti,
lockfile, script, configurazione Vite e licenze recuperati senza modifiche
in `gui/cooladmin-upstream/`, identificati dal manifest GUI-001.
Preparare e verificare la build in una directory nuova sotto `.tmp/` con
`tools/verify_gui_template.py`. Pug e Sass generano gli output; Vite serve
solo allo sviluppo. Non introdurre una pipeline alternativa in questo item.

GUI-003 creerà i sorgenti WAVE separati dalla baseline e definirà la
destinazione degli asset generati della sola Live. Non generare sopra la
copia originale e non caricare CoolAdmin nel Debug/Backup. Ogni aggiornamento
futuro della baseline richiede verifica esplicita e nuovo manifest.

## Conseguenze

Due build isolate hanno verificato 35 HTML e due CSS equivalenti normalizzando
CRLF/LF. Sorgenti, licenze e originali sono identificati per SHA-256.
L'integrazione può procedere dalle specifiche GUI-002 senza blocco sorgenti.
Le dipendenze esterne e gli adattamenti dei comportamenti demo restano
espliciti nell'inventario.

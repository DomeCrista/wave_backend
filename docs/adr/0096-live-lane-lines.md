# ADR-0096 — Linee di corsia sul modello 3D

Data: 2026-11-06. Stato: accettato. Richiesta esplicita dell'utente.

## Contesto

L'utente vuole le linee della carreggiata sul modello 3D, che si muovono con la velocità, verdi se valide, con dissolvenza
tra tipi e colori, e fari LED bianco freddo con fascio volumetrico. Il DBC non contiene 0x40B, 0x42B, 0x44B.

## Decisione

- **Segnali** come estensioni backend (`vehicle_signal_extensions.py`), dal database PSA-RE (AEE2010.full, HS1):
  0x42B/0x44B per le linee della corsia (distanza, tipo, validità DAA/LKA), 0x40B per le linee successive.
- **`DISTANCE_TO_LEFT_LINE` non è documentata**: PSA-RE ha solo quella destra in 0x44B (bit `7.7-8.6`). Nei log CAN del repo
  gli stessi bit di 0x42B danno valori positivi tipicamente intorno a 1,5 m, speculari alla destra, e valgono il default `0x1FE`
  esattamente quando la validità DAA è 0. Dedotta dai dati **[D]**.
- **Validità** = validità LKA con dato fresco. Valida: verde. Altrimenti bianca. Senza distanza la linea resta all'ultima posizione nota
  (all'avvio ±1,75 m, posizione nominale non misurata) e sbiadisce.
- **Tipo non determinato** (codice 0, non definito o dato scaduto): la linea non viene disegnata, perché mostrarla continua sarebbe un tratto inventato. La distanza resta nell'elenco testuale (2026-11-06).
- **Proporzione 1:1**: il modello è in metri, le distanze CAN si applicano così come sono. L'elenco mostra la distanza dal fianco dello
  pneumatico (distanza dal centro meno 0,8525 m, cioè carreggiata 1,50 m e pneumatico 205 mm).
- **Asfalto scuro** sotto l'auto, che scorre con la velocità: rende leggibili linee bianche e fasci, e mostra il movimento anche con linee continue.
- **Fari**: coni con opacità legata all'angolo di vista, un'imitazione a basso costo del volume (non ray marching), più pozza di luce a terra.
- **Rendering continuo solo se l'auto si muove** e la card è visibile, a circa 30 fps; da fermo resta su richiesta. Con movimento ridotto la strada non scorre.

## Conseguenze

- Curvatura, derivata della curvatura e angolo di direzione (0x42B/0x44B) sono usati dal 2026-11-06, vedi «Forma delle linee». `0x40B` non ha questi campi: le linee esterne restano diritte.
- Segni e significato di 0x40B sono letti dai log, non provati sull'auto.
- 14 segnali in più salvati a ogni publish quando la telecamera li emette.

## Forma delle linee (2026-11-06)

Definizioni dal report CAN del boot 10818081212844440399 (pagine 99-101 e 110-112), numerazione PSA byte.bit:

| Segnale (LEFT_/RIGHT_LINE_) | Bit PSA | Tipo | Scala | Campo documentato | Invalido / predefinito |
|---|---|---|---|---|---|
| ESTIMATED_CURVATURE | 1.7-2.0 | 16 bit con segno | 0,000002 1/m | ±0,05 | 0x7FFF / 0x7FFE |
| CURVATURE_DERIVATIVE | 3.7-4.0 | 16 bit con segno | 4e-9 1/m² (dedotta dai limiti: 0x7FFE = 0,000131) | ±0,00012 | 0x7FFF / 0x7FFE |
| HEADING_ANGLE | 5.7-6.4 | 12 bit con segno | 0,015° | ±30° | 0x7FF / 0x7FE |

Il predefinito e l'invalido cadono appena fuori dal campo: il decoder li marca fuori campo e il modello li legge come assenti. Su 2783 frame del boot compaiono esattamente quando la linea non c'è (DAA = 0) e mai quando c'è.

Segni, ricavati dai dati **[C]** salvo dove indicato: la curvatura confrontata con la curvatura del percorso GPS ha pendenza −1,0 (sinistra) e −1,3 (destra), cioè stessa scala e segno opposto; il GPS conta le curve a destra come positive, quindi **positivo = verso sinistra**. Nelle curve nette (|curvatura GPS| > 0,003) il segno opposto prevale a destra (29 su 40) ma a sinistra è 23 su 45: campione scarso. La derivata ha il segno della curvatura per costruzione di PSA **[D]**. Angolo di direzione: correlazione debole (−0,12…−0,18 su finestre di 3-6 s) con la deriva della distanza, coerente nelle due linee con «positivo = auto puntata a sinistra della linea»; il segno è **dedotto [D]** e la scala 0,015° non è verificata sul campo. Gli angoli tipici sono piccoli (mediana 0,1°).

Scena: spostamento laterale della linea a s metri davanti all'auto = −tan(angolo)·s + curvatura·s²/2 + derivata·s³/6, con s limitato a ±30 m (fuori campo la forma non esplode). La stessa formula vale dietro l'auto (arco simmetrico). Passaggi con la stessa dissolvenza di 0,4 s della distanza. Con curvatura 0,01 1/m, a 30 m la linea si sposta di 4,5 m (verificato nel browser).

## Sterzo, linee simulate, asfalto che curva, retromarcia (2026-11-06)

**Segnali** (PDF del boot 10818081212844440399, pagine 36-37 e 172-173; il backend decodifica ogni frame presente nel DBC, qualunque ID raccolga il firmware):

| Segnale | Frame | Definizione | Note |
|---|---|---|---|
| `ANGLE` (STEERING_WHEEL_ANGLE) | `0x305` | 16 bit con segno, 0,1°, campo ±780°, `0x7FFF` non valido | il DBC permette ±3276,8: l'estensione limita a ±780, così l'invalido è fuori campo. Osservato ±504…508° (fondo scala) |
| `REVERSE_STATUS` | `0x572` bit 1.1 | 1 = retromarcia inserita | nel boot coincide con `P103_Com_bRevGear` (`0x412`) in 54 frame su 2784, stesse tre finestre **[C]** |

**Segno dello sterzo [C]**: correlazione +0,785 tra angolo e curvatura della strada vista dalla telecamera (761 campioni a più di 25 km/h) e −0,31 con il GPS, che conta le curve a destra come positive: **positivo = sinistra**.

**Ruote.** Fondo scala 508° = 35° alle ruote (rapporto 14,5:1), lineare. Il rapporto non è misurabile con precisione da questo boot (quasi sempre rettilineo: 2035 campioni su 2782 a 0 ± 5°): dalla telecamera esce 33-42:1, ma a velocità di crociera il sottosterzo moltiplica di circa 2,6 l'angolo richiesto (gradiente 3°/g, assunto), il che riporta a 13-16:1, compatibile **[D]**. Ackermann con carreggiata 1,5 m e passo 2,538 m: la ruota interna sterza di più (a fondo scala circa 41° dentro e 30° fuori). Gomma e cerchio sterzano insieme; la rotazione attorno all'asse delle ruote è invariata.

**Linee simulate.** Per ogni linea interna che la telecamera non dà (senza tipo, senza distanza, scaduta) si disegna una linea bianca continua a ±1,75 m, opacità 0,55, visibile fino a circa 34 m, piegata come la traiettoria dello sterzo. Traiettoria: modello a bicicletta con sottosterzo, κ = tan(δ) / (L + 0,0053·v²), poi saturata con 0,04·tanh(κ/0,04): a fondo scala non diventa un cerchio di 3,6 m ma una curva stretta (raggio 25 m) e a 100 km/h un grado di volante resta una curva dolce (raggio oltre 500 m). Le linee esterne senza dato restano nascoste.

**Asfalto.** Le coordinate della texture seguono la traiettoria (distanza laterale e lunghezza d'arco): l'asfalto scorre lungo la curva invece che dritto. Curvatura: media delle linee vere se la telecamera le vede, altrimenti quella dello sterzo.

**Retromarcia.** Con `REVERSE_STATUS` fresco e uguale a 1 si accendono le due luci bianche in basso nel paraurti e una pozza di luce dietro l'auto. Posizione delle lampade stimata sul modello, non misurata sull'auto.

## Percorso previsto, ruote, replay dolce, nebbia ai lati, linee spezzate (2026-11-06)

- **Linee simulate nel replay**: il replay conosce i secondi successivi, quindi le linee che la telecamera non dà seguono il percorso davvero fatto: sterzo e velocità dei 15 s dopo il cursore, integrati con lo stesso modello di `pathCurvature` e adattati con un polinomio `x(z) = c·z²/2 + r·z³/6` (minimi quadrati, partenza nella direzione dell'auto). Le linee finiscono dove finisce il piano (almeno 16 m, al massimo 34); un buco di dati superiore a 3 s, l'auto ferma o meno di 5 m di strada chiudono il piano e si torna allo sterzo attuale. In Live resta lo sterzo di quell'istante. Errore del polinomio sull'arco vero: sotto 0,5 m per le curve normali, 0,4 m a sterzo molto girato (misurato in `car208.test.cjs`).
- **Ruote**: giro esatto della strada (v / raggio 0,32 m), così l'auto non pattina. Prima sopra circa 18 km/h il giro era limitato a 16 rad/s per evitare l'effetto stroboscopico mentre l'asfalto scorreva alla velocità vera. L'opzione «Limitata» ripristina il vecchio tetto. Sopra circa 40-45 km/h le cinque razze sono troppo distanti tra un fotogramma e l'altro e l'occhio le vede rallentare o andare indietro, come una ruota ripresa in video. La gomma ora è dentro il gruppo che gira e ha battistrada e scritta (`205/45 R17 88V`), altrimenti non si vedrebbe girare.
- **Replay dolce**: tra due campioni (circa 1 s) i valori continui (volante, velocità, distanza, curvatura, derivata e angolo delle linee, posizione GPS, valori della scheda «Valori al cursore») vanno in linea retta dall'uno al successivo; quelli a gradini (portiere, luci, cinture, tipo di linea) cambiano al campione. Mai oltre 2 s, mai attraverso un buco, un cambio di segmento o di boot, mai verso un valore non valido. L'età resta quella dell'ultimo dato vero.
- **Nebbia ai lati e forma**: tre forme. Ellittica: distanza avanti/dietro e distanza ai lati sono i semiassi; circolare: un solo raggio, il più corto dei due; rettangolare: un riquadro. La nebbia comincia a metà distanza ed è piena alla distanza. Con la nebbia ai lati l'asfalto arriva fin dove arriva la nebbia; senza, resta la striscia di sempre (12 m), quindi l'aspetto predefinito non cambia. Verificata con test sulla geometria e sui parametri passati allo shader; non vista a schermo (nella card stretta si inquadrano pochi metri ai lati).
- **Linee «spezzate» in lontananza**: oltre 60 m lo spostamento laterale veniva congelato, quindi in curva la parte lontana della linea ripartiva dritta. Sul viaggio del 3/11 la direzione cambiava di colpo fino a 24° in quel punto (in 54 campioni su 1785 oltre 10°, in 12 oltre 20°), cioè nelle curve di raggio circa 150 m. Ora il polinomio arriva a 120 m e oltre prosegue lungo la tangente: nessun salto di posizione né di direzione. **Causa individuata dai numeri, non riconosciuta in un fotogramma identico al tuo screenshot.**

## Linee senza spigoli e assetto della vettura (2026-11-06)

- **Linee «a spezzata»**: la mesh di ogni linea aveva un vertice ogni 2 m (circa 100 px accanto all'auto): in curva stretta ogni tratto era un segmento dritto con uno spigolo. Ora un vertice ogni 0,5 m (`LINE_VERTICES_PER_M`). Verificato a schermo su volante a fondo corsa.
- **L'auto «ferma» mentre il mondo gira**: la scocca ora si inclina e il mondo no (asfalto, linee, ombre sono in un gruppo `ground` separato): beccheggio (frenata = muso giù, accelerazione = muso su, più un piccolo contributo del jerk), rollio verso l'esterno in curva (accelerazione laterale = v²·curvatura) e imbardata della telecamera (la vettura appare girata verso la curva di 0,4 s × velocità di imbardata, il mondo ruota con lei). Tutto smorzato (~0,25 s), limitato a 2,9° di beccheggio e rollio, 17° di imbardata, azzerato da fermo, in pausa e con «riduci movimento».
- **Dati della vettura**: accelerazione longitudinale `ACCEL_LONGI_ROUES` (0x38D, ABS, m/s², 6,32 = non disponibile) letta nel replay (`VEHICLE_SIGNALS`) e in Live; se manca si usa la pendenza della velocità (finestra ±0,4 s). Il jerk è la sua derivata. L'accelerazione laterale non è nel DBC: è calcolata da velocità e curvatura dello sterzo. **[V]** non verificato se i viaggi già registrati contengano 0x38D nei frame snapshot; i coefficienti (0,006 rad per m/s², 0,0045 rad per m/s² laterale) sono scelti a occhio, non misurati.

## Riflessi calcolati per pixel e configurazione della card (2026-11-06)

**Riflessi.** Nei materiali di carrozzeria, plastiche, cromature e vetri (`onBeforeCompile`) ogni pixel segue il raggio riflesso fino alla strada e valuta lì le linee, con posizione, curva, schema, colore e scorrimento di quelle vere. La sfocatura cresce con la ruvidità del materiale e con la distanza del punto colpito; il trasparente, quasi liscio, mostra i tratti distinti. Il contributo entra come radianza nell'illuminazione, quindi la riflettanza segue la fisica del materiale. Nessun passaggio di disegno in più: si muove come le linee e il mondo dei riflessi si ridisegna solo quando cambia la luce. Limite: è il riflesso della sola strada, l'auto non si fa ombra da sé in quel calcolo.

**Configurazione.** Finestra aperta da «Configurazione…» nel menu della card, condivisa tra Live e dettaglio viaggio, salvata nel browser (`wave.car3d.settings`). Ogni valore salvato passa da `normalizeSettings`: sconosciuto o fuori campo torna al predefinito.

| Voce | Valori | Effetto |
|---|---|---|
| Qualità dei riflessi | spenti, bassa, media, alta | bassa: linee interne senza tratteggio; media: con tratteggio; alta: anche le linee esterne |
| Qualità della luce ambientale | bassa, media, alta | risoluzione del mondo dei riflessi, softbox, sole, trasparente (prima unita ai riflessi) |
| Modello della vettura | da `gui/wave/src/car-models.json` | caricato con la pagina: cambiarlo ricarica. Oggi c'è un solo modello |
| Colore delle linee | 6 colori | continua (anche doppia e bordo strada), tratteggiata, muro; ciascuna con LKA disponibile o no. Le linee simulate usano «continua, LKA non disponibile» |
| Texture dell'asfalto | liscia, asfalto, granulare, cemento, sterrato | procedurali, nessun file |
| Distanza della strada | 40-300 m (120) | asfalto e linee sfumano in proporzione, la camera si adegua |
| Distanza della nebbia | 20-400 m (400 = nessuna) | da metà distanza al valore, misurata dall'auto: copre strada e linee verso il colore dell'orizzonte, mai l'auto, e non cambia con lo zoom |

Ora del giorno, risoluzione e ombre restano nel menu rapido.

**Limite sui modelli.** Geometrie specifiche della 208 (cerniere, centri ruota, passo, supporti targa) sono nel codice: un secondo modello deve avere le stesse parti e queste misure vanno rese parametriche prima di aggiungerlo.

## Strada lunga e riflessi (2026-11-06)

- **Strada**: 240 m (prima 60), l'asfalto sfuma tra 60 e 120 m davanti all'auto e le linee tra 70 e 110 m; la camera arriva a 300 m. Prima l'asfalto spariva a 11-27 m e il cielo dell'orizzonte sembrava una foschia davanti all'auto. La portata della forma delle linee sale da 30 a 60 m.
- **Riflessi delle linee sulla carrozzeria**: vedi «Riflessi calcolati per pixel», che sostituisce la prima versione (strisce nel mondo dei riflessi, ridisegnate 4 volte al secondo: andavano a scatti e non mostravano il tratteggio).

## Verifica sul boot 10818081212844440399 (2026-11-06)

2783 frame (3/11, 47 min), decodificati con le definizioni attuali: distanza sinistra +1,09…+1,46 m, destra −1,4…−3,3 m, somma compatibile con una corsia di 3 m. Il valore 8,16 m (`0x1FE`) compare quando la telecamera non vede la linea (67% dei campioni) e coincide con DAA = 0. La mappa di bit vale per entrambe le linee: byte 6 b3..b1 = tipo, b0 = validità DAA; byte 7 + byte 8 b7..b6 = distanza; byte 8 b5 = validità LKA. Tipo osservato a sinistra 1/2/3, a destra 1/2 (raramente 3 e 5). `0x40B` ha DLC 4 su questa auto, in ogni frame, e valore costante `7f9fe000` (= nessun dato): la definizione da 8 byte lo scartava come `short_dlc`; ora è da 4 byte.

const {test}=require('node:test');
const assert=require('node:assert/strict');
const N=require('../../gui/wave/src/notifications.js');
const B=require('../../gui/wave/src/notify-bell.js');

test('rule description uses the Italian condition wording, unit and decimal comma',()=>{
  assert.equal(N.describeRule({metric_label:'Temperatura ESP32',operator:'>',threshold:70,unit:'°C'}),'Temperatura ESP32 maggiore di 70 °C');
  assert.equal(N.describeRule({metric_label:'Tensione modulo SIM',operator:'<',threshold:3.55,unit:'V'}),'Tensione modulo SIM minore di 3,55 V');
  assert.equal(N.describeRule({metric_label:'Riavvio anomalo ESP32',operator:'>=',threshold:1,unit:''}),'Riavvio anomalo ESP32 almeno 1');
});
test('repeat labels and badge text',()=>{
  assert.equal(N.cooldownLabel(0),'una sola volta per superamento');
  assert.equal(N.cooldownLabel(1200),'ogni 20 minuti finché persiste');
  assert.equal(B.badgeText(3),'3');assert.equal(B.badgeText(100),'99+');
});

test('channel text explains how to enable Telegram, and reports queue, links and the last error',()=>{
  assert.match(N.channelText({enabled:false}),/WAVECAR_TELEGRAM_TOKEN/);
  assert.match(N.channelText(null),/non configurato/);
  const text=N.channelText({enabled:true,pending:2,failed:1,dropped:0,public_link:true,lan_link:false,last_error:'HTTP 500'});
  assert.equal(text,'Canale attivo · 2 in coda · 1 non consegnati · link fuori casa impostato · link a casa mancante. Ultimo errore: HTTP 500');
  assert.match(N.channelText({enabled:true,pending:0,failed:0,dropped:3,public_link:true,lan_link:true}),/3 scartati/);
});
test('parameter labels exist for the watchdog settings',()=>{
  assert.match(N.PARAM_LABEL.silence_s,/Silenzio/);assert.match(N.PARAM_LABEL.grace_s,/Tolleranza/);
});

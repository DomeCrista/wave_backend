// Capture README screenshots of the Next GUI (desktop + mobile) with headless Edge/Chrome over CDP.
// Usage: node tools/capture_screenshots.cjs <base-url> <user> <password> <out-dir> [trip-id]
// Needs Edge or Chrome installed and a running backend (see tools/demo_seed.py for demo data).
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const [base, user, password, outDir, tripArg] = process.argv.slice(2);
if (!password) { console.error('usage: node tools/capture_screenshots.cjs <base-url> <user> <password> <out-dir> [trip-id]'); process.exit(2); }
const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
const exe = process.env.BROWSER || BROWSERS.find(p => fs.existsSync(p));
if (!exe) { console.error('no Chromium-based browser found (set BROWSER=<path>)'); process.exit(2); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PAGES = [['home', 'home', 4000], ['live', 'live', 9000], ['trips', 'trips', 6000], ['trip', `trip/${tripArg || 1}`, 14000],
  ['replay', `trip/${tripArg || 1}`, 12000, 'Replay'], ['charts', `trip/${tripArg || 1}`, 8000, 'Grafici'], ['costs', 'spese', 5000], ['more', 'more', 4000], ['calendar', 'calendario', 5000], ['trophies', 'traguardi', 5000],
  ['assistant', 'assistant', 5000], ['system', 'system', 5000], ['guide', 'guida', 4000]];
const VIEWPORTS = {desktop: {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false},
  mobile: {width: 375, height: 812, deviceScaleFactor: 2, mobile: true}};

(async () => {
  fs.mkdirSync(outDir, {recursive: true});
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-shots-'));
  spawn(exe, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--enable-gpu', '--use-angle=d3d11', '--force_high_performance_gpu',
    '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank'], {windowsHide: true, stdio: 'ignore'});
  const endpoint = await (async () => {
    const file = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 80; i++) {
      if (fs.existsSync(file)) { const p = fs.readFileSync(file, 'utf8').split('\n').map(x => x.trim()).filter(Boolean); if (p.length >= 2) return `ws://127.0.0.1:${p[0]}${p[1]}`; }
      await sleep(250);
    }
    throw new Error('DevToolsActivePort not found');
  })();
  const socket = new WebSocket(endpoint); await once(socket, 'open');
  let id = 0; const pending = new Map();
  socket.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const {resolve, reject} = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } });
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const r = {id: ++id, method, params}; if (sessionId) r.sessionId = sessionId; pending.set(id, {resolve, reject}); socket.send(JSON.stringify(r)); });
  const {targetId} = await call('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await call('Target.attachToTarget', {targetId, flatten: true});
  await call('Page.enable', {}, sessionId); await call('Runtime.enable', {}, sessionId);
  const go = async url => { await call('Page.navigate', {url}, sessionId); await sleep(1500); };
  const evaluate = async expression => (await call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, sessionId)).result.value;
  await go(`${base}/next/login`);
  const status = await evaluate(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:${JSON.stringify(user)},password:${JSON.stringify(password)},remember:true})}).then(r=>r.status)`);
  if (status !== 200) throw new Error('login failed: ' + status);
  for (const [vp, metrics] of Object.entries(VIEWPORTS)) {
    await call('Emulation.setDeviceMetricsOverride', metrics, sessionId);
    if (metrics.mobile) await call('Emulation.setTouchEmulationEnabled', {enabled: true}, sessionId);
    for (const [name, hash, wait, tab] of PAGES) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(name)) continue;
      await go(`${base}/next/app/#${hash}`);
      await evaluate('location.reload()').catch(() => {}); await sleep(tab ? 4000 : wait);
      if (tab) { await evaluate(`[...document.querySelectorAll('button,a,[role=tab]')].find(e => e.textContent.trim().endsWith(${JSON.stringify(tab)}))?.click()`); await sleep(wait); }
      const {data} = await call('Page.captureScreenshot', {format: 'png'}, sessionId);
      const file = path.join(outDir, `${vp}-${name}.png`);
      fs.writeFileSync(file, Buffer.from(data, 'base64')); console.log('saved', file);
    }
  }
  socket.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });

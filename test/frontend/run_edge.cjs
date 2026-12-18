// Offline CDP runner with an exact CSS viewport, using Node standard modules.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const [url, width, height, profile, attribute, screenshot] = process.argv.slice(2);
const browser = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let socket, browserLog = '';
browser.stderr.on('data', chunk => { browserLog += chunk; });
const watchdog = setTimeout(() => { process.stderr.write('Edge watchdog timeout: ' + browserLog.slice(-2000)); browser.kill(); process.exitCode = 1; }, 55000);
(async () => {
  const endpoint = await new Promise((resolve, reject) => {
    let stderr = '';
    browser.stderr.on('data', chunk => {
      stderr += chunk;
      const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) resolve(match[1]);
    });
    browser.once('error', reject);
    browser.once('exit', code => reject(new Error(`Edge exited ${code} before CDP opened: ${stderr.slice(-1000)}`)));
  });
  socket = new WebSocket(endpoint); await once(socket, 'open');
  let id = 0; const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (!pending.has(message.id)) return;
    const {resolve,reject} = pending.get(message.id); pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error))); else resolve(message.result);
  });
  const call = (method, params = {}, sessionId) => new Promise((resolve,reject) => {
    const request = {id:++id,method,params}; if (sessionId) request.sessionId=sessionId;
    pending.set(id,{resolve,reject}); socket.send(JSON.stringify(request));
  });
  const { targetId } = await call('Target.createTarget', {url:'about:blank'});
  const { sessionId } = await call('Target.attachToTarget', {targetId,flatten:true});
  await call('Emulation.setDeviceMetricsOverride', {width:Number(width),height:Number(height),deviceScaleFactor:1,mobile:false}, sessionId);
  await call('Page.navigate',{url},sessionId);
  for (let attempts=0;attempts<250;attempts++) {
    const result = await call('Runtime.evaluate', {expression:`document.body?.hasAttribute(${JSON.stringify(attribute)})`,returnByValue:true},sessionId);
    if (result.result.value) break;
    if (attempts===249) throw Error('Page did not finish verification');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  const result = await call('Runtime.evaluate',{expression:'document.documentElement.outerHTML',returnByValue:true},sessionId);
  process.stdout.write(result.result.value);
  if(screenshot){const {data}=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false},sessionId);
    require('node:fs').writeFileSync(screenshot,Buffer.from(data,'base64'));}
  const exited = once(browser,'exit');
  await call('Browser.close'); await exited;
})().catch(error => { process.stderr.write(String(error)); process.exitCode=1; browser.kill(); })
  .finally(() => { clearTimeout(watchdog); if(socket) socket.close(); });

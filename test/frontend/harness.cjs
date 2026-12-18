const fs = require('node:fs');
const vm = require('node:vm');
function setup({ render = false } = {}) {
  const nodes = new Map();
  function node() { return { textContent: '', className: '', children: [], disabled: false, style:{},
    classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, addEventListener() {},
    append(...items) { this.children.push(...items); }, replaceChildren() { this.children = []; },
    querySelector() { return node(); }, previousElementSibling: { classList: { toggle() {} } } }; }
  const requests = [];
  const timers = [];
  const context = vm.createContext({ console, URLSearchParams, DOMException, performance, AbortController,
    setTimeout(fn, delay) { timers.push({fn, delay}); return timers.length; }, clearTimeout() {}, setInterval() {}, Option: function(text, value) { this.text = text; this.value = value; },
    document: { body: node(), createElement: node, getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id);
    } }, window: { addEventListener() {}, prompt: () => 'Updated', confirm: () => true },
    fetch(url, options) { return new Promise((resolve, reject) => requests.push({ url, options, reject,
      reply(body) { resolve({ ok: true, json: async () => body }); } })); } });
  const source = fs.readFileSync('backend/static/app.js', 'utf8').split('byId("refresh-button").addEventListener')[0];
  vm.runInContext(source + '\n globalThis.app = { state, pollLive, setView, changeDevice, loadDevices, loadTrips, selectTrip, moveIndex, refreshArchive, renameTrip, deleteTrip, renderSummary, mobileNetworkCards, renderMobileNetwork, formatSignalValue, requestJson, fetchAll, appendLiveTrackPoint, renderMap, renderCurrent, replayTiming, schedulePlaybackStep, togglePlayback, renderLiveBanner, observationUint, observationTime, radio, resetRadio, radioQuality, radioSignal, normalizeRadio, radioLosses, radioX, loadRadio, syncRadio, renderRadio };', context);
  if (!render) vm.runInContext('renderCurrent = () => {}; renderTrips = () => {}; renderTripHeader = () => {}; renderTimeline = () => {};', context);
  const app = context.app;
  app.state.deviceId = 'A'; app.state.devices = [{device_id: 'A'}, {device_id: 'B'}];
  app.state.catalogLoaded = true;
  return { app, requests, nodes, context, timers };
}
module.exports = { setup };

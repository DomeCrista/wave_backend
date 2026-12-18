/* Live home (WI-125): scelta vista Ultimo viaggio / In diretta, notifica di viaggio iniziato,
   barre di stato del sistema. Riceve i dati da live.js tramite WaveHome.update(). */
(() => {
  'use strict';
  const SETTLE_MS = 3000, TOAST_MS = 45000;
  // Dopo la fine di un viaggio in diretta il riepilogo si riprova con attese crescenti finché compare il viaggio nuovo (s).
  const REFRESH_AFTER_TRIP_S = [5, 20, 60, 180, 600, 1200];
  // Il riepilogo mostra solo viaggi conclusi: quello ancora in corso resta alla vista «In diretta».
  const FINAL_STATES = new Set(['COMPLETED', 'PARTIAL']);
  const pickFinalTrip = items => (items || []).find(i => FINAL_STATES.has(i.state)) || null;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const finite = v => typeof v === 'number' && Number.isFinite(v);
  const fmt = (v, d = 1) => finite(v) ? v.toLocaleString('it-IT', {maximumFractionDigits: d}) : 'Non disponibile';

  // Un viaggio è "in corso" quando l'ESP sta inviando dati (online = ultimo publish ≤ 2 s). [D]
  const tripInProgress = sample => !!(sample && sample.hasSnapshot && sample.online);

  function formatDuration(ms) {
    if (!finite(ms)) return 'Non disponibile';
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`;
  }
  const tripTime = us => us ? new Date(Number(us) / 1000).toLocaleString('it-IT') : 'Data non disponibile';

  // Tono e percentuale di ogni barra di stato. Ritorna {pct,tone,value,detail}.
  const levelTone = (level, muted) => muted ? 'muted' : level >= 4 ? 'ok' : level >= 1 ? 'warn' : 'bad';
  function healthMeters(s) {
    const online = tripInProgress(s), out = {};
    out.esp = !s.hasSnapshot ? {pct: 0, tone: 'muted', value: 'In attesa', detail: 'Nessun dato ricevuto'} :
      online ? {pct: 100, tone: 'ok', value: 'Online', detail: `Ultimo dato ${formatDuration(s.elapsed)} fa`} :
        {pct: 0, tone: 'muted', value: 'Offline', detail: `Ultimo dato ${formatDuration(s.elapsed)} fa`};
    const b = s.backend;
    out.backend = !b ? (s.settled ? {pct: 0, tone: 'bad', value: 'Non raggiungibile', detail: 'Health non disponibile'} :
        {pct: 0, tone: 'muted', value: 'In attesa', detail: 'Verifica in corso'}) :
      b.status === 'ok' ? {pct: 100, tone: 'ok', value: 'Operativo', detail: 'HTTP raggiungibile'} :
        {pct: 50, tone: 'warn', value: 'Degradato', detail: 'HTTP raggiungibile, servizio parziale'};
    const q = b?.mqtt;
    out.mqtt = !q ? {pct: 0, tone: 'muted', value: 'In attesa', detail: 'Stato broker non noto'} :
      !q.enabled ? {pct: 0, tone: 'muted', value: 'Non attivo', detail: 'Ricezione MQTT non configurata'} :
        q.healthy ? {pct: 100, tone: 'ok', value: 'Connesso', detail: 'Broker raggiungibile e sottoscritto'} :
          {pct: 0, tone: 'bad', value: 'Non connesso', detail: 'Broker non raggiungibile o sottoscrizione assente'};
    const g = s.gps;
    // Qualità combinata (HDOP, satelliti, tipo di fix, PDOP, costellazioni, età) calcolata da LiveModel.gps; senza punteggio resta il livello a tacche.
    out.gps = !g ? {pct: 0, tone: 'muted', value: '—', detail: 'In attesa'} : finite(g.score) ?
      {pct: clamp(g.score, 0, 100), tone: g.muted ? 'muted' : !g.valid || g.score < 40 ? 'bad' : g.score < 70 ? 'warn' : 'ok',
        value: g.word ? `${g.label} · ${g.word}` : g.label, detail: g.detail} :
      {pct: clamp((g.level || 0) * 20, 0, 100), tone: levelTone(g.level || 0, g.muted), value: g.label, detail: g.detail};
    const n = s.network;
    out.mobile = !n ? {pct: 0, tone: 'muted', value: '—', detail: 'In attesa'} :
      {pct: clamp((n.level || 0) * 20, 0, 100), tone: levelTone(n.level || 0, n.muted), value: n.strength, detail: n.label};
    const qd = s.quality, pct = qd && qd.total ? Math.round(qd.fresh / qd.total * 100) : 0;
    out.quality = !s.hasSnapshot ? {pct: 0, tone: 'muted', value: '—', detail: 'Nessun dato ricevuto'} :
      {pct, tone: !online ? 'muted' : pct >= 80 ? 'ok' : pct >= 40 ? 'warn' : 'bad', value: `${pct}%`,
        detail: online ? `${qd.fresh} di ${qd.total} misure principali aggiornate` : 'Dati scaduti · ESP offline'};
    return out;
  }
  function overall(meters) {
    const tones = Object.values(meters).map(m => m.tone);
    if (meters.esp.tone === 'muted' && meters.esp.value === 'Offline') return ['ESP offline', 'status--process'];
    if (tones.includes('bad')) return ['Da controllare', 'status--denied'];
    if (tones.includes('warn')) return ['Parziale', 'status--process'];
    if (tones.every(t => t === 'muted')) return ['In attesa', 'status--process'];
    return ['Tutto operativo', 'status--approved'];
  }

  const api = {tripInProgress, healthMeters, overall, formatDuration, levelTone, pickFinalTrip};
  if (typeof document === 'undefined') { if (typeof module !== 'undefined') module.exports = api; return; }

  const $ = id => document.getElementById(id);
  const node = (tag, text, cls) => {const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n;};
  let ltLayout = null;
  const setDetails = on => {$('lt-route-card').hidden = !on; $('lt-side-card').hidden = !on;};
  const state = {mode: null, settled: false, since: performance.now(), deviceId: '', knownKey: '', wasOnline: null,
    token: 0, loadedFor: '', shownId: null, shownVersion: null, controller: null, toastTimer: null, reloadTimers: [], lastRender: {}};

  function setMode(mode, byUser) {
    state.mode = mode;
    const live = mode === 'live';
    $('last-trip-view').hidden = live; $('live-stream-view').hidden = !live; $('live-home-skeleton').hidden = true;
    for (const [id, on] of [['mode-tab-summary', !live], ['mode-tab-live', live]]) {
      $(id).setAttribute('aria-selected', String(on)); $(id).tabIndex = on ? 0 : -1;
    }
    const health = $('system-health');   // secondaria: stesso posto in entrambe le viste, sotto il blocco principale
    if (live) $('live-layout').append(health); else $('lt-layout').append(health);
    const layout = window.LiveDashboard?.layout; if (!live) layout?.setEditing(false); else {layout?.apply(); ltLayout?.setEditing(false);}
    if (!live) ltLayout?.apply();
    if (live) {hideToast(); state.knownKey = state.lastKey || state.knownKey; window.dispatchEvent(new Event('resize'));}
    else if (state.loadedFor !== state.deviceId) loadLast();
    if (byUser) $(live ? 'mode-tab-live' : 'mode-tab-summary').focus({preventScroll: true});
  }

  function hideToast() {
    clearTimeout(state.toastTimer); const t = $('trip-start-toast');
    t.classList.remove('is-visible'); t.hidden = true;
  }
  function offerStart(key) {
    state.knownKey = key; const t = $('trip-start-toast');
    t.hidden = false; requestAnimationFrame(() => t.classList.add('is-visible'));
    clearTimeout(state.toastTimer); state.toastTimer = setTimeout(hideToast, TOAST_MS);
  }

  function renderMeters(meters) {
    for (const [key, m] of Object.entries(meters)) {
      const sig = `${m.pct}|${m.tone}|${m.value}|${m.detail}`;
      if (state.lastRender[key] === sig) continue;
      state.lastRender[key] = sig;
      const li = document.querySelector(`[data-health="${key}"]`); if (!li) continue;
      li.className = `health-meter is-${m.tone}`;
      li.querySelector('.health-meter__value').textContent = m.value;
      li.querySelector('.health-meter__detail').textContent = m.detail;
      li.querySelector('.progress-bar').style.width = `${m.pct}%`;
      const bar = li.querySelector('.progress'); bar.setAttribute('aria-valuenow', String(m.pct)); bar.setAttribute('aria-valuetext', `${m.value} · ${m.detail}`);
    }
    const [text, cls] = overall(meters), badge = $('health-overall');
    if (badge.textContent !== text) {badge.textContent = text; badge.className = `m-badge tag ${cls}`;}
  }

  function update(s) {
    renderMeters(healthMeters(s));
    const online = tripInProgress(s);
    $('mode-tab-live').closest('.live-mode').classList.toggle('is-live', online);
    if (s.deviceId !== state.deviceId) {
      state.deviceId = s.deviceId; state.settled = false; state.since = performance.now();
      state.knownKey = ''; state.wasOnline = null; state.shownId = null; state.shownVersion = null; cancelRefresh(); hideToast(); loadLast();
    }
    state.lastKey = s.tripKey;
    if (!state.settled && (s.settled || performance.now() - state.since > SETTLE_MS)) {
      state.settled = true; state.knownKey = s.tripKey;
      setMode(online ? 'live' : 'summary', false);
    }
    if (state.settled) {
      if (state.mode === 'summary' && online && s.tripKey && s.tripKey !== state.knownKey) offerStart(s.tripKey);
      if (state.wasOnline === true && !online) {
        scheduleRefresh();
      }
    }
    state.wasOnline = online;
  }

  // ---- Riepilogo ultimo viaggio -------------------------------------------------------------------
  const request = async (path, signal) => {
    const r = await fetch(path, {signal, cache: 'no-store', headers: {Accept: 'application/json'}});
    if (!r.ok) throw Error(`HTTP ${r.status}`); return r.json();
  };
  // ---- Card KPI personalizzabili ----------------------------------------------------------------
  // Ogni card legge il riepilogo del viaggio (s) e/o la panoramica (o, arriva dopo); `needs: 'o'` mostra uno scheletro finché manca.
  const ctx = {s: null, o: null};
  const num = (v, d = 1) => finite(v) ? v.toLocaleString('it-IT', {maximumFractionDigits: d}) : '—';
  const NB = ' ';
  const peak = (v, unit, d) => {
    if (!finite(v)) return NB;
    const i = node('i', undefined, 'fa-solid fa-arrow-trend-up'); i.setAttribute('aria-hidden', 'true');
    return [i, document.createTextNode(' picco '), node('strong', `${num(v, d)} ${unit}`)];
  };
  const byType = (s, type) => Object.values(s.maneuvers?.by_type?.[type] || {}).reduce((a, b) => a + b, 0);
  const strong = (s, type) => s.maneuvers?.by_type?.[type]?.HIGH ?? 0;
  const strongAll = s => Object.keys(s.maneuvers?.by_type || {}).reduce((a, t) => a + strong(s, t), 0);
  const maneuverTile = (id, label, glyph, color, type) => ({id, label, glyph, color, group: 'Manovre',
    fill: s => ({text: String(byType(s, type)), unit: byType(s, type) === 1 ? 'manovra' : 'manovre', sub: `${strong(s, type)} forti`})});
  const clockTime = (s, key) => {
    const us = s.clock?.[key]; if (!us) return null;
    const d = new Date(Number(us) / 1000); return Number.isNaN(d.getTime()) ? null : d;
  };
  const hhmm = d => d ? d.toLocaleTimeString('it-IT', {hour: '2-digit', minute: '2-digit'}) : '—';
  const TRIP_TILES = [
    {id: 'distance', label: 'Distanza', glyph: 'fa-route', color: 'c1', group: 'Percorso', fill: s => ({text: num(s.distance_km, 2), unit: 'km', sub: NB})},
    {id: 'duration', label: 'Durata', glyph: 'fa-clock', color: 'c2', group: 'Percorso', fill: s => ({text: formatDuration(s.duration_ms), sub: NB})},
    {id: 'start', label: 'Partenza', glyph: 'fa-flag', color: 'c3', group: 'Percorso',
      fill: s => {const d = clockTime(s, 'utc_start_us'); return {text: hhmm(d), sub: d ? d.toLocaleDateString('it-IT') : NB};}},
    {id: 'end', label: 'Arrivo', glyph: 'fa-flag-checkered', color: 'c4', group: 'Percorso',
      fill: s => {const d = clockTime(s, 'utc_end_us'); return {text: hhmm(d), sub: d ? d.toLocaleDateString('it-IT') : NB};}},
    {id: 'gps_points', label: 'Posizioni GPS', glyph: 'fa-location-dot', color: 'c1', group: 'Percorso', needs: 'o',
      fill: (s, o) => ({text: num(o.route?.points, 0), unit: 'posizioni', sub: 'Percorso osservato'})},
    {id: 'speed', label: 'Velocità media', glyph: 'fa-gauge-high', color: 'c3', group: 'Guida', needs: 'o',
      fill: (s, o) => ({text: num(o.speed_mean_kmh, 1), unit: 'km/h', sub: peak(o.speed_max_kmh, 'km/h', 1)})},
    {id: 'speed_max', label: 'Velocità massima', glyph: 'fa-gauge-simple-high', color: 'c4', group: 'Guida',
      fill: s => ({text: num(s.speed_max_kmh, 0), unit: 'km/h', sub: NB})},
    {id: 'rpm', label: 'Regime medio', glyph: 'fa-gears', color: 'c4', group: 'Guida', needs: 'o',
      fill: (s, o) => ({text: num(o.rpm_mean, 0), unit: 'rpm', sub: peak(o.rpm_max, 'rpm', 0)})},
    {id: 'fuel', label: 'Litri consumati', glyph: 'fa-gas-pump', color: 'c1', group: 'Consumi', needs: 'o',
      fill: (s, o) => ({text: num(o.fuel?.liters, 2), unit: 'L', sub: 'Stima del modello utente'})},
    {id: 'l100', label: 'Consumo medio', glyph: 'fa-droplet', color: 'c2', group: 'Consumi', needs: 'o',
      fill: (s, o) => ({text: num(o.fuel?.l_per_100km, 1), unit: 'L/100 km', sub: peak(o.fuel?.peak_l_per_100km, 'L/100 km', 1)})},
    {id: 'l_per_h', label: 'Consumo orario medio', glyph: 'fa-hourglass-half', color: 'c3', group: 'Consumi', needs: 'o',
      fill: (s, o) => ({text: finite(o.fuel?.liters) && o.duration_seconds > 0 ? num(o.fuel.liters / (o.duration_seconds / 3600), 2) : '—', unit: 'L/h', sub: NB})},
    {id: 'fuel_coverage', label: 'Copertura stima consumi', glyph: 'fa-list-check', color: 'c4', group: 'Consumi', needs: 'o',
      fill: (s, o) => ({text: num(o.fuel?.coverage_percent, 0), unit: '%', sub: 'Durata con stima valida'})},
    {id: 'maneuvers', label: 'Manovre', glyph: 'fa-bolt', color: 'c2', group: 'Manovre',
      fill: s => ({text: String(s.maneuvers?.total ?? 0), sub: `${strongAll(s)} forti`})},
    maneuverTile('brakes', 'Frenate', 'fa-arrow-down', 'c4', 'BRAKING'),
    maneuverTile('accels', 'Accelerazioni', 'fa-arrow-up', 'c3', 'ACCELERATION'),
    maneuverTile('steers', 'Sterzate', 'fa-arrows-left-right', 'c2', 'STEERING'),
    maneuverTile('jerks', 'Strattoni', 'fa-bolt-lightning', 'c1', 'JERK'),
    {id: 'maneuvers_100km', label: 'Manovre ogni 100 km', glyph: 'fa-ruler-horizontal', color: 'c4', group: 'Manovre',
      fill: s => ({text: finite(s.distance_km) && s.distance_km > 0 ? num((s.maneuvers?.total ?? 0) / s.distance_km * 100, 0) : '—', sub: NB})},
    {id: 'incomplete', label: 'Manovre con dati incompleti', glyph: 'fa-triangle-exclamation', color: 'c3', group: 'Manovre',
      fill: s => ({text: String(s.maneuvers?.data_incomplete ?? 0), sub: `${s.maneuvers?.missed_samples ?? 0} campioni persi`})},
    {id: 'score', label: 'Drive Score', glyph: 'fa-trophy', color: 'c4', group: 'Qualità',
      fill: s => ({text: s.score_v2?.overall == null ? '—' : num(s.score_v2.overall, 0), sub: s.score_v2?.overall == null ? (s.score_v2?.label || 'Non valutabile') : 'Modello v2'})},
    {id: 'coverage', label: 'Copertura dati', glyph: 'fa-shield-halved', color: 'c2', group: 'Qualità',
      fill: s => ({text: num(s.coverage_percent, 0), unit: '%', sub: 'Durata con dati osservati'})},
    {id: 'observed', label: 'Tempo osservato', glyph: 'fa-eye', color: 'c1', group: 'Qualità',
      fill: s => ({text: finite(s.observed_seconds) ? formatDuration(s.observed_seconds * 1000) : '—', sub: NB})},
    {id: 'observations', label: 'Osservazioni', glyph: 'fa-database', color: 'c3', group: 'Qualità',
      fill: s => ({text: num(s.observations, 0), sub: NB})},
    {id: 'can', label: 'Dati CAN', glyph: 'fa-microchip', color: 'c2', group: 'Qualità',
      fill: s => ({text: s.has_can ? 'Osservati' : 'Assenti', sub: s.capture_status ? String(s.capture_status).replace(/_/g, ' ') : NB})}];
  // Card KPI dell'ultimo viaggio: ognuna è una sezione indipendente della griglia (le prime otto visibili, le altre aggiungibili).
  const LT_DEFAULT = ['distance', 'duration', 'speed', 'rpm', 'fuel', 'l100', 'maneuvers', 'score'];
  const LT_ORDER = [...LT_DEFAULT, ...TRIP_TILES.map(t => t.id).filter(id => !LT_DEFAULT.includes(id))];
  const ltCards = new Map();
  for (const id of LT_ORDER) {
    const t = TRIP_TILES.find(x => x.id === id), n = window.WaveTileBoard.makeCard({color: t.color, glyph: t.glyph, label: t.label, subClass: 'stat-card__sub'});
    n.card.id = `lt-kpi-${id}`; n.card.classList.add('lt-kpi'); $('lt-layout').append(n.card); ltCards.set(id, n);
  }
  const LT_LAYOUT = [
    ...LT_ORDER.map((id, n) => {const t = TRIP_TILES.find(x => x.id === id);
      return {id: `kpi-${id}`, el: `lt-kpi-${id}`, label: t.label, glyph: t.glyph, group: `Card · ${t.group}`, x: (n % 4) * 3, y: 3 + 2 * Math.floor(n / 4), w: 3, h: 2, minW: 2, minH: 2, off: n >= LT_DEFAULT.length};}),
    {id: 'head', el: 'lt-head-card', label: 'Titolo del viaggio', glyph: 'fa-flag-checkered', group: 'Viaggio', x: 0, y: 0, w: 12, h: 3, minW: 3, minH: 2},
    {id: 'route', el: 'lt-route-card', label: 'Percorso', glyph: 'fa-route', group: 'Viaggio', x: 0, y: 7, w: 7, h: 10, minW: 3, minH: 4},
    {id: 'data', el: 'lt-side-card', label: 'Dati del viaggio', glyph: 'fa-car-side', group: 'Viaggio', x: 7, y: 7, w: 5, h: 10, minW: 3, minH: 4},
    {id: 'assistant', el: 'lt-ai-card', label: "Commento dell'assistente", glyph: 'fa-robot', group: 'Viaggio', x: 0, y: 17, w: 12, h: 6, minW: 3, minH: 3},
    {id: 'health', el: 'system-health', label: 'Stato del sistema', glyph: 'fa-heart-pulse', group: 'Sistema', x: 0, y: 23, w: 12, h: 4, minH: 2,
      movable: () => !$('live-stream-view').contains($('system-health'))}];
  if (window.WaveLayoutGrid) ltLayout = new window.WaveLayoutGrid.LayoutGrid({key: 'last-trip', container: $('lt-layout'), catalog: LT_LAYOUT, barHost: $('lt-page-bar')});
  function fillTiles() {
    if (!ctx.s) return;
    for (const t of TRIP_TILES) {
      const n = ltCards.get(t.id);
      if (t.needs === 'o' && !ctx.o) {n.value.replaceChildren(skeleton('lg')); n.unit.textContent = ''; n.sub.replaceChildren(document.createTextNode(NB)); continue;}
      const {text, unit = '', sub} = t.fill(ctx.s, ctx.o);
      n.value.textContent = text ?? '—'; n.unit.textContent = unit;
      if (sub !== undefined) n.sub.replaceChildren(...(Array.isArray(sub) ? sub : [document.createTextNode(sub ?? '')]));
    }
  }
  const skeleton = cls => node('span', undefined, `skeleton-line ${cls || ''}`);
  function setBusy(busy) {
    $('lt-layout').setAttribute('aria-busy', String(busy));
  }
  function showEmpty(message, isError) {
    $('lt-title').textContent = isError ? 'Riepilogo non disponibile' : 'Nessun viaggio registrato';
    $('lt-period').textContent = ''; $('lt-badges').replaceChildren(); ctx.s = ctx.o = null; $('lt-layout').classList.add('is-trip-empty');
    $('lt-route').replaceChildren(); drawManeuvers(null); $('lt-coverage-bar').style.width = '0%';
    $('lt-coverage').textContent = '—';
    $('lt-empty').hidden = isError; $('lt-error').hidden = !isError; if (isError) $('lt-error').textContent = message;
    $('lt-open').hidden = true; setDetails(false); setBusy(false);
  }

  function cancelRefresh() {state.reloadTimers.forEach(clearTimeout); state.reloadTimers = [];}
  function scheduleRefresh() {
    cancelRefresh(); const before = state.shownId;
    state.reloadTimers = REFRESH_AFTER_TRIP_S.map(seconds => setTimeout(async () => {
      await loadLast({silent: true});
      if (state.shownId !== before) cancelRefresh();   // il viaggio appena concluso è arrivato
    }, seconds * 1000));
  }

  // Carica l'ultimo viaggio concluso. `silent`: nessun indicatore di caricamento e il contenuto
  // mostrato resta finché il nuovo è pronto (poi viene sostituito in un solo passaggio).
  async function loadLast({silent = false} = {}) {
    const device = state.deviceId, token = ++state.token;
    state.controller?.abort();
    if (!device) {showEmpty('', false); return;}
    const controller = state.controller = new AbortController();
    state.loadedFor = device;
    const first = state.shownId == null;
    if (first || !silent) {$('lt-empty').hidden = true; $('lt-error').hidden = true; setBusy(true);}
    try {
      const list = await request(`/driving/trips?${new URLSearchParams({device_id: device, limit: '10', order: 'recent', status: 'active', data_category: 'with_can'})}`, controller.signal);
      if (token !== state.token) return;
      const trip = pickFinalTrip(list.items);
      if (!trip) {if (first) showEmpty('', false); return;}
      if (!first && trip.id === state.shownId && trip.version === state.shownVersion) return;   // nulla di nuovo
      if (first) renderTrip(trip);
      const overview = await request(`/driving/devices/${encodeURIComponent(device)}/trips/${trip.id}/overview`, controller.signal);
      if (token !== state.token) return;
      if (!first) renderTrip(trip);
      renderOverview(overview);
      state.shownId = trip.id; state.shownVersion = trip.version;
    } catch (e) {
      if (e.name === 'AbortError' || token !== state.token) return;
      if (first) showEmpty(`Impossibile caricare l’ultimo viaggio · ${e.message}`, true);
    } finally {if (token === state.token) setBusy(false);}
  }

  // Grafico a barre orizzontali impilate: tipo di manovra × gravità.
  const TYPE_NAMES = {BRAKING: 'Frenate', ACCELERATION: 'Accelerazioni', STEERING: 'Sterzate', JERK: 'Strattoni'};
  const SEVERITY_DEFS = [['LOW', 'Lieve', '#4272d7'], ['MEDIUM', 'Media', '#f5a623'], ['HIGH', 'Forte', '#fa4251']];
  let manChart = null;
  function drawManeuvers(man) {
    manChart?.destroy(); manChart = null;
    const total = man?.total ?? 0, by = man?.by_type || {};
    $('lt-man-total').textContent = String(total);
    $('lt-man-chart').hidden = !total; $('lt-man-note').hidden = false;
    const rows = Object.keys(TYPE_NAMES).map(t => [TYPE_NAMES[t], ...SEVERITY_DEFS.map(([k]) => by[t]?.[k] ?? 0)]);
    $('lt-man-rows').replaceChildren(...rows.map(r => {const tr = node('tr'); r.forEach(v => tr.append(node('td', String(v)))); return tr;}));
    if (!total) {$('lt-man-note').textContent = man ? 'Nessuna manovra rilevata' : ''; return;}
    $('lt-man-note').textContent = `${total} ${total === 1 ? 'manovra' : 'manovre'} · ${man.data_incomplete ?? 0} con dati incompleti`;
    if (!window.Chart) return;
    manChart = new window.Chart($('lt-man-canvas'), {type: 'bar',
      data: {labels: rows.map(r => r[0]), datasets: SEVERITY_DEFS.map(([, label, color], i) => ({label, backgroundColor: color, borderRadius: 3, maxBarThickness: 28, data: rows.map(r => r[i + 1])}))},
      options: {indexAxis: 'y', responsive: true, maintainAspectRatio: false, 
        scales: {x: {stacked: true, beginAtZero: true, ticks: {precision: 0}, grid: {color: 'rgba(0,0,0,.06)'}}, y: {stacked: true, grid: {display: false}}},
        plugins: {legend: {position: 'bottom', labels: {usePointStyle: true, boxWidth: 8}},
          tooltip: {callbacks: {footer: items => `Totale: ${items.reduce((a, i) => a + i.parsed.x, 0)}`}}}}});
  }

  // The comment of the last trip, written once and saved: the card is filled again only when the last trip changes.
  function mountAssistant(trip) {
    const host = $('lt-ai-host');
    if (!host || !window.WaveAiInsight || host.dataset.trip === String(trip.id)) return;
    host.replaceChildren(); delete host.dataset.aiMounted; host.dataset.trip = String(trip.id);
    window.WaveAiInsight.mount(host, {device: trip.device_id, trip: trip.id});
  }

  function renderTrip(trip) {
    const s = trip.statistics || {}, clock = s.clock || {};
    $('lt-title').textContent = trip.display_name || `Viaggio ${trip.id}`;
    $('lt-period').textContent = `${tripTime(clock.utc_start_us)} → ${tripTime(clock.utc_end_us)}`;
    const score = s.score_v2?.overall == null ? (s.score_v2?.label || 'Non valutabile') : fmt(s.score_v2.overall, 0);
    $('lt-badges').replaceChildren(
      node('span', s.has_can ? 'CAN osservati' : 'Dati incompleti', `m-badge tag ${s.has_can ? 'status--approved' : 'status--denied'}`),
      node('span', `Drive Score: ${score}`, 'm-badge tag status--process'));
    $('lt-open').hidden = false; setDetails(true); $('lt-open').href = `/trip?${new URLSearchParams({device: trip.device_id, trip: trip.id})}`;
    mountAssistant(trip);
    ctx.s = s; ctx.o = null; $('lt-layout').classList.remove('is-trip-empty'); fillTiles();
    $('lt-route').replaceChildren(node('span', undefined, 'skeleton-block last-trip__route-skeleton'));
    const cov = clamp(s.coverage_percent || 0, 0, 100);
    $('lt-coverage-bar').style.width = `${cov}%`; $('lt-coverage-bar').parentElement.setAttribute('aria-valuenow', String(Math.round(cov)));
    $('lt-coverage').textContent = s.coverage_percent == null ? 'Copertura non disponibile' : `${fmt(s.coverage_percent, 0)}% della durata con dati osservati`;
    drawManeuvers(s.maneuvers || {});
  }
  const ok = n => typeof n === 'number' && Number.isFinite(n);
  function renderOverview(o) {
    ctx.o = o; fillTiles();
    $('lt-route').replaceChildren(window.WaveStaticRoute ? window.WaveStaticRoute.render(o.route || {paths: [], points: 0}, '') :
      node('p', 'Mappa non disponibile.', 'subtle'));
  }

  // ---- Eventi UI ------------------------------------------------------------------------------------
  $('mode-tab-summary').addEventListener('click', () => setMode('summary', true));
  $('mode-tab-live').addEventListener('click', () => setMode('live', true));
  $('mode-tab-summary').closest('.live-mode').addEventListener('keydown', e => {
    const order = ['summary', 'live'], i = order.indexOf(state.mode);
    const next = {ArrowRight: (i + 1) % 2, ArrowLeft: (i + 1) % 2, Home: 0, End: 1}[e.key];
    if (next === undefined) return; e.preventDefault(); setMode(order[next], true);
  });
  $('trip-start-yes').addEventListener('click', () => setMode('live', true));
  $('trip-start-no').addEventListener('click', hideToast);
  $('trip-start-close').addEventListener('click', hideToast);
  document.addEventListener('keydown', e => {if (e.key === 'Escape' && !$('trip-start-toast').hidden) hideToast();});
  window.WaveHome = {update, setMode, loadLast, get mode() {return state.mode;}, ...api};
  $('live-home-skeleton').hidden = false;
})();

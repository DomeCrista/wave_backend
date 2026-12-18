(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_POINTS = 2000, PAGE = 1000, GAP_MS = 5000;
  const LIVE_DEVICE_TIMEOUT_MS = 2000;
  // Stile vettoriale OpenFreeMap Liberty: edifici 3D e sorgente dello stile stesso (OpenMapTiles). Passa dalla cache del backend (ADR-0122).
  const MAP_STYLE_URL = '/map/ofm/styles/liberty';
  const BUILDINGS_SOURCE = 'openmaptiles', BUILDINGS_LAYER = 'building-3d';
  const finite = Number.isFinite;
  function validPoint(p) {
    return p?.fix_valid === true && p.stale !== true && finite(p.latitude) && Math.abs(p.latitude) <= 90 &&
      finite(p.longitude) && Math.abs(p.longitude) <= 180;
  }
  function headingDelta(a, b) { return ((b - a + 540) % 360) - 180; }
  function heading(p) { return finite(p?.course_deg) && p.course_deg >= 0 && p.course_deg <= 360 ? p.course_deg % 360 : null; }
  function contiguous(a, b) {
    return !!a && !!b && Number(b.sequence_number) === Number(a.sequence_number) + 1 &&
      finite(a.received_at_ms) && finite(b.received_at_ms) && b.received_at_ms >= a.received_at_ms &&
      b.received_at_ms - a.received_at_ms <= GAP_MS;
  }
  function curvedBridge(before, a, b, after) {
    // Monotone cubic Hermite per coordinate: nearby fixes orient the curve
    // without overshooting the two anchors. With only two anchors, ease
    // cubically along their connecting line rather than inventing a turn.
    const tangent = (left, right) => left * right > 0 ? 2 * left * right / (left + right) : 0;
    const coordinates = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16, t2 = t * t, t3 = t2 * t;
      coordinates.push(['longitude', 'latitude'].map(key => {
        const delta = b[key] - a[key];
        const start = before ? tangent(a[key] - before[key], delta) : 0;
        const end = after ? tangent(delta, after[key] - b[key]) : 0;
        return (2 * t3 - 3 * t2 + 1) * a[key] + (t3 - 2 * t2 + t) * start +
          (-2 * t3 + 3 * t2) * b[key] + (t3 - t2) * end;
      }));
    }
    return coordinates;
  }
  class LiveRoute {
    constructor({request, onChange = () => {}, maxPoints = MAX_POINTS, shouldPause = () => false} = {}) {
      this.request = request; this.onChange = onChange; this.maxPoints = Math.max(4, maxPoints);
      this.shouldPause = shouldPause;
      this.generation = 0; this.reset();
    }
    reset() {
      this.controller?.abort(); this.generation++; this.pending = null; this.context = null;
      this.key = undefined;
      this.offset = 0; this.segments = []; this.lastRecord = null; this.first = null; this.last = null;
      this.complete = false; this.error = ''; this.reduced = false; this.reconstructedCount = 0; this.revision = 0;
      this.onChange(this);
    }
    setContext(context) {
      const key = context ? JSON.stringify([context.deviceId, String(context.bootId), context.tripNumber]) : '';
      if (key === this.key) return;
      this.reset(); this.key = key; this.context = context ? {...context, bootId: String(context.bootId)} : null;
    }
    append(items) {
      for (const p of items) {
        if (this.lastRecord && Number(p.sequence_number) <= Number(this.lastRecord.sequence_number)) continue;
        const previous = this.lastRecord; this.lastRecord = p;
        if (!validPoint(p)) continue;
        if (!this.segments.length) this.segments.push([]);
        const reconstructed = !!this.last && (!validPoint(previous) || !contiguous(previous, p));
        if (reconstructed) this.reconstructedCount++;
        this.segments[0].push({...p, reconstructed});
        if (!this.first) this.first = {...p}; this.last = {...p}; this.revision++;
        this.bound();
      }
    }
    bound() {
      let points = this.segments[0] || [];
      while (points.length > this.maxPoints) {
        this.reduced = true;
        const retained = [points[0]];
        let reconstructed = false;
        for (let i = 1; i < points.length; i++) {
          reconstructed ||= points[i].reconstructed;
          if (i % 2 === 0 || i === points.length - 1) {
            retained.push({...points[i], reconstructed}); reconstructed = false;
          }
        }
        points = retained;
      }
      if (points.length) this.segments = [points];
    }
    geometry(tail) {
      const points = [...(this.segments[0] || [])];
      // Display the newest live fix without advancing archive pagination.
      if (validPoint(tail) && this.last && Number(tail.sequence_number) > Number(this.last.sequence_number))
        points.push({...tail, reconstructed: !validPoint(this.lastRecord) || !contiguous(this.lastRecord, tail)});
      const features = []; let observed;
      for (let i = 1; i < points.length; i++) {
        const coordinates = points[i].reconstructed ? curvedBridge(points[i - 2], points[i - 1], points[i], points[i + 1]) :
          [points[i - 1], points[i]].map(p => [p.longitude, p.latitude]);
        if (!points[i].reconstructed && observed) observed.geometry.coordinates.push(coordinates[1]);
        else {
          const feature = {type: 'Feature', properties: {reconstructed: !!points[i].reconstructed},
            geometry: {type: 'LineString', coordinates}};
          features.push(feature); observed = points[i].reconstructed ? null : feature;
        }
      }
      return {type: 'FeatureCollection', features};
    }
    refresh() {
      if (this.pending) return this.pending;
      if (!this.context || !this.request) return Promise.resolve();
      if (this.shouldPause()) return Promise.resolve();
      const generation = this.generation, context = this.context;
      const controller = this.controller = new AbortController();
      this.complete = false; this.error = '';
      const pump = async () => {
        try {
          let pages = 0, restarts = 0;
          while (generation === this.generation && !controller.signal.aborted) {
            if (this.shouldPause()) return;
            const query = new URLSearchParams({boot_id: context.bootId, trip_number: context.tripNumber,
              limit: PAGE, offset: this.offset});
            const data = await this.request(`/devices/${encodeURIComponent(context.deviceId)}/track?${query}`, controller.signal);
            if (generation !== this.generation || controller.signal.aborted) return;
            if (!Array.isArray(data.items)) throw new Error('Risposta percorso non valida');
            // The API sorts by sequence. A late lower-sequence insertion can
            // shift offset pagination and return an already-read first row.
            if (this.lastRecord && data.items.length && Number(data.items[0].sequence_number) <= Number(this.lastRecord.sequence_number)) {
              if (restarts++) throw new Error('Percorso cambiato durante la lettura; riprova');
              this.offset = 0; this.segments = []; this.lastRecord = this.first = this.last = null;
              this.reduced = false; this.reconstructedCount = 0; this.revision++; this.onChange(this);
              continue;
            }
            this.offset += data.items.length; this.append(data.items);
            this.complete = data.items.length < PAGE; this.onChange(this);
            if (this.complete) return;
            if (++pages % 4 === 0) await new Promise(resolve => setTimeout(resolve, 0));
          }
        } catch (error) {
          if (generation === this.generation && !controller.signal.aborted) {
            this.error = error.message || 'Percorso non disponibile'; this.onChange(this);
          }
        }
      };
      const work = pump(); this.pending = work;
      work.then(() => { if (generation === this.generation && this.pending === work) this.pending = null; });
      return work;
    }
  }
  // Eventi di guida sulla mappa: colore = intensità più alta; i vicini (in pixel) sono raggruppati.
  const EVENT_RANK = {3: 3, 1: 2, 2: 1}, EVENT_CLASS = {3: 'is-severa', 1: 'is-elevata', 2: 'is-moderata'};
  const EVENT_LABEL = {3: 'Severa', 1: 'Elevata', 2: 'Moderata'}, EVENT_CELL_PX = 38;
  const EVENTS_KEY = 'wave.map-events.v1';
  const severityOf = e => e?.event?.severity;
  // Items may carry their own title / severity label (Driving v3 maneuvers); v2 events do not and keep the legacy lookups.
  const titleOfEvent = e => e?.title || globalThis.WaveDrivingTiles?.title?.(e) || 'Evento di guida';
  const severityLabelOf = e => e?.severity_label || EVENT_LABEL[severityOf(e)] || 'non disponibile';
  function markerLabel(cluster) {
    const level = severityLabelOf(cluster.top).toLowerCase();
    return cluster.members.length > 1 ? `${cluster.members.length} eventi di guida vicini · intensità massima ${level}` :
      `${titleOfEvent(cluster.top)} · intensità ${level}`;
  }
  const rankOf = e => EVENT_RANK[severityOf(e)] || 0;
  function eventPoint(e) {
    const l = e?.location;
    return finite(l?.latitude) && Math.abs(l.latitude) <= 90 && finite(l?.longitude) && Math.abs(l.longitude) <= 180 ? l : null;
  }
  function clusterEvents(items, project) {
    const clusters = [];
    for (const e of items.filter(eventPoint).sort((a, b) => rankOf(b) - rankOf(a))) {
      const px = project(eventPoint(e));
      const target = clusters.find(c => Math.hypot(c.x - px.x, c.y - px.y) <= EVENT_CELL_PX);
      if (!target) { clusters.push({x: px.x, y: px.y, members: [e]}); continue; }
      target.members.push(e);
      target.x += (px.x - target.x) / target.members.length; target.y += (px.y - target.y) / target.members.length;
    }
    return clusters.map(c => {
      const points = c.members.map(eventPoint);
      return {members: c.members, top: c.members[0],
        longitude: points.reduce((sum, p) => sum + p.longitude, 0) / points.length,
        latitude: points.reduce((sum, p) => sum + p.latitude, 0) / points.length};
    });
  }
  let libraryPromise;
  function waveMapStyle(){return MAP_STYLE_URL;}
  function loadLibrary() {
    if (globalThis.maplibregl) return Promise.resolve(globalThis.maplibregl);
    if (libraryPromise) return libraryPromise;
    libraryPromise = new Promise((resolve, reject) => {
      const css = document.createElement('link'); css.rel = 'stylesheet';
      css.href = '/gui/vendor/maplibre-gl/maplibre-gl.css'; document.head.append(css);
      const script = document.createElement('script'); script.src = '/gui/vendor/maplibre-gl/maplibre-gl.js';
      const timer = setTimeout(() => reject(new Error('Libreria mappa non disponibile')), 8000);
      script.onload = () => {clearTimeout(timer); globalThis.maplibregl ? resolve(globalThis.maplibregl) : reject(new Error('Libreria mappa non disponibile'));};
      script.onerror = () => {clearTimeout(timer); reject(new Error('Libreria mappa non disponibile'));}; document.head.append(script);
    });
    return libraryPromise;
  }
  class LiveMap {
    constructor({container, status, modeButton, request, panel, controls = {}}) {
      this.container = container; this.status = status; this.modeButton = modeButton;
      this.panel = panel || container?.closest?.('.map-panel');
      this.controls = controls;
      for (const name of ['follow', 'center', 'expand', 'view', 'badge', 'age', 'waiting', 'events'])
        this.controls[name] ||= this.panel?.querySelector?.(`#map-${name}`);
      this.listeners = [];
      this.listen(this.controls.follow, 'change', () => this.selectMode(this.controls.follow.checked ? 'follow' : 'overview'));
      this.listen(this.controls.center, 'click', () => this.center());
      this.listen(this.controls.view, 'change', () => {
        this.view = this.controls.view.value === '2d' ? '2d' : '3d';
        if (this.suspended && this.mapReady) this.map.jumpTo({pitch: this.view === '2d' ? 0 : 60,
          bearing: this.view === '2d' ? 0 : this.map.getBearing()});
        this.previousLive = null; this.cameraKey = ''; this.render();
      });
      this.listen(this.controls.expand, 'click', () => this.toggleExpanded());
      this.eventsVisible = true; this.eventItems = []; this.eventMarkers = []; this.eventKey = ''; this.eventsRevision = 0;
      try { if (globalThis.localStorage?.getItem(EVENTS_KEY) === 'hidden') this.eventsVisible = false; } catch (_) { /* preferenza opzionale */ }
      this.listen(this.controls.events, 'click', () => {
        this.eventsVisible = !this.eventsVisible; this.eventKey = '';
        try { globalThis.localStorage?.setItem(EVENTS_KEY, this.eventsVisible ? 'visible' : 'hidden'); } catch (_) { /* preferenza opzionale */ }
        this.render();
      });
      if (typeof document !== 'undefined') {
        this.listen(document, 'keydown', event => this.expandedKey(event));
        this.listen(document, 'fullscreenchange', () => {
          if (document.fullscreenElement === this.panel) this.nativeExpanded = true;
          else if (this.nativeExpanded) { this.nativeExpanded = false; this.setExpanded(false); }
        });
      }
      if (this.panel && typeof ResizeObserver === 'function') {
        this.resizeObserver = new ResizeObserver(() => this.map?.resize());
        this.resizeObserver.observe(this.container);
      }
      this.route = new LiveRoute({request, onChange: () => this.render(),
        shouldPause: () => typeof document !== 'undefined' && document.hidden});
      this.mode = 'follow'; this.manualMode = false; this.online = false; this.elapsedMs = Infinity;
      this.suspended = false; this.view = '3d';
      this.reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : {matches: false};
      this.toggle = () => this.selectMode(this.mode === 'follow' ? 'overview' : 'follow');
      this.overview = () => this.selectMode('overview');
      modeButton?.addEventListener('click', this.overview);
      this.timer = setInterval(() => { if (this.route.context && !this.destroyed && !(typeof document !== 'undefined' && document.hidden)) this.route.refresh(); }, 2000);
      this.visibility = () => {
        if (document.hidden) { this.stop(); this.previousLive = null; this.previousFresh = false; }
        else if (this.route.context) this.route.refresh();
      };
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.visibility);
      this.render();
    }
    listen(target, event, handler) {
      target?.addEventListener(event, handler);
      if (target) this.listeners.push(() => target.removeEventListener(event, handler));
    }
    selectMode(mode) {
      this.manualMode = true; this.mode = mode; this.suspended = false;
      this.previousLive = null; this.cameraKey = ''; this.render();
    }
    explore(event) {
      if (!event?.originalEvent || this.suspended) return;
      this.suspended = true; this.manualMode = true; this.previousLive = null;
      this.stop(); this.cameraKey = ''; this.render();
    }
    setEvents(items, {onSelect} = {}) {
      this.eventItems = Array.isArray(items) ? items : []; this.onEventSelect = onSelect || this.onEventSelect;
      this.eventsRevision++; this.render();
    }
    clearEventMarkers() { for (const marker of this.eventMarkers || []) marker.remove(); this.eventMarkers = []; }
    drawEvents() {
      if (!this.mapReady || !this.map) return;
      const lib = globalThis.maplibregl, visible = this.eventsVisible && this.eventItems.some(eventPoint);
      if (!visible) { this.clearEventMarkers(); this.eventKey = `off:${this.eventsRevision}`; return; }
      const key = `${this.eventsRevision}:${Math.round(this.map.getZoom() * 2)}:on`;
      if (key === this.eventKey) return; this.eventKey = key; this.clearEventMarkers();
      for (const cluster of clusterEvents(this.eventItems, p => this.map.project([p.longitude, p.latitude]))) {
        const many = cluster.members.length > 1, severity = severityOf(cluster.top);
        const button = document.createElement('button'); button.type = 'button';
        button.className = `wave-event-marker ${EVENT_CLASS[severity] || 'is-moderata'}${many ? ' is-cluster' : ''}`;
        if (many) button.textContent = String(cluster.members.length);
        else { const icon = document.createElement('i'); icon.className = 'fa-solid fa-triangle-exclamation'; icon.setAttribute('aria-hidden', 'true'); button.append(icon); }
        const label = markerLabel(cluster);
        button.setAttribute('aria-label', label); button.title = label;
        button.addEventListener('click', event => { event.stopPropagation(); this.selectEventCluster(cluster); });
        this.eventMarkers.push(new lib.Marker({element: button}).setLngLat([cluster.longitude, cluster.latitude]).addTo(this.map));
      }
    }
    selectEventCluster(cluster) {
      if (cluster.members.length === 1 || !this.map || this.map.getZoom() >= 17.5) { this.onEventSelect?.(cluster.members); return; }
      // Ingrandisce sul gruppo e sospende l'inseguimento, senza riportare la mappa all'ultimo punto.
      this.suspended = true; this.manualMode = true; this.stop(); this.cameraKey = '';
      const points = cluster.members.map(eventPoint);
      const west = Math.min(...points.map(p => p.longitude)), east = Math.max(...points.map(p => p.longitude));
      const south = Math.min(...points.map(p => p.latitude)), north = Math.max(...points.map(p => p.latitude));
      const duration = this.reducedMotion.matches ? 0 : 350;
      if (west === east && south === north) this.map.easeTo({center: [west, south], zoom: Math.min(18, this.map.getZoom() + 2), duration});
      else this.map.fitBounds([[west, south], [east, north]], {padding: 80, maxZoom: 18, duration});
      this.eventKey = ''; this.render();
    }
    center() {
      const point = this.live || this.lastKnownLive || this.route.last;
      if (!point || !this.mapReady) return;
      this.stop(); this.marker.setLngLat([point.longitude, point.latitude]);
      this.map.jumpTo({center: [point.longitude, point.latitude]});
    }
    toggleExpanded() {
      if (this.expanded) { this.setExpanded(false); return; }
      this.setExpanded(true);
      // Native fullscreen when supported; the same accessible panel fills the
      // browser viewport if the platform denies or lacks the native API.
      try {
        this.panel?.requestFullscreen?.()?.then(() => {
          if (!this.expanded || this.destroyed) this.exitNative();
        }).catch(() => {});
      } catch (_) { /* Expanded viewport remains usable. */ }
    }
    exitNative() {
      if (typeof document !== 'undefined' && document.fullscreenElement === this.panel)
        document.exitFullscreen?.()?.catch(() => {});
    }
    setExpanded(expanded) {
      if (!this.panel || !!this.expanded === expanded) return;
      this.expanded = expanded;
      this.panel.classList.toggle('is-expanded', expanded);
      if (expanded) {
        this.restoreFocus = document.activeElement;
        this.oldOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
        this.inertSiblings = [];
        for (let branch = this.panel; branch?.parentElement; branch = branch.parentElement) {
          for (const sibling of branch.parentElement.children) {
            if (sibling !== branch) { this.inertSiblings.push([sibling, sibling.inert]); sibling.inert = true; }
          }
          if (branch.parentElement === document.body) break;
        }
        this.panel.setAttribute('role', 'dialog'); this.panel.setAttribute('aria-modal', 'true');
        this.controls.expand?.focus();
      } else {
        this.exitNative();
        for (const [element, inert] of this.inertSiblings || []) element.inert = inert;
        this.inertSiblings = [];
        document.body.style.overflow = this.oldOverflow;
        this.panel.removeAttribute('role'); this.panel.removeAttribute('aria-modal');
        if (this.restoreFocus?.isConnected) this.restoreFocus.focus();
        this.restoreFocus = null;
      }
      this.controls.expand?.setAttribute('aria-expanded', String(expanded));
      const label = this.controls.expand?.querySelector?.('span');
      if (label) label.textContent = expanded ? 'Riduci mappa' : 'Schermo intero';
      this.map?.resize();
    }
    expandedKey(event) {
      if (!this.expanded) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.setExpanded(false); }
      if (event.key === 'Tab') {
        const items = [...this.panel.querySelectorAll('button:not(:disabled),select:not(:disabled),input:not(:disabled),summary,a[href],[tabindex="0"]')]
          .filter(element => element.getClientRects().length);
        const first = items[0], last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }
    reset() {
      this.stop(); this.clearEventMarkers(); const oldMap = this.map; this.map = null; oldMap?.remove(); this.mapReady = false;
      this.eventKey = '';
      this.marker = this.startMarker = this.endLabel = null; this.live = this.previousLive = this.lastKnownLive = null;
      this.previousFresh = false;
      this.latestReceivedAt = this.validAgeBase = this.validAgeAt = null;
      this.buildingsUnavailable = false;
      this.mode = 'follow'; this.manualMode = false; this.cameraKey = ''; this.drawnRevision = -1;
      this.suspended = false;
      this.lastValidSpeed = null; this.schematicKey = ''; this.loading = false;
      this.contextKey = undefined;
      this.route.reset();
    }
    setContext(context) {
      const key = JSON.stringify(context ? [context.deviceId, String(context.bootId), context.tripNumber] : []);
      if (key === this.contextKey) return;
      this.reset(); this.eventItems = []; this.eventsRevision++; this.contextKey = key; this.route.setContext(context); this.route.refresh();
    }
    refresh() { return this.route.refresh(); }
    update(snapshot, {online = snapshot?.online === true, elapsedMs = snapshot?.age_ms ?? Infinity, speedKmh} = {}) {
      const record = snapshot?.publish || snapshot?.record || snapshot;
      const fresh = online && elapsedMs <= LIVE_DEVICE_TIMEOUT_MS && !(typeof document !== 'undefined' && document.hidden);
      this.online = online; this.elapsedMs = elapsedMs;
      if (!fresh) { this.stop(); this.previousLive = null; }
      const p = record?.gps ? {...record.gps, sequence_number: snapshot?.sequence_number ?? record.sequence_number,
        received_at_ms: snapshot?.last_seen_ms ?? record.received_at_ms} : null;
      if (validPoint(p)) {
        if (!this.live || p.sequence_number !== this.live.sequence_number) {
          this.previousLive = fresh && this.previousFresh ? this.live : null; this.live = p;
        }
        this.lastKnownLive = p;
      } else { this.previousLive = null; this.live = null; this.stop(); }
      this.previousFresh = fresh && validPoint(p);
      const speed = speedKmh !== undefined ? (finite(speedKmh) && speedKmh >= 0 ? speedKmh : null) :
        finite(p?.speed_kmh) && p.speed_kmh >= 0 ? p.speed_kmh : null;
      this.lastValidSpeed = speed;
      this.latestReceivedAt = snapshot?.last_seen_ms ?? record?.received_at_ms;
      if (validPoint(p)) { this.validAgeBase = elapsedMs; this.validAgeAt = performance.now(); }
      if (!this.manualMode) this.mode = !online && this.lastValidSpeed === 0 ? 'overview' : 'follow';
      this.render();
    }
    stop() { if (this.animation) cancelAnimationFrame(this.animation); this.animation = null; if (!this.suspended) this.map?.stop(); }
    destroy() {
      this.destroyed = true; clearInterval(this.timer); this.modeButton?.removeEventListener('click', this.overview);
      this.setExpanded(false); this.resizeObserver?.disconnect();
      this.listeners.splice(0).forEach(remove => remove());
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.visibility);
      this.reset();
    }
    points() { return this.route.segments.flat(); }
    positionAge(point) {
      if (!point) return null;
      if (finite(this.elapsedMs) && finite(this.latestReceivedAt) && finite(point.received_at_ms))
        return Math.max(0, this.elapsedMs) + Math.max(0, this.latestReceivedAt - point.received_at_ms);
      if ((point === this.live || point === this.lastKnownLive) && finite(this.validAgeBase))
        return Math.max(0, this.validAgeBase + performance.now() - this.validAgeAt);
      return null;
    }
    render() {
      if (!this.container || this.destroyed) return;
      const route = this.route;
      if (!route) return;
      const point = this.live || this.lastKnownLive || route.last;
      const state = !this.online ? (this.lastValidSpeed === 0 ? 'Publish interrotto · ultima velocità 0' : 'Publish interrotto · stato finale non confermato') :
        this.elapsedMs > LIVE_DEVICE_TIMEOUT_MS ? 'Ultima posizione · dato non aggiornato' : !this.live ? 'Ultima posizione · nessun fix attuale' : 'Navigazione live';
      const progress = route.error ? ` · errore: ${route.error}; percorso parziale` :
        route.complete ? ` · percorso ricevuto (${route.offset} publish)` : ` · caricamento parziale (${route.offset} publish)`;
      if (this.status) this.status.textContent = `${point ? state : 'In attesa di fix GPS'}${this.suspended ? ' · esplorazione libera' : ''}${progress}${point && heading(point) === null ? ' · direzione non disponibile' : ''}${route.reduced ? ' · geometria ridotta' : ''}${this.buildingsUnavailable && this.mode === 'follow' && this.view === '3d' ? ' · edifici 3D non disponibili' : ''}${this.fallbackReason ? ` · ${this.fallbackReason}` : ''}`;
      const gpsFresh = this.online && this.elapsedMs <= LIVE_DEVICE_TIMEOUT_MS && !!this.live;
      if (this.controls.badge) {
        this.controls.badge.textContent = gpsFresh ? 'GPS valido' : this.online && this.elapsedMs <= LIVE_DEVICE_TIMEOUT_MS ? 'Fix assente' : point ? 'Ultima posizione' : 'Fix assente';
        this.controls.badge.className = `badge ${gpsFresh ? 'bg-success' : 'bg-secondary'}`;
      }
      if (this.controls.age) {
        const age = this.positionAge(point), seconds = age === null ? null : Math.floor(age / 1000);
        const ageText = seconds === null ? '—' : seconds < 60 ? `${seconds}s fa` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s fa` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m fa`;
        this.controls.age.textContent = `Ultima posizione: ${ageText}`;
      }
      if (this.modeButton) this.modeButton.setAttribute('aria-pressed', String(this.mode === 'overview'));
      if (this.controls.follow) {
        this.controls.follow.checked = this.mode === 'follow' && !this.suspended;
        this.controls.follow.title = this.suspended ? 'Attiva Segui per riprendere l’inseguimento' : 'Acceso: Segui; spento: Percorso';
      }
      if (this.controls.center) this.controls.center.disabled = !point || !this.mapReady;
      if (this.controls.view) {
        this.controls.view.value = this.view;
        this.controls.view.disabled = !this.mapReady || this.mode === 'overview';
      }
      if (this.controls.waiting) this.controls.waiting.hidden = !!point;
      if (this.controls.events) {
        this.controls.events.setAttribute('aria-pressed', String(this.eventsVisible));
        this.controls.events.title = `Eventi di guida sulla mappa: ${this.eventItems.filter(eventPoint).length} con posizione · ${this.eventsVisible ? 'visibili' : 'nascosti'}`;
      }
      if (!point) { this.container.replaceChildren(); return; }
      if (!this.map && !this.loading && !this.fallbackReason) this.initMap(point);
      if (!this.mapReady) { this.schematic(point); return; }
      this.buildingsVisibility();
      const drawnRevision = `${route.revision}:${point.sequence_number}:${point.longitude}:${point.latitude}`;
      if (this.drawnRevision !== drawnRevision) {
        this.map.getSource('route')?.setData(route.geometry(point)); this.drawnRevision = drawnRevision;
        if (route.first) this.startMarker.setLngLat([route.first.longitude, route.first.latitude]);
      }
      this.drawEvents();
      this.marker?.getElement?.().setAttribute('aria-label', this.mode === 'overview' && !this.online ? 'Ultimo punto ricevuto' : 'Ultima posizione GPS');
      this.marker?.getElement?.().setAttribute('title', 'Ultimo punto GPS ricevuto');
      this.camera(point);
    }
    async initMap(point) {
      this.loading = true;
      const generation = this.route.generation;
      try {
        const lib = await loadLibrary();
        if (this.destroyed || generation !== this.route.generation) return;
        if (typeof lib.supported === 'function' && !lib.supported()) throw new Error('WebGL non disponibile');
        this.container.replaceChildren();
        this.map = new lib.Map({container: this.container, center: [point.longitude, point.latitude], zoom: 15,
          pitch: this.mode === 'overview' || this.view === '2d' ? 0 : 60,
          bearing: this.mode === 'overview' || this.view === '2d' ? 0 : heading(point) ?? 0,
          attributionControl: {compact: true}, style:waveMapStyle(), minZoom: 2, maxZoom: 19});
        const initializedMap = this.map;
        for (const name of ['movestart', 'dragstart', 'zoomstart', 'rotatestart', 'pitchstart', 'wheel'])
          this.map.on(name, event => {
            if (this.map === initializedMap && !this.destroyed) this.explore(event);
          });
        this.map.on('error', event => {
          if (this.destroyed || this.map !== initializedMap || generation !== this.route.generation) return;
          if (!this.mapReady) this.fallback('Cartografia non disponibile · schema GPS 2D');
          else if (event.sourceId === BUILDINGS_SOURCE) {
            this.buildingsUnavailable = true; this.buildingsVisibility(); this.render();
          }
          // A mappa già caricata un tile mancante (zoom estremo, rete, limiti del server) è transitorio:
          // la mappa interattiva resta e MapLibre riprova al movimento successivo.
        });
        this.map.on('load', () => {
          if (this.map !== initializedMap || this.destroyed || generation !== this.route.generation) return;
          // Edifici 3D dello stile Liberty (altezze OpenMapTiles, mai dedotte dal GPS): se il livello manca restano 2D.
          if (!this.map.getLayer(BUILDINGS_LAYER)) this.buildingsUnavailable = true; else this.buildingsVisibility();
          // La rotta sta sopra strade ed edifici ma sotto le etichette dello stile.
          const labelLayer = this.map.getStyle?.()?.layers?.find(layer => layer.type === 'symbol')?.id;
          this.map.addSource('route', {type: 'geojson', lineMetrics: true, data: this.route.geometry()});
          this.map.addLayer({id: 'route-line', type: 'line', source: 'route',
            filter: ['==', ['get', 'reconstructed'], false], layout: {'line-cap': 'round', 'line-join': 'round'},
            paint: {'line-color': '#32756c', 'line-width': 4}}, labelLayer);
          this.map.addLayer({id: 'route-reconstructed', type: 'line', source: 'route',
            filter: ['==', ['get', 'reconstructed'], true], layout: {'line-cap': 'round', 'line-join': 'round'},
            paint: {'line-width': 4, 'line-gradient': ['interpolate', ['linear'], ['line-progress'],
              0, '#32756c', 0.2, '#d63031', 0.8, '#d63031', 1, '#32756c']}}, labelLayer);
          const pointer = document.createElement('span'); pointer.className = 'wave-navigation-marker';
          const pointerIcon = document.createElement('i'); pointerIcon.className = globalThis.WaveIcons?.['map.position']?.classes || 'fa-solid fa-location-arrow';
          pointerIcon.setAttribute('aria-hidden', 'true'); pointer.append(pointerIcon);
          this.marker = new lib.Marker({element: pointer, rotationAlignment: 'map'}).setLngLat([point.longitude, point.latitude]).addTo(this.map);
          const start = document.createElement('span'); start.className = 'wave-start-marker'; start.setAttribute('aria-label', 'Partenza'); start.title = 'Partenza';
          const flag = document.createElement('i'); flag.className = 'fa-solid fa-flag-checkered'; flag.setAttribute('aria-hidden', 'true'); start.append(flag);
          this.startMarker = new lib.Marker({element: start}).setLngLat([point.longitude, point.latitude]).addTo(this.map);
          this.map.on('zoomend', () => { if (this.map === initializedMap && !this.destroyed) this.drawEvents(); });
          const credits = this.container.querySelector?.('.maplibregl-ctrl-attrib');
          if (credits) { credits.open = false; credits.classList.remove('maplibregl-compact-show'); }
          this.mapReady = true; this.drawnRevision = -1; this.cameraKey = ''; this.render();
        });
      } catch (error) { if (generation === this.route.generation) this.fallback(`${error.message} · schema GPS 2D`); }
      finally { if (generation === this.route.generation) this.loading = false; }
    }
    fallback(reason) {
      this.stop(); const oldMap = this.map; this.map = null; oldMap?.remove(); this.mapReady = false; this.fallbackReason = reason; this.schematicKey = ''; this.render();
    }
    buildingsVisibility() {
      if (!this.map?.getLayer(BUILDINGS_LAYER)) return;
      const visibility = this.mode === 'follow' && this.view === '3d' && !this.buildingsUnavailable ? 'visible' : 'none';
      if (this.map.getLayoutProperty(BUILDINGS_LAYER, 'visibility') !== visibility)
        this.map.setLayoutProperty(BUILDINGS_LAYER, 'visibility', visibility);
    }
    camera(p) {
      const key = `${this.mode}:${this.view}:${this.suspended}:${p.sequence_number}:${p.latitude}:${p.longitude}:${this.mode === 'overview' ? this.route.revision : ''}:${this.online}:${this.elapsedMs > LIVE_DEVICE_TIMEOUT_MS}`;
      if (key === this.cameraKey) return; this.cameraKey = key; this.stop();
      const coords = [p.longitude, p.latitude];
      if (this.mode === 'overview' && !this.suspended) {
        this.marker.setLngLat(coords);
        this.endLabel?.setLngLat(coords);
        const points = this.points(); points.push(p);
        let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
        for (const v of points) { west = Math.min(west, v.longitude); east = Math.max(east, v.longitude); south = Math.min(south, v.latitude); north = Math.max(north, v.latitude); }
        this.map.fitBounds([[west, south], [east, north]], {padding: 36, maxZoom: 16, pitch: 0, bearing: 0,
          duration: this.online && !this.reducedMotion.matches ? 450 : 0}); return;
      }
      const previous = this.previousLive;
      const animate = this.online && this.elapsedMs <= LIVE_DEVICE_TIMEOUT_MS && !(typeof document !== 'undefined' && document.hidden) &&
        !this.reducedMotion.matches && validPoint(previous) && contiguous(previous, p);
      const from = animate ? this.marker.getLngLat() : {lng: p.longitude, lat: p.latitude};
      const fromHeading = this.marker.getRotation?.() ?? heading(this.previousLive) ?? this.map.getBearing(), targetHeading = heading(p);
      const start = performance.now(), duration = animate ? 450 : 0;
      const frame = now => {
        if (!this.map || !this.marker || this.destroyed) return;
        const t = duration ? Math.min(1, (now - start) / duration) : 1, e = t * t * (3 - 2 * t);
        const center = [from.lng + (p.longitude - from.lng) * e, from.lat + (p.latitude - from.lat) * e];
        const bearing = targetHeading === null ? fromHeading : fromHeading + headingDelta(fromHeading, targetHeading) * e;
        this.marker.setLngLat(center); this.marker.setRotation?.(bearing);
        this.endLabel?.setLngLat(center);
        if (!this.suspended) this.map.jumpTo({center, bearing: this.view === '2d' ? 0 : bearing,
          pitch: this.view === '2d' ? 0 : 60, zoom: 16});
        this.animation = t < 1 ? requestAnimationFrame(frame) : null;
      };
      frame(start);
    }
    schematic(p) {
      // A local schematic, explicitly 2D. No tiles or fabricated streets.
      if (this.map) return;
      const key = `${this.route.revision}:${p.longitude}:${p.latitude}`;
      if (this.schematicKey === key) return; this.schematicKey = key;
      const points = this.points(); if (!points.length) points.push(p);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const v of points.concat(p)) { minX = Math.min(minX, v.longitude); maxX = Math.max(maxX, v.longitude); minY = Math.min(minY, v.latitude); maxY = Math.max(maxY, v.latitude); }
      const scale = Math.min(340 / (maxX - minX || 1), 170 / (maxY - minY || 1));
      const xy = v => [200 + (v.longitude - (maxX + minX) / 2) * scale, 110 - (v.latitude - (maxY + minY) / 2) * scale];
      const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 400 240'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Schema GPS 2D del percorso ricevuto');
      svg.style.cssText = 'width:100%;height:100%;min-height:240px;background:#f0f4f2';
      const defs = document.createElementNS(ns, 'defs'); svg.append(defs);
      for (const [index, feature] of this.route.geometry(p).features.entries()) {
        const coordinates = feature.geometry.coordinates.map(([longitude, latitude]) => xy({longitude, latitude}));
        let stroke = '#32756c';
        if (feature.properties.reconstructed) {
          const gradient = document.createElementNS(ns, 'linearGradient'), id = `route-gap-${index}`;
          gradient.setAttribute('id', id); gradient.setAttribute('gradientUnits', 'userSpaceOnUse');
          for (const [key, value] of Object.entries({x1: coordinates[0][0], y1: coordinates[0][1],
            x2: coordinates.at(-1)[0], y2: coordinates.at(-1)[1]})) gradient.setAttribute(key, value);
          for (const [offset, color] of [['0%', '#32756c'], ['20%', '#d63031'], ['80%', '#d63031'], ['100%', '#32756c']]) {
            const stop = document.createElementNS(ns, 'stop'); stop.setAttribute('offset', offset);
            stop.setAttribute('stop-color', color); gradient.append(stop);
          }
          defs.append(gradient); stroke = `url(#${id})`;
        }
        const line = document.createElementNS(ns, 'polyline'); line.setAttribute('points', coordinates.map(v => v.join(',')).join(' '));
        line.setAttribute('fill', 'none'); line.setAttribute('stroke', stroke); line.setAttribute('stroke-width', '3'); svg.append(line);
      }
      for (const [v, label, color] of [[this.route.first || p, 'Partenza', '#fff'], [p, 'Ultima posizione', '#32756c']]) {
        const circle = document.createElementNS(ns, 'circle'), [x, y] = xy(v); circle.setAttribute('cx', x); circle.setAttribute('cy', y); circle.setAttribute('r', '5'); circle.setAttribute('fill', color); circle.setAttribute('stroke', '#32756c');
        const title = document.createElementNS(ns, 'title'); title.textContent = label; circle.append(title); svg.append(circle);
      }
      const text = document.createElementNS(ns, 'text'); text.setAttribute('x', '14'); text.setAttribute('y', '228'); text.setAttribute('fill', '#50605d'); text.setAttribute('font-size', '11');
      text.textContent = `Schema GPS 2D · ${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`; svg.append(text); this.container.replaceChildren(svg);
    }
  }
  return {LiveRoute, LiveMap, clusterEvents, markerLabel, headingDelta, validPoint, contiguous, loadWaveMapLibrary:loadLibrary, waveMapStyle};
});

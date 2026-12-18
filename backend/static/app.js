const CATEGORY_ORDER = [
  "Temperature", "Carburante e autonomia", "Distanza e contachilometri",
  "Motore e propulsione", "Trasmissione e marcia", "Freni e stabilita",
  "Sterzo e dinamica veicolo", "Velocita e regolazione", "ADAS e assistenza guida",
  "Alimentazione elettrica", "Pressioni e fluidi", "Abitacolo e sicurezza",
  "Luci e carrozzeria", "Controlli e diagnostica", "Stati e configurazione",
];
const SEMANTIC_SIGNALS = {
  1: { label: "Regime motore", unit: "giri/min", category: "Motore e propulsione" },
  2: { label: "Velocita veicolo", unit: "km/h", category: "Velocita e dinamica veicolo" },
  3: { label: "Posizione farfalla", unit: "%", category: "Motore e propulsione" },
  4: { label: "Marcia rilevata", unit: "", category: "Trasmissione e marcia" },
  5: { label: "Pedale acceleratore", unit: "%", category: "Motore e propulsione" },
};
const QUALITY = { 0: "non osservato", 1: "valido", 2: "non aggiornato", 3: "fuori intervallo" };
const NETWORK_STATES = ["inizializzazione modem", "avvio GNSS", "registrazione rete", "attivazione PDP", "connessione MQTT", "pubblicazione", "attesa"];
const state = {
  devices: [], trips: [], publishes: [], track: [], catalog: [], record: null,
  deviceId: "", trip: null, index: 0, showMissing: false, search: "", playback: null,
  view: "archive", liveSnapshot: null, liveSnapshotAt: 0, livePollPending: false,
  requestGeneration: 0, contextGeneration: 0, requests: new Map(), archiveTrack: [], catalogLoaded: false,
  pageOffset: 0, replaySpeed: 1, trackRevision: 0, liveTrackKey: "", liveRenderedKey: "",
  mapRenderedRevision: -1, mapRenderedCount: 0, mapTileFailed: false,
  map: null, mapLine: null, mapMarker: null, mapTripKey: "", mapLibraryLoading: false, mapLibraryFailed: false,
};
const LIVE_TIMEOUT_MS = 2000;
const LIVE_POLL_MS = 500; // Three nominal publish intervals, same TTL as the API.
const ARCHIVE_PAGE_SIZE = 100;
const LIVE_TRACK_LIMIT = 1000;
const ORDER_STEP_MS = 800; // UI cadence, never a duration attributed to the capture.
const byId = (id) => document.getElementById(id);

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function requestJson(url, options = {}) {
  const context = state.contextGeneration;
  const response = await fetch(url, {
    ...options,
    headers: { Accept: "application/json", ...(options.headers || {}) },
  });
  if (context !== state.contextGeneration) throw new DOMException("Contesto cambiato", "AbortError");
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || body.error || `Errore HTTP ${response.status}`);
  }
  const result = await response.json();
  if (context !== state.contextGeneration) throw new DOMException("Contesto cambiato", "AbortError");
  return result;
}

function beginRequest(lane) {
  const token = { context: state.contextGeneration };
  state.requests.set(lane, token);
  return () => token.context === state.contextGeneration && state.requests.get(lane) === token;
}

function invalidateContext() {

  resetRadio();
  stopPlayback();
  state.contextGeneration++;
  state.requestGeneration++;
  state.requests.clear();
  state.livePollPending = false;
  byId("refresh-button").disabled = false;
}

function queryString(values) {
  return new URLSearchParams(Object.entries(values).filter(([, value]) => value !== null && value !== undefined)).toString();
}

async function fetchAll(url, pageSize = 1000) {
  const items = [];
  let offset = 0;
  while (true) {
    const separator = url.includes("?") ? "&" : "?";
    const page = await requestJson(`${url}${separator}${queryString({ limit: pageSize, offset })}`);
    items.push(...page.items);
    if (page.items.length < pageSize) return items;
    offset += pageSize;
  }
}

function showToast(message) {
  const toast = byId("toast");
  toast.textContent = message;
  toast.classList.add("is-visible");
  clearTimeout(showToast.timeout);
  showToast.timeout = setTimeout(() => toast.classList.remove("is-visible"), 3200);
}

function setBackendStatus(online, text) {
  const status = byId("backend-status");
  status.textContent = text;
  status.previousElementSibling.classList.toggle("is-online", online);
}

function formatDate(timestamp, options = {}) {
  if (timestamp === null || timestamp === undefined) return "Data non disponibile";
  return new Date(Number(timestamp)).toLocaleString("it-IT", options);
}

function tripKey(trip) {
  return `${trip.boot_id}:${trip.trip_number}`;
}

function tripTitle(trip) {
  return trip.trip_name || `Trip ${Number(trip.trip_number) + 1}`;
}

function tripUrl(trip) {
  return `/devices/${encodeURIComponent(state.deviceId)}/trips/${trip.trip_number}?${queryString({ boot_id: trip.boot_id })}`;
}

function renderTrips() {
  const list = byId("trip-list");
  list.replaceChildren();
  byId("trip-count").textContent = String(state.trips.length);
  if (!state.trips.length) {
    list.append(element("div", "empty-list", "Nessun trip registrato per questo dispositivo."));
    return;
  }
  for (const trip of state.trips) {
    const entry = element("div", `trip-entry${state.trip && tripKey(state.trip) === tripKey(trip) ? " is-selected" : ""}`);
    const button = element("button", "trip-entry-select");
    button.type = "button";
    button.setAttribute("aria-current", state.trip && tripKey(state.trip) === tripKey(trip) ? "true" : "false");
    const top = element("span", "trip-entry-top");
    top.append(element("span", "trip-entry-title", tripTitle(trip)));
    top.append(element("span", "trip-entry-count", `${trip.message_count} publish`));
    button.append(top);
    button.append(element("span", "trip-entry-time", formatDate(trip.started_at_ms)));
    button.append(element("span", "trip-entry-range", `SEQ ${trip.first_sequence} → ${trip.last_sequence}`));
    button.addEventListener("click", () => selectTrip(trip));
    entry.append(button);
    const actions = element("div", "trip-actions");
    const rename = element("button", "trip-action", "Rinomina");
    rename.type = "button";
    rename.addEventListener("click", () => renameTrip(trip));
    const remove = element("button", "trip-action is-danger", "Elimina");
    remove.type = "button";
    remove.addEventListener("click", () => deleteTrip(trip));
    actions.append(rename, remove);
    entry.append(actions);
    list.append(entry);
  }
}

async function renameTrip(trip) {
  const name = window.prompt("Nome del trip (massimo 80 caratteri):", tripTitle(trip));
  if (name === null) return;
  const current = beginRequest("mutation");
  try {
    const result = await requestJson(tripUrl(trip), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!current()) return;
    trip.trip_name = result.name;
    if (state.trip && tripKey(state.trip) === tripKey(trip)) state.trip.trip_name = result.name;
    renderTrips();
    renderTripHeader();
    showToast("Nome del trip aggiornato.");
  } catch (error) {
    if (!current() || error.name === "AbortError") return;
    showToast(`Impossibile rinominare il trip: ${error.message}`);
  }
}

async function deleteTrip(trip) {
  const title = tripTitle(trip);
  if (!window.confirm(`Eliminare “${title}” e i suoi ${trip.message_count} publish? Questa azione non si può annullare.`)) return;
  const current = beginRequest("mutation");
  try {
    const result = await requestJson(tripUrl(trip), { method: "DELETE" });
    if (!current()) return;
    state.requestGeneration++;
    stopPlayback();
    const wasSelected = state.trip && tripKey(state.trip) === tripKey(trip);
    state.trips = state.trips.filter((item) => tripKey(item) !== tripKey(trip));
    if (wasSelected) {
      state.trip = null;
      state.record = null;
      state.publishes = [];
      state.track = [];
      state.mapTripKey = "";
      state.index = 0;
    }
    renderTrips();
    if (wasSelected) await loadTrips(false);
    if (current()) showToast(`Trip eliminato (${result.deleted_messages} publish rimossi).`);
  } catch (error) {
    if (!current() || error.name === "AbortError") return;
    showToast(`Impossibile eliminare il trip: ${error.message}`);
  }
}

async function loadDevices(preferredDevice = state.deviceId) {
  const current = beginRequest("devices");
  const devices = await fetchAll("/devices");
  if (!current()) return;
  state.devices = devices;
  const select = byId("device-select");
  const liveSelect = byId("live-device-select");
  select.replaceChildren();
  liveSelect.replaceChildren();
  if (!state.devices.length) {
    state.requestGeneration++;
    state.requests.delete("live");
    state.livePollPending = false;
    select.append(new Option("Nessun dispositivo", ""));
    liveSelect.append(new Option("Nessun dispositivo", ""));
    select.disabled = true;
    liveSelect.disabled = true;
    state.deviceId = "";
    state.trips = [];
    state.trip = null;
    state.publishes = [];
    state.track = [];
    state.archiveTrack = [];
    state.liveSnapshot = null;
    state.record = null;
    renderTrips();
    renderCurrent();
    return;
  }
  select.disabled = false;
  liveSelect.disabled = false;
  for (const device of state.devices) {
    const option = new Option(device.device_id, device.device_id);
    select.append(option);
    liveSelect.append(new Option(device.device_id, device.device_id));
  }
  const waveDevice = state.devices.find((item) => /^wave(?:-|$)/i.test(item.device_id));
  const deviceId = state.devices.some((item) => item.device_id === preferredDevice)
    ? preferredDevice : (waveDevice?.device_id || state.devices[0].device_id);
  if (deviceId !== state.deviceId) {
    state.requestGeneration++;
    state.requests.delete("live");
    state.livePollPending = false;
    state.trip = null;
    state.record = null;
    state.liveSnapshot = null;
    state.publishes = [];
    state.track = [];
    state.archiveTrack = [];
    state.mapTripKey = "";
  }
  state.deviceId = deviceId;
  select.value = state.deviceId;
  liveSelect.value = state.deviceId;
  await loadTrips(true);
}

async function loadTrips(keepSelection = true) {
  if (!state.deviceId) return;
  const current = beginRequest("trips");
  const previousKey = keepSelection && state.trip ? tripKey(state.trip) : "";
  const trips = await fetchAll(`/devices/${encodeURIComponent(state.deviceId)}/trips`);
  if (!current()) return;
  state.trips = trips;
  renderTrips();
  const selected = state.trips.find((trip) => tripKey(trip) === previousKey) || state.trips[0] || null;
  if (selected && state.view === "archive") await selectTrip(selected, previousKey === tripKey(selected));
  else if (selected) state.trip = selected;
  else {
    state.trip = null;
    state.publishes = [];
    state.archiveTrack = [];
    state.index = 0;
    if (state.view === "archive") {
      state.record = null;
      state.track = [];
      state.mapTripKey = "";
    }
    renderTrips();
    renderCurrent();
  }
}

async function selectTrip(trip, preservePublish = false) {
  if (state.view !== "archive") return;
  state.requests.delete("trips");
  stopPlayback();
  const generation = ++state.requestGeneration;
  const previousIndex = preservePublish ? state.index : null;
  state.trip = trip;
  state.record = null;
  state.publishes = [];
  state.track = [];
  state.archiveTrack = [];
  state.pageOffset = 0;
  state.trackRevision++;
  state.index = 0;
  renderTrips();
  renderCurrent();
  try {
    const count = publishCount();
    const index = Math.max(0, Math.min(count - 1, previousIndex ?? count - 1));
    if (!await loadArchiveWindow(index, generation)) return;
    state.index = index;
    renderTripHeader();
    renderTimeline();
    await loadCurrentRecord(generation);
  } catch (error) {
    if (generation === state.requestGeneration && error.name !== "AbortError") showToast(error.message);
  }
}

function publishCount() {
  return Number.isInteger(state.trip?.message_count) ? state.trip.message_count : state.publishes.length;
}

function currentPublish() {
  return state.publishes[state.index - state.pageOffset];
}

async function loadArchiveWindow(index, generation) {
  const offset = Math.floor(index / ARCHIVE_PAGE_SIZE) * ARCHIVE_PAGE_SIZE;
  const params = { boot_id: state.trip.boot_id, trip_number: state.trip.trip_number,
    limit: ARCHIVE_PAGE_SIZE, offset };
  const base = `/devices/${encodeURIComponent(state.deviceId)}`;
  const [messages, track] = await Promise.all([
    requestJson(`${base}/messages?${queryString(params)}`),
    requestJson(`${base}/track?${queryString(params)}`),
  ]);
  if (generation !== state.requestGeneration || state.view !== "archive") return false;
  state.publishes = messages.items;
  state.pageOffset = offset;
  state.track = track.items;
  state.archiveTrack = track.items;
  state.trackRevision++;
  return true;
}

async function loadCurrentRecord(generation = state.requestGeneration) {
  if (state.view !== "archive") return false;
  const publish = currentPublish();
  if (!publish || !state.trip) {
    state.record = null;
    renderCurrent();
    return false;
  }
  const params = {
    boot_id: state.trip.boot_id,
    trip_number: state.trip.trip_number,
    sequence_number: publish.sequence_number,
  };
  try {
    const result = await requestJson(
      `/devices/${encodeURIComponent(state.deviceId)}/messages?${queryString(params)}`);
    if (generation !== state.requestGeneration) return false;
    state.record = result.item;
    renderTripHeader();
    renderTimeline();
    renderCurrent();
    return true;
  } catch (error) {
    if (generation !== state.requestGeneration || error.name === "AbortError") return false;
    showToast(`Impossibile leggere il publish: ${error.message}`);
    return false;
  }
}

function renderTripHeader() {
  const trip = state.trip;
  if (!trip) {
    byId("trip-kicker").textContent = "SELEZIONA UNA REGISTRAZIONE";
    byId("trip-title").textContent = "Telemetria";
    byId("trip-subtitle").textContent = "In attesa dei dati del backend";
    byId("trip-identity").replaceChildren();
    return;
  }
  byId("trip-kicker").textContent = "ARCHIVIO DI GUIDA";
  byId("trip-title").textContent = tripTitle(trip);
  byId("trip-subtitle").textContent = `${formatDate(trip.started_at_ms)} · ${trip.message_count} publish registrati`;
  const identity = byId("trip-identity");
  identity.replaceChildren();
  identity.append(element("span", "identity-tag", `BOOT ${trip.boot_id}`));
  identity.append(element("span", "identity-tag", `SEQ ${trip.first_sequence}–${trip.last_sequence}`));
}

function renderTimeline() {
  const slider = byId("publish-slider");
  const count = publishCount();
  slider.max = String(Math.max(0, count - 1));
  slider.value = String(Math.min(state.index, Math.max(0, count - 1)));
  slider.disabled = count < 2;
  byId("previous-button").disabled = count < 2 || state.index <= 0;
  byId("next-button").disabled = count < 2 || state.index >= count - 1;
  byId("step-back-button").disabled = count < 2 || state.index <= 0;
  byId("step-forward-button").disabled = count < 2 || state.index >= count - 1;
  const publish = currentPublish();
  const record = state.record;
  byId("sequence-label").textContent = publish ? `PUBLISH ${state.index + 1} / ${count} · SEQ ${publish.sequence_number}` : "PUBLISH — / —";
  byId("publish-time").textContent = record
    ? (record.utc_timestamp_ms > 0 ? formatDate(record.utc_timestamp_ms, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : `Ordine · SEQ ${record.sequence_number}`)
    : "--:--:--";
  byId("first-sequence").textContent = count ? `SEQ ${state.trip?.first_sequence ?? state.publishes[0]?.sequence_number}` : "SEQ —";
  byId("last-sequence").textContent = count ? `SEQ ${state.trip?.last_sequence ?? state.publishes.at(-1)?.sequence_number}` : "SEQ —";
  byId("track-window").textContent = count ? `Mappa: publish ${state.pageOffset + 1}–${state.pageOffset + state.publishes.length} / ${count}` : "Mappa: nessun publish";
}

async function moveIndex(index, automatic = false) {
  if (!automatic) stopPlayback();
  if (state.view !== "archive") return false;
  if (!publishCount()) return false;
  const target = Math.max(0, Math.min(publishCount() - 1, index));
  const generation = ++state.requestGeneration;
  try {
    if (target < state.pageOffset || target >= state.pageOffset + state.publishes.length) {
      if (!await loadArchiveWindow(target, generation)) return false;
    }
    if (generation !== state.requestGeneration) return false;
    state.index = target;
    state.record = null;
    renderCurrent();
    return loadCurrentRecord(generation);
  } catch (error) {
    if (generation === state.requestGeneration && error.name !== "AbortError") showToast(error.message);
    return false;
  }
}

function stopPlayback() {
  if (state.playback !== null) clearTimeout(state.playback.timer);
  state.playback = null;
  byId("play-label").textContent = "Riproduci";
  byId("play-button").setAttribute("aria-label", "Riproduci");
  byId("play-button").title = "Riproduci";
  byId("play-button").querySelector("span:first-child").textContent = "▶";
}

function replayTiming(current, next) {
  for (const [field, label] of [["utc_timestamp_ms", "Tempo UTC"], ["uptime_ms", "Tempo monotono ESP"]]) {
    const start = current?.[field], end = next?.[field];
    if (Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
      (field === "uptime_ms" ? start >= 0 : start > 0) && end > start) {
      return { delay: (end - start) / state.replaySpeed, label };
    }
  }
  return { delay: ORDER_STEP_MS / state.replaySpeed, label: "Ordine dei publish · durata non disponibile" };
}

async function schedulePlaybackStep() {
  if (state.playback === null) return;
  const playback = state.playback;
  const generation = state.requestGeneration;
  const nextIndex = state.index + 1;
  if (nextIndex >= publishCount()) { stopPlayback(); return; }
  const started = performance.now();
  try {
    let next = state.publishes[nextIndex - state.pageOffset];
    if (!next) {
      const params = { boot_id: state.trip.boot_id, trip_number: state.trip.trip_number,
        limit: 1, offset: nextIndex };
      const result = await requestJson(`/devices/${encodeURIComponent(state.deviceId)}/messages?${queryString(params)}`);
      next = result.items[0];
    }
    if (state.playback !== playback || generation !== state.requestGeneration) return;
    if (!next) { stopPlayback(); return; }
    const timing = replayTiming(currentPublish(), next);
    byId("replay-timing").textContent = `${timing.label} · ${state.replaySpeed}×`;
    // Accumulate deadlines so detail fetch latency does not add to every gap.
    const due = (playback.due ?? started) + timing.delay;
    playback.due = due;
    const step = async () => {
      if (state.playback !== playback || generation !== state.requestGeneration) return;
      const remaining = due - performance.now();
      if (remaining > 0) {
        playback.timer = setTimeout(step, Math.min(remaining, 2147483647));
        return;
      }
      const loaded = await moveIndex(nextIndex, true);
      if (state.playback !== playback) return;
      if (!loaded) { stopPlayback(); return; }
      schedulePlaybackStep();
    };
    playback.timer = setTimeout(step, Math.min(Math.max(0, due - performance.now()), 2147483647));
  } catch (error) {
    if (state.playback === playback && generation === state.requestGeneration) {
      stopPlayback();
      if (error.name !== "AbortError") showToast(error.message);
    }
  }
}

async function togglePlayback() {
  if (state.playback !== null) {
    stopPlayback();
    return;
  }
  if (!state.publishes.length) return;
  state.playback = { timer: null };
  const playback = state.playback;
  byId("play-label").textContent = "Pausa";
  byId("play-button").setAttribute("aria-label", "Pausa");
  byId("play-button").title = "Pausa";
  byId("play-button").querySelector("span:first-child").textContent = "Ⅱ";
  if (state.index >= publishCount() - 1) {
    const loaded = await moveIndex(0, true);
    if (state.playback !== playback) return;
    if (!loaded) {
      stopPlayback();
      return;
    }
  }
  schedulePlaybackStep();
}

function qualityClass(quality) {
  if (quality === 2) return "quality-badge is-stale";
  if (quality === 3) return "quality-badge is-invalid";
  if (quality === 0 || quality === undefined) return "quality-badge is-missing";
  return "quality-badge";
}

function qualityLabel(quality) {
  return QUALITY[quality] || "stato non definito";
}

function formatSignalValue(measurement, metadata) {
  if (!measurement || ![1, 2].includes(measurement.quality) || measurement.value === null || !Number.isFinite(Number(measurement.value))) return "—";
  const numeric = Number(measurement.value);
  const code = String(Math.round(numeric));
  if (metadata.choices && Object.hasOwn(metadata.choices, code)) {
    return `${code} · ${metadata.choices[code]}`;
  }
  const classification = metadata.classification || "";
  if (classification === "flag" || classification.includes("codificato")) {
    return `codice DBC ${numeric}`;
  }
  return Number.isInteger(numeric) ? String(numeric) : numeric.toLocaleString("it-IT", { maximumFractionDigits: 3 });
}

function createSignalRow({ label, origin, value, unit, quality, confidence, missing = false }) {
  const row = element("div", "signal-row");
  const labelCell = element("div");
  labelCell.append(element("span", "signal-label", label));
  labelCell.append(element("span", "signal-origin", origin));
  const valueCell = element("div", "signal-value", value);
  if (unit) valueCell.append(element("span", "signal-unit", unit));
  const badge = element("span", qualityClass(missing ? 0 : quality), missing ? "non ricevuto" : qualityLabel(quality));
  const confidenceCell = element("span", "confidence", confidence || "");
  row.append(labelCell, valueCell, badge, confidenceCell);
  return row;
}

function renderSignals() {
  const root = byId("signal-groups");
  root.replaceChildren();
  const record = state.record;
  const measurements = new Map((record?.dbc_measurements || []).map((item) => [`${item.can_id}:${item.signal_name}`, item]));
  const grouped = new Map();
  const query = state.search.trim().toLocaleLowerCase("it");
  for (const metadata of state.catalog) {
    const measurement = measurements.get(`${metadata.can_id}:${metadata.signal_name}`);
    if (!measurement && !state.showMissing) continue;
    const haystack = `${metadata.label} ${metadata.signal_name} ${metadata.message_name} ${metadata.can_id.toString(16)} ${metadata.category}`.toLocaleLowerCase("it");
    if (query && !haystack.includes(query)) continue;
    const category = metadata.category || "Stati e configurazione";
    if (!grouped.has(category)) grouped.set(category, []);
    grouped.get(category).push({ metadata, measurement });
  }
  for (const measurement of record?.measurements || []) {
    const semantic = SEMANTIC_SIGNALS[measurement.signal_id];
    if (!semantic) continue;
    const item = {
      can_id: null,
      signal_name: `SignalId ${measurement.signal_id}`,
      message_name: "Envelope semantico",
      label: semantic.label,
      unit: semantic.unit,
      category: semantic.category,
      classification: "misura semantica",
      translated: true,
    };
    const haystack = `${item.label} ${item.signal_name} ${item.category}`.toLocaleLowerCase("it");
    if (query && !haystack.includes(query)) continue;
    if (!grouped.has(item.category)) grouped.set(item.category, []);
    grouped.get(item.category).push({ metadata: item, measurement, semantic: true });
  }
  const categories = [...grouped.keys()].sort((a, b) => {
    const ai = CATEGORY_ORDER.indexOf(a);
    const bi = CATEGORY_ORDER.indexOf(b);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi) || a.localeCompare(b, "it");
  });
  let visible = 0;
  for (const category of categories) {
    const items = grouped.get(category).sort((a, b) =>
      a.metadata.can_id - b.metadata.can_id || a.metadata.signal_name.localeCompare(b.metadata.signal_name));
    visible += items.length;
    const observedCount = items.filter((item) => item.measurement).length;
    const details = element("details", "signal-group");
    details.open = observedCount > 0 || state.showMissing;
    const summary = element("summary");
    summary.append(element("span", "signal-group-title", category));
    summary.append(element("span", "group-count", `${observedCount} / ${items.length} presenti`));
    details.append(summary);
    const tableHead = element("div", "signal-table-head");
    for (const heading of ["SEGNALE", "VALORE", "QUALITA", "ORIGINE / CONFIDENZA"]) tableHead.append(element("span", "", heading));
    details.append(tableHead);
    for (const { metadata, measurement, semantic } of items) {
      const origin = semantic
        ? `ID semantico ${measurement.signal_id} · ${measurement.source === 1 ? "DBC" : "sorgente non definita"}`
        : `${metadata.signal_name} · 0x${metadata.can_id.toString(16).toUpperCase().padStart(3, "0")} ${metadata.message_name}`;
      details.append(createSignalRow({
        label: metadata.label,
        origin,
        value: formatSignalValue(measurement, metadata),
        unit: metadata.unit,
        quality: measurement?.quality,
        confidence: measurement ? `${metadata.classification}${metadata.confidence ? ` · ${metadata.confidence}` : ""}` : "catalogo DBC",
        missing: !measurement,
      }));
    }
    root.append(details);
  }
  byId("visible-count").textContent = `${visible} segnali`;
  if (!visible) root.append(element("div", "no-signals", state.catalog.length ? "Nessun segnale ricevuto nel publish selezionato." : "Catalogo segnali non disponibile."));
}

function renderSummary() {
  renderMobileNetwork();
  renderGpsIndicator();
  const record = state.record;
  const dbc = new Map((record?.dbc_measurements || []).map((item) => [`${item.can_id}:${item.signal_name}`, item]));
  const semantic = new Map((record?.measurements || []).map((item) => [item.signal_id, item]));
  const speed = semantic.get(2) || dbc.get("781:P263_VehV_VPsvValWhlFrtL");
  const rpm = semantic.get(1) || dbc.get("520:P000_Com_nEng");
  const gear = semantic.get(4) || dbc.get("840:P152_Gearbx_stGear");
  const temperature = dbc.get("1458:P146_Com_tEnvT");
  for (const [id, measurement] of [["speed", speed], ["rpm", rpm], ["gear", gear], ["temp", temperature]]) {
    const badge = byId(`summary-${id}-quality`);
    badge.className = qualityClass(measurement?.quality);
    badge.textContent = measurement ? qualityLabel(measurement.quality) : "non osservato";
    const age = measurement?.age_ms;
    byId(`summary-${id}-age`).textContent = measurement && measurement.quality !== 0 && Number.isFinite(age)
      ? `Età CAN al publish: ${age} ms` : "Età CAN non disponibile";
  }
  byId("summary-speed").textContent = speed && speed.quality !== 3 ? formatSignalValue(speed, {}) : "—";
  byId("summary-rpm").textContent = rpm && rpm.quality !== 3 ? formatSignalValue(rpm, {}) : "—";
  byId("summary-gear").textContent = gear && gear.quality !== 3 ? formatSignalValue(gear, { classification: "enum" }) : "—";
  byId("summary-temp").textContent = temperature && temperature.quality !== 3 ? formatSignalValue(temperature, {}) : "—";
  const gps = record?.gps;
  byId("summary-position").textContent = gps?.fix_valid
    ? `${Number(gps.latitude).toFixed(4)}, ${Number(gps.longitude).toFixed(4)}` : "Nessun fix";
}

function renderGpsIndicator() {
  const gps = state.record?.gps;
  const live = state.view === 'live', snapshot = state.liveSnapshot;
  const age = snapshot ? Math.max(0,snapshot.age_ms || 0) + Math.max(0,performance.now()-state.liveSnapshotAt) : Infinity;
  const offline = live && (!snapshot?.online || age > LIVE_TIMEOUT_MS);
  let label = !state.record ? 'In attesa GPS' : !gps ? 'Nessun dato GPS' : 'Nessun fix', level = 0;
  let className = 'rssi-indicator is-muted', detail = '';
  if (gps?.fix_valid === true) {
    const mode = gps.fix_mode, sats = gps.sats_total;
    const valid = (mode === 2 || mode === 3) && Number.isInteger(sats) &&
      sats >= (mode === 3 ? 4 : 3) && sats <= 255 &&
      Number.isFinite(gps.latitude) && Math.abs(gps.latitude) <= 90 &&
      Number.isFinite(gps.longitude) && Math.abs(gps.longitude) <= 180;
    if (valid) {
      level = sats >= 12 ? 5 : sats >= 8 ? 4 : sats >= 6 ? 3 : sats >= 4 ? 2 : 1;
      label = `Fix ${mode}D · ${sats} satelliti usati${offline ? ' · ultima lettura' : ''}`;
      className = `rssi-indicator${offline ? ' is-muted' : mode === 2 ? ' is-fair' : ''}`;
      detail = Number.isFinite(gps.hdop) && gps.hdop > 0 ? `HDOP: ${gps.hdop.toFixed(1)}` : 'HDOP non disponibile';
    } else label = 'Dati GPS incoerenti';
  }
  if (offline && level === 0) label += ' · ESP non in linea';
  byId('summary-gps-indicator').className = className;
  byId('summary-gps-indicator').setAttribute('aria-label',`GPS: ${label}${level ? `, ${level} tacche su 5. ${detail}` : ''}`);
  byId('summary-gps-strength').textContent = label;
  byId('summary-gps-detail').textContent = detail;
  for (let i=1;i<=5;i++) byId(`gps-bar-${i}`).className = i <= level ? 'is-lit' : '';
}

function mobileNetworkCards(record, elapsed = 0, offline = false) {
  const network = record?.mobile_network;
  const missing = !record ? "in attesa" : network?.absence_reason === 'legacy_absent' ||
    !network && record.schema_version === 3 ? "non presente nel trip" : "non fornito";
  const absence = {NEVER_OBSERVED:'mai osservato', UNKNOWN_VALUE:'non disponibile',
    NOT_REPORTED:'non riportato', NOT_SUPPORTED:'non supportato', NO_SERVICE:'nessun servizio'};
  const outcomes = {NEVER:'mai eseguito', OK:'riuscito', ERROR:'errore AT', TIMEOUT:'timeout',
    LINK_LOST:'connessione persa', INVALID_RESPONSE:'risposta invalida', UNSUPPORTED:'non supportato'};
  return ['power', 'connection'].map(kind => {
    const field = network?.present ? network[kind] : null;
    const o = field?.observation;
    if (!o) return {value:'—', label:missing, className:'quality-badge is-missing',
      age:'Nessuna osservazione', attempt:''};
    let age = null;
    try { if (o.has_observation) age = observationUint(o.age_ms) + BigInt(Math.max(0, Math.floor(elapsed))); }
    catch { return {value:'—', label:'dato invalido', className:'quality-badge is-invalid', age:'Età non disponibile', attempt:''}; }
    const ttl = Number.isSafeInteger(network.ttl_ms) && network.ttl_ms > 0 ? network.ttl_ms : 15000;
    const fresh = age !== null && age < BigInt(ttl) && !o.invalidated && o.absence_reason === 'AVAILABLE';
    let value = '—';
    if (!o.invalidated && kind === 'power' && Number.isFinite(field.rssi_dbm) && field.rssi_dbm < 0) {
      value = `${field.relation === 'AT_MOST' ? '≤' : field.relation === 'AT_LEAST' ? '≥' : ''}${field.rssi_dbm}`;
    } else if (!o.invalidated && kind === 'connection' && ['2G','3G','4G'].includes(field.technology)) value = field.technology;
    let label = o.invalidated ? (o.absence_reason === 'NO_SERVICE' ? 'nessun servizio' : 'invalidato') :
      absence[o.absence_reason] || (fresh ? 'aggiornato' : 'scaduto');
    if (offline) label = `${fresh ? 'ultima lettura' : label} · ESP non in linea`;
    const className = `quality-badge ${o.invalidated ? 'is-invalid' :
      value === '—' ? 'is-missing' : !fresh || offline ? 'is-stale' : ''}`.trim();
    return {value, label, className,
      age:age === null ? 'Nessuna osservazione' : `${state.view === 'live' ? 'Età lettura' : 'Età al publish'}: ${age/1000n},${String(age%1000n).padStart(3,'0')} s`,
      attempt:`Ultimo tentativo: ${outcomes[o.attempt_status] || 'esito sconosciuto'}`};
  });
}

function rssiIndicator(record, card, offline = false) {
  const network = record?.mobile_network, power = network?.power;
  const technology = network?.connection?.technology;
  const valid = network?.present && card.value !== '—' &&
    power?.observation?.has_observation && power.observation.absence_reason === 'AVAILABLE' &&
    !power.observation.invalidated && Number.isFinite(power.rssi_dbm) && power.rssi_dbm < 0;
  const ranges = technology === '4G'
    ? '4G · Molto debole: ≤−95; debole: >−95 e <−85; discreto: da −85 a <−75; buono: da −75 a −65; forte: >−65 dBm.'
    : ['2G','3G'].includes(technology)
      ? `${technology} · Molto debole: ≤−110; debole: >−110 e <−100; discreto: da −100 a <−85; buono: da −85 a <−70; forte: ≥−70 dBm.`
      : 'La scala richiede la tecnologia osservata.';
  if (!valid) return {level:0,label:'Nessuna misura',className:'rssi-indicator is-muted',ranges};
  // Never apply a RAT scale using invalidated or missing connection data.
  const connection = network.connection?.observation;
  if (!['2G','3G','4G'].includes(technology) || !connection?.has_observation ||
      connection.invalidated || connection.absence_reason !== 'AVAILABLE') {
    return {level:0,label:'Scala non disponibile',className:'rssi-indicator is-muted',ranges:'La scala richiede la tecnologia osservata.'};
  }
  const dbm = power.rssi_dbm;
  const level = technology === '4G' ? (dbm <= -95 ? 1 : dbm < -85 ? 2 : dbm < -75 ? 3 : dbm <= -65 ? 4 : 5)
    : (dbm <= -110 ? 1 : dbm < -100 ? 2 : dbm < -85 ? 3 : dbm < -70 ? 4 : 5);
  // A bound inside the scale cannot determine a single strength category.
  if (power.relation !== 'EXACT' && !((power.relation === 'AT_MOST' && level === 1) ||
      (power.relation === 'AT_LEAST' && level === 5))) {
    return {level:0,label:'Limite RSSI',className:'rssi-indicator is-muted',ranges};
  }
  let stale = card.className.includes('is-stale');
  try { stale ||= observationUint(connection.age_ms) >= BigInt(network.ttl_ms || 15000); }
  catch { stale = true; }
  const name = ['','Molto debole','Debole','Discreto','Buono','Forte'][level];
  return {level,label:`${name}${offline ? ' · ultima lettura' : stale ? ' · scaduto' : ''}`,ranges,
    className:`rssi-indicator${offline || stale ? ' is-muted' : level <= 2 ? ' is-weak' : level === 3 ? ' is-fair' : ''}`};
}

function renderMobileNetwork() {
  const live = state.view === 'live', snapshot = state.liveSnapshot;
  const elapsed = live && snapshot ? Math.max(0, snapshot.age_ms || 0) +
    Math.max(0, performance.now() - state.liveSnapshotAt) : 0;
  const offline = live && (!snapshot?.online || elapsed > LIVE_TIMEOUT_MS);
  let record = state.record;
  if (live && record?.mobile_network?.present) {
    const network = {...record.mobile_network};
    for (const kind of ['power','connection']) {
      const field = network[kind], o = field?.observation;
      if (!o?.has_observation) { mobileClocks[kind] = null; continue; }
      try {
        let age = observationUint(o.age_ms) + BigInt(Math.max(0,Math.floor(elapsed)));
        const now = performance.now();
        const key = `${state.contextGeneration}:${state.deviceId}:${record.boot_id}:${record.trip_number}:${o.observed_uptime_ms}`;
        const clock = mobileClocks[kind];
        if (clock?.key === key) {
          const advancing = clock.age + BigInt(Math.max(0,Math.floor(now-clock.at)));
          if (advancing > age) age = advancing;
        }
        mobileClocks[kind] = {key,age,at:now};
        network[kind] = {...field,observation:{...o,age_ms:String(age)}};
      } catch { /* The formatter reports invalid API ages. */ }
    }
    record = {...record,mobile_network:network};
  } else { mobileClocks.power = mobileClocks.connection = null; }
  const cards = mobileNetworkCards(record, live ? 0 : elapsed, offline);
  const strength = rssiIndicator(record, cards[0], offline);
  byId('summary-rssi-indicator').className = strength.className;
  byId('summary-rssi-indicator').setAttribute('aria-label',
    `Potenza ricevuta: ${strength.label}${strength.level ? `, ${strength.level} tacche su 5, ${cards[0].value} dBm` : ''}`);
  byId('summary-rssi-strength').textContent = strength.label;
  byId('summary-rssi-ranges').textContent = strength.ranges;
  for (let level = 1; level <= 5; ++level) byId(`rssi-bar-${level}`).className = level <= strength.level ? 'is-lit' : '';
  for (const [index,id] of ['rssi','technology'].entries()) {
    const card = cards[index];
    byId(`summary-${id}`).textContent = card.value;
    byId(`summary-${id}-quality`).textContent = card.label;
    byId(`summary-${id}-quality`).className = card.className;
    byId(`summary-${id}-age`).textContent = card.age;
    byId(`summary-${id}-attempt`).textContent = card.attempt;
  }
}

const mobileClocks = {power:null,connection:null}; // Two anchors only, no trip history.

function renderGps() {
  const root = byId("gps-panel");
  root.replaceChildren();
  const gps = state.record?.gps;
  if (!gps) {
    root.className = "support-grid empty-panel";
    root.textContent = "Nessun dato GPS nel publish selezionato";
    return;
  }
  root.className = "support-grid";
  const fixModes = { 0: "non disponibile", 1: "senza fix", 2: "2D", 3: "3D", 4: "RTK", 5: "RTK float" };
  const values = [
    ["Latitudine", `${Number(gps.latitude).toFixed(6)}°`, ""],
    ["Longitudine", `${Number(gps.longitude).toFixed(6)}°`, ""],
    ["Altitudine", gps.altitude_m, "m"],
    ["Velocita GPS", gps.speed_kmh, "km/h"],
    ["Direzione", gps.course_deg, "°"],
    ["Precisione PDOP", gps.pdop, ""],
    ["Precisione HDOP", gps.hdop, ""],
    ["Precisione VDOP", gps.vdop, ""],
    ["Satelliti GPS", gps.sats_gps, ""],
    ["Satelliti GLONASS", gps.sats_glo, ""],
    ["Satelliti BeiDou", gps.sats_bd, ""],
    ["Satelliti Galileo", gps.sats_gal, ""],
    ["Satelliti totali", gps.sats_total, ""],
    ["Tipo fix", fixModes[gps.fix_mode] || `codice ${gps.fix_mode}`, ""],
    ["Fix valido", gps.fix_valid ? "si" : "no", ""],
  ];
  for (const [label, value, unit] of values) {
    const item = element("div", "support-item");
    item.append(element("span", "support-label", label));
    const output = element("span", "support-value", typeof value === "number" ? Number(value).toLocaleString("it-IT", { maximumFractionDigits: 3 }) : String(value));
    if (unit) output.append(element("small", "", ` ${unit}`));
    item.append(output);
    root.append(item);
  }
}

function validGpsPoint(record) {
  const gps = record?.gps;
  const latitude = Number(gps?.latitude);
  const longitude = Number(gps?.longitude);
  return Boolean(gps?.fix_valid && Number.isFinite(latitude) && Number.isFinite(longitude) &&
    latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180 &&
    !(latitude === 0 && longitude === 0));
}

function ensureMap() {
  if (state.map || !window.L) return state.map;
  state.map = L.map("trip-map", { preferCanvas: true });
  L.tileLayer("/map/tiles/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).on("tileerror", () => {
    state.mapTileFailed = true;
    byId("map-status").textContent = "Sfondo mappa non disponibile; tracciato GPS visibile.";
  }).addTo(state.map);
  state.map.setView([41.9, 12.5], 5);
  return state.map;
}

function loadLeafletFallback() {
  if (window.L || state.mapLibraryLoading || state.mapLibraryFailed) return;
  state.mapLibraryLoading = true;
  if (!byId("leaflet-style")) {
    const style = document.createElement("link");
    style.id = "leaflet-style";
    style.rel = "stylesheet";
    style.href = "/gui/vendor/leaflet/leaflet.css";
    document.head.append(style);
  }
  const script = document.createElement("script");
  script.src = "/gui/vendor/leaflet/leaflet.js";
  script.onload = () => {
    state.mapLibraryLoading = false;
    renderMap();
  };
  script.onerror = () => {
    state.mapLibraryLoading = false;
    state.mapLibraryFailed = true;
    byId("map-empty").textContent = "Mappa non caricata: libreria non disponibile. Aggiorna la pagina.";
  };
  document.head.append(script);
}

function appendLiveTrackPoint(record) {
  const key = `${state.deviceId}:${record?.boot_id}:${record?.trip_number}`;
  if (state.liveTrackKey !== key) {
    state.track = [];
    state.liveTrackKey = key;
    state.trackRevision++;
  }
  if (!validGpsPoint(record)) return;
  const gps = record.gps;
  const point = {
    sequence_number: record.sequence_number,
    fix_valid: true,
    latitude: Number(gps.latitude),
    longitude: Number(gps.longitude),
  };
  const previous = state.track[state.track.length - 1];
  if (!previous || previous.sequence_number < point.sequence_number) {
    state.track.push(point);
    if (state.track.length > LIVE_TRACK_LIMIT) state.track = state.track.slice(-LIVE_TRACK_LIMIT / 2);
    state.trackRevision++;
  }
}

function renderMap() {
  const empty = byId("map-empty");
  const key = `${state.deviceId}:${state.view}:${state.view === "archive" && state.trip
    ? `${tripKey(state.trip)}:${state.pageOffset}` : state.liveTrackKey}`;
  const changed = state.mapRenderedRevision !== state.trackRevision || state.mapTripKey !== key;
  const points = changed ? state.track.filter((point) => validGpsPoint({ gps: point })) : null;
  if (changed && !points.length) {
    if (state.mapLine) state.mapLine.remove();
    if (state.mapMarker) state.mapMarker.remove();
    state.mapLine = null;
    state.mapMarker = null;
    state.mapRenderedRevision = state.trackRevision;
    state.mapRenderedCount = 0;
    state.mapTripKey = key;
    empty.hidden = false;
    empty.textContent = "Il campione visualizzato non contiene coordinate GPS valide.";
    byId("map-status").textContent = "Nessun fix GPS nella finestra visualizzata.";
    return;
  }
  if (!changed && !state.mapLine && state.mapRenderedCount === 0) return;
  if (!window.L) {
    empty.hidden = false;
    empty.textContent = state.mapLibraryFailed ? "Mappa non caricata. Controlla la connessione e aggiorna la pagina." : "Caricamento della mappa…";
    loadLeafletFallback();
    return;
  }
  const map = ensureMap();
  empty.hidden = true;
  if (changed) {
    const coordinates = points.map((point) => [Number(point.latitude), Number(point.longitude)]);
    if (!state.mapLine) {
      state.mapLine = L.polyline(coordinates, { color: "#df6746", weight: 4, opacity: 0.9 }).addTo(map);
    } else if (state.view === "live" && state.mapTripKey === key && points.length === state.mapRenderedCount + 1) {
      state.mapLine.addLatLng(coordinates.at(-1));
    } else state.mapLine.setLatLngs(coordinates);
    if (state.mapTripKey !== key) map.fitBounds(state.mapLine.getBounds(), { padding: [24, 24], maxZoom: 17 });
    state.mapTripKey = key;
    state.mapRenderedRevision = state.trackRevision;
    state.mapRenderedCount = points.length;
  }
  const sequence = state.record?.sequence_number ?? currentPublish()?.sequence_number;
  const current = state.view === "archive"
    ? state.track.findLast((point) => validGpsPoint({gps: point}) && point.sequence_number <= sequence)
    : state.track.at(-1);
  if (!current) {
    if (state.mapMarker) state.mapMarker.remove();
    state.mapMarker = null;
    return;
  }
  const position = [Number(current.latitude), Number(current.longitude)];
  if (!state.mapMarker) state.mapMarker = L.circleMarker(position, {
    radius: 7, color: "#182526", weight: 2, fillColor: "#68c6a7", fillOpacity: 1,
  }).addTo(map);
  else state.mapMarker.setLatLng(position);
  if (changed && state.view === "live") map.panTo(position, { animate: false });
  if (!state.mapTileFailed) byId("map-status").textContent = state.view === "live"
    ? `Percorso live recente: ${state.track.length} fix (limite ${LIVE_TRACK_LIMIT}).`
    : "Tracciato della finestra di publish selezionata.";
  setTimeout(() => map.invalidateSize(), 0);
}

function renderHealth() {
  const root = byId("health-panel");
  root.replaceChildren();
  const record = state.record;
  const blocks = [
    ["CAN", record?.can_health, {
      frames_received: "Frame ricevuti", read_errors: "Errori lettura", controller_overflows: "Overflow controller",
      queue_dropped: "Frame scartati", queue_high_watermark: "Picco coda",
    }],
    ["RETE", record?.network_health, {
      state: "Stato", action_attempts: "Tentativi azione", action_failures: "Errori azione",
      publish_attempts: "Tentativi publish", publish_failures: "Errori publish",
      last_publish_uptime_ms: "Ultimo publish (uptime)", last_publish_latency_ms: "Latenza ultimo publish",
    }],
    ["REGISTRAZIONE", record, {
      schema_version: "Versione envelope", sequence_number: "Numero publish", uptime_ms: "Uptime",
      firmware_version: "Firmware", boot_id: "Boot ID", trip_number: "Numero trip",
    }],
  ];
  for (const [title, source, labels] of blocks) {
    const block = element("div", "health-block");
    block.append(element("h3", "", title));
    for (const [key, label] of Object.entries(labels)) {
      const value = source?.[key];
      const row = element("div", "health-row");
      row.append(element("span", "", label));
      let formatted = value === undefined || value === null ? "—" : String(value);
      if (key === "state" && value !== undefined) formatted = NETWORK_STATES[value] || `codice ${value}`;
      if (key === "uptime_ms" || key === "last_publish_uptime_ms" || key === "last_publish_latency_ms") formatted += " ms";
      row.append(element("span", "", formatted));
      block.append(row);
    }
    root.append(block);
  }
}

function renderRawFrames() {
  const body = byId("raw-frames");
  body.replaceChildren();
  const frames = state.record?.raw_frames || [];
  byId("raw-count").textContent = `${frames.filter((frame) => frame.observed).length} / ${frames.length} frame osservati`;
  for (const frame of frames) {
    const row = document.createElement("tr");
    row.append(element("td", "", `0x${Number(frame.can_id).toString(16).toUpperCase().padStart(3, "0")}`));
    row.append(element("td", "", frame.observed ? "ricevuto" : "non osservato"));
    row.append(element("td", "raw-bytes", frame.observed ? `${frame.data_hex || ""} · DLC ${frame.dlc}` : "—"));
    row.append(element("td", "", frame.observed ? `${frame.age_ms} ms` : "—"));
    body.append(row);
  }
  if (!frames.length) {
    const row = document.createElement("tr");
    const cell = element("td", "", "Il contratto di questo publish non contiene snapshot raw CAN.");
    cell.colSpan = 4;
    row.append(cell);
    body.append(row);
  }
}


function observationUint(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > 18446744073709551615n)
    throw new Error('Identita o uptime uint64 non valido');
  return BigInt(value);
}
function observationTime(value) {
  const n = observationUint(value);
  return `${n / 1000n}.${String(n % 1000n).padStart(3,'0')}`;
}
const RADIO_PAGE = 500, RADIO_POINTS = 256, RADIO_POLL_MS = 5000;
const radio = {enabled:false,key:'',generation:0,controller:null,rows:[],cursor:null,
  summary:null,from:'0',to:'0',follow:true,loading:false,error:'',lastLoad:0,
  seenId:null,seenAt:0,timer:null};
function resetRadio() {
  radio.controller?.abort(); clearTimeout(radio.timer); radio.timer=null; radio.generation++;
  radio.controller=null;radio.rows=[];radio.summary=null;radio.cursor=null;
  radio.key='';radio.follow=true;radio.loading=false;radio.error='';radio.lastLoad=0;
  radio.seenId=null;radio.seenAt=0;
}
function radioQuality(rf, elapsed=0, online=true) {
  if (!rf.has_observation || rf.rssi_code===99) return 'UNAVAILABLE';
  return !online || rf.quality!=='VALID' || observationUint(rf.age_ms)+BigInt(Math.max(0,Math.floor(elapsed)))>=15000n ? 'STALE':'VALID';
}
function radioSignal(rf, quality=rf.quality) {
  if (!rf.has_observation || rf.rssi_code===99) return 'RSSI non disponibile (CSQ 99)';
  const relation=rf.rssi_relation==='AT_MOST'?'<= ':rf.rssi_relation==='AT_LEAST'?'>= ':'';
  const category=quality==='VALID'?(rf.rssi_code<10?'Debole':rf.rssi_code<20?'Medio':'Forte'):null;
  return `${relation}${rf.rssi_dbm} dBm / CSQ ${rf.rssi_code}${category?` / ${category}`:''}`;
}
function validateRadioRow(row, record=state.record) {
  if (!row || row.schema_version!==1 || row.device_id!==state.deviceId || row.boot_id!==String(record.boot_id)) throw new Error('Identita radio inattesa');
  if (observationUint(row.diagnostic_id)===0n) throw new Error('ID radio nullo');
  const now=observationUint(row.created_uptime_ms);
  const checkRf=(rf,at)=>{
    if (!rf || typeof rf.has_observation!=='boolean' || !['VALID','STALE','UNAVAILABLE'].includes(rf.quality) ||
      !Number.isInteger(rf.rssi_code) || !(rf.rssi_code>=0&&rf.rssi_code<=31||rf.rssi_code===99) ||
      !Number.isInteger(rf.ber_code) || !(rf.ber_code>=0&&rf.ber_code<=7||rf.ber_code===99)) throw new Error('RF non valida');
    const observed=observationUint(rf.observed_uptime_ms);
    if (observed>at || rf.has_observation && observationUint(rf.age_ms)!==at-observed) throw new Error('Eta RF non valida');
    if (rf.has_observation && rf.rssi_code!==99) {
      const relation=rf.rssi_code===0?'AT_MOST':rf.rssi_code===31?'AT_LEAST':'EXACT';
      if (rf.rssi_dbm!==-113+2*rf.rssi_code || rf.rssi_relation!==relation) throw new Error('Limite RSSI non valido');
    } else if (rf.rssi_dbm!==null || rf.quality!=='UNAVAILABLE') throw new Error('RSSI assente non canonico');
  };
  checkRf(row.rf,now);
  const reg=row.registration;
  if (!reg || typeof reg.has_observation!=='boolean' || observationUint(reg.observed_uptime_ms)>now ||
      reg.has_observation && (!Number.isInteger(reg.status)||![0,1,2,3,4,5,6,7,11].includes(reg.status)||
        observationUint(reg.age_ms)!==now-observationUint(reg.observed_uptime_ms))) throw new Error('Registrazione non valida');
  if (row.last_loss) {
    const loss=row.last_loss,at=observationUint(loss.observed_uptime_ms);
    if (observationUint(loss.loss_id)===0n || at>now || !['MQTT','PDP','REGISTRATION','MODEM','PUBLISH_UNCONFIRMED'].includes(loss.kind)) throw new Error('Loss non valida');
    checkRf(loss.rf_before_loss,at);
  }
  return row;
}
function normalizeRadio(rows,record=state.record) {
  if (!Array.isArray(rows)||rows.length>RADIO_PAGE) throw new Error('Pagina radio oltre limite');
  const unique=new Map();
  for (const row of rows) {
    validateRadioRow(row,record);const prior=unique.get(row.diagnostic_id);
    if (prior && JSON.stringify(prior)!==JSON.stringify(row)) throw new Error('Identita radio in conflitto');
    unique.set(row.diagnostic_id,row);
  }
  return [...unique.values()].sort((a,b)=>{
    const at=observationUint(a.created_uptime_ms),bt=observationUint(b.created_uptime_ms);
    const ai=observationUint(a.diagnostic_id),bi=observationUint(b.diagnostic_id);
    return at<bt?-1:at>bt?1:ai<bi?-1:ai>bi?1:0;
  });
}
function radioX(value) {
  const from=observationUint(radio.from),to=observationUint(radio.to);
  return Math.max(0,Math.min(100,Number((observationUint(value)-from)*10000n/(to-from||1n))/100));
}
function radioLosses(rows) {
  if (!rows.length) return [];
  const unique=new Map(),from=observationUint(radio.from),to=observationUint(radio.to);
  for (const row of rows) if (row.last_loss) {
    const loss=row.last_loss,at=observationUint(loss.observed_uptime_ms);
    const previous=unique.get(loss.loss_id);
    if (previous && JSON.stringify(previous)!==JSON.stringify(loss)) throw new Error('Loss ripetuta in conflitto');
    if (at>=from && at<=to) unique.set(loss.loss_id,loss);
  }
  return [...unique.values()].sort((a,b)=>observationUint(a.observed_uptime_ms)<observationUint(b.observed_uptime_ms)?-1:1);
}
function renderRadio() {
  byId('radio-content').hidden=!radio.enabled;
  byId('radio-toggle').textContent=radio.enabled?'Nascondi segnale':'Mostra segnale';
  byId('radio-toggle').setAttribute('aria-expanded',String(radio.enabled));
  if (!radio.enabled) return;
  const live=state.view==='live',snapshot=state.liveSnapshot;
  const online=!live || Boolean(snapshot?.online && snapshot.age_ms+Math.max(0,performance.now()-state.liveSnapshotAt)<=LIVE_TIMEOUT_MS);
  const current=radio.summary,rf=current?.rf;
  const elapsed=live&&radio.seenId?Math.max(0,performance.now()-radio.seenAt):0;
  let extraAge=BigInt(Math.floor(elapsed));
  let reference=null;
  try {reference=live?recordRadioUptime():observationUint(radio.to);} catch { /* Invalid manual range has no current estimate. */ }
  if (current && reference!==null) {
    const delta=reference-observationUint(current.created_uptime_ms);
    if (delta>extraAge) extraAge=delta;
  }
  const quality=rf?radioQuality(rf,Number(extraAge>15000n?15000n:extraAge),online):'UNAVAILABLE';
  byId('radio-status').textContent=radio.error || (radio.loading?'Caricamento segnale...':
    !radio.key?'Seleziona un publish.':!radio.rows.length?'Nessuna diagnostica in questo intervallo; i vecchi trip possono non contenerla.':
    `Uptime ${observationTime(radio.from)} - ${observationTime(radio.to)} s; ${live?'vista live':'letture archiviate al tempo ESP'}.`);
  const age=rf?.has_observation?`${observationUint(rf.age_ms)+extraAge} ms`:'non disponibile';
  byId('radio-current').textContent=current?
    `${live?'Ultima lettura ricevuta':'Ultima lettura entro il termine selezionato'}: ${radioSignal(rf,quality)}; ${quality}; eta ${age}. BER ${rf.ber_code===99?'non disponibile':`${rf.ber_code}: ${rf.ber_interval}`}. ${live?`Eta estesa con uptime snapshot e tempo dalla prima osservazione nel browser, non clock sincronizzati. ${!online?'ESP non in linea; nessuna conferma attuale.':elapsed>=15000?'Nessuna nuova diagnostica ricevuta da almeno 15 s.':''}`:''}`:
    'Segnale non disponibile; assenza diagnostica non significa potenza zero.';
  const reg=current?.registration;
  byId('radio-registration').textContent=reg?.has_observation?
    `Registrazione CEREG ${reg.status}; eta propria ${observationUint(reg.age_ms)+extraAge} ms. Stato osservato, non prova di connessione MQTT.`:'Registrazione non disponibile.';
  const loss=current?.last_loss;
  byId('radio-loss').textContent=loss?
    `Ultima loss osservata #${loss.loss_id} a ${observationTime(loss.observed_uptime_ms)} s: ${loss.kind}. RF prima della loss: ${radioSignal(loss.rf_before_loss)}; ${loss.rf_before_loss.quality}, eta ${loss.rf_before_loss.age_ms??'non disponibile'} ms. Riepilogo parziale; storia offline sconosciuta.`:
    'Nessuna loss disponibile nel riepilogo; non certifica assenza di disconnessioni.';
  const chart=byId('radio-chart'),table=byId('radio-rows');chart.replaceChildren();table.replaceChildren();
  const losses=radioLosses(radio.rows).slice(0,64);
  const points=radio.rows.filter(row=>radioQuality(row.rf)==='VALID' &&
    observationUint(row.rf.observed_uptime_ms)>=observationUint(radio.from)).slice(0,RADIO_POINTS-losses.length);
  for (const row of points) {
    const mark=element('span','radio-point');mark.style.left=`${radioX(row.rf.observed_uptime_ms)}%`;
    mark.style.bottom=`${(row.rf.rssi_code/31)*90}%`;
    mark.title=`${observationTime(row.rf.observed_uptime_ms)} s: ${radioSignal(row.rf)}`;chart.append(mark);
  }
  for (const loss of losses) {
    const mark=element('span','radio-loss-mark');mark.style.left=`${radioX(loss.observed_uptime_ms)}%`;
    mark.title=`Loss #${loss.loss_id}: ${loss.kind} a ${observationTime(loss.observed_uptime_ms)} s`;chart.append(mark);
  }
  for (const row of radio.rows) {
    const tr=element('tr');for (const value of [observationTime(row.created_uptime_ms),radioSignal(row.rf),
      `${radioQuality(row.rf)} / ${row.rf.age_ms??'non disponibile'} ms`,row.rf.ber_code===99?'non disponibile':`${row.rf.ber_code}: ${row.rf.ber_interval}`]) tr.append(element('td','',value));table.append(tr);
  }
  byId('radio-caption').textContent=`${radio.rows.length} record nella pagina; ${points.length} punti RSSI e ${losses.length} marker loss (massimo 256, di cui 64 loss). Scala -113 a -51 dBm, estremi come limiti. Punti discreti; assenti e stale lasciano spazi vuoti. Marker per loss_id al tempo ESP: riepiloghi ricevuti, non timeline completa.`;
  byId('radio-next').disabled=radio.loading || !radio.cursor;
}
async function loadRadio(next=false) {
  if (!radio.enabled || !state.record || !state.deviceId) return;
  if (next) radio.follow=false;
  radio.controller?.abort();const controller=new AbortController();radio.controller=controller;
  const generation=++radio.generation,record=state.record,cursor=next?radio.cursor:null;
  const previousSummary=radio.summary;
  try {
    if (observationUint(radio.from)>observationUint(radio.to)) throw new Error('Intervallo uptime invertito');
    radio.rows=[];radio.summary=null;radio.loading=true;radio.error='';radio.lastLoad=performance.now();renderRadio();
    const page=await requestJson(`/devices/${encodeURIComponent(state.deviceId)}/radio?${queryString({
      boot_id:String(record.boot_id),trip_number:record.trip_number,limit:RADIO_PAGE,
      from_uptime_ms:radio.from,to_uptime_ms:radio.to,cursor})}`,{signal:controller.signal});
    if (generation!==radio.generation || controller.signal.aborted) return;
    const rows=normalizeRadio(page.items,record),from=observationUint(radio.from),to=observationUint(radio.to);
    if (rows.some(row=>observationUint(row.created_uptime_ms)<from||observationUint(row.created_uptime_ms)>to)) throw new Error('Record oltre intervallo');
    if (page.next_cursor!==null && (typeof page.next_cursor!=='string'||page.next_cursor.length>100)) throw new Error('Cursor radio non valido');
    radioLosses(rows);
    const latest=page.latest?validateRadioRow(page.latest,record):null;
    // Replay must never show the global trip latest from the future.
    let summary=state.view==='live'?latest:
      latest&&observationUint(latest.created_uptime_ms)<=to?latest:rows.at(-1)||null;
    if (state.view==='live' && previousSummary && summary &&
        (observationUint(summary.created_uptime_ms)<observationUint(previousSummary.created_uptime_ms) ||
         summary.created_uptime_ms===previousSummary.created_uptime_ms &&
         observationUint(summary.diagnostic_id)<observationUint(previousSummary.diagnostic_id))) summary=previousSummary;
    // Keep only a bounded summary alongside the substitutive 500-record page.
    radio.summary=summary?{diagnostic_id:summary.diagnostic_id,created_uptime_ms:summary.created_uptime_ms,
      rf:summary.rf,registration:summary.registration,last_loss:summary.last_loss}:null;
    if (state.view==='live' && summary && radio.seenId!==summary.diagnostic_id) {radio.seenId=summary.diagnostic_id;radio.seenAt=performance.now();}
    radio.rows=rows;radio.cursor=page.next_cursor;
  } catch(error) {
    if (generation!==radio.generation||controller.signal.aborted||error.name==='AbortError') return;
    radio.rows=[];radio.summary=null;radio.cursor=null;radio.error=`Segnale non disponibile: ${error.message}`;
  } finally { if (generation===radio.generation) {radio.loading=false;renderRadio();} }
}
function syncRadio() {
  const record=state.record,key=record?`${state.view}:${state.deviceId}:${record.boot_id}:${record.trip_number}`:'';
  if (key!==radio.key) {resetRadio();radio.key=key;}
  if (!radio.enabled) return;
  if (record && radio.follow) {
    try {
      if (typeof record.uptime_ms==='number'&&!Number.isSafeInteger(record.uptime_ms)) throw new Error('Uptime snapshot oltre precisione: inserisci intervallo esatto');
      const to=observationUint(String(record.uptime_ms)),from=to>60000n?to-60000n:0n;
      const changed=radio.to!==String(to),live=state.view==='live';
      if ((!radio.loading || !live&&changed) && (live?radio.lastLoad===0||performance.now()-radio.lastLoad>=RADIO_POLL_MS:changed||radio.lastLoad===0)) {
        radio.from=String(from);radio.to=String(to);byId('radio-from').value=radio.from;byId('radio-to').value=radio.to;loadRadio();
      }
    } catch(error) {
      radio.controller?.abort();radio.generation++;radio.loading=false;
      radio.rows=[];radio.summary=null;radio.cursor=null;radio.error=error.message;
    }
  }
  renderRadio();
}
function recordRadioUptime() {
  const value=state.record?.uptime_ms;
  if (value===undefined || typeof value==='number'&&!Number.isSafeInteger(value)) return null;
  try {return observationUint(String(value));} catch {return null;}
}

function renderCurrent() {

  syncRadio();
  if (state.view === "archive") {
    renderTripHeader();
    renderTimeline();
  } else {
    renderLiveBanner();
  }
  renderSummary();
  renderSignals();
  renderGps();
  renderMap();
  renderHealth();
  renderRawFrames();
  const record = state.record;
  byId("dbc-version").textContent = `DBC decoder ${record?.decoder_dbc_sha256?.slice(0, 12) || "—"}`;
  byId("firmware-version").textContent = `Firmware ${record?.firmware_version || "—"}`;
  byId("record-received").textContent = `Ricezione ${record ? formatDate(record.received_at_ms) : "—"}`;
}

async function refreshArchive() {
  invalidateContext();
  state.mapLibraryFailed = false;
  const current = beginRequest("refresh");
  const button = byId("refresh-button");
  button.disabled = true;
  try {
    const health = await requestJson("/health");
    if (!current()) return;
    setBackendStatus(true, "Backend connesso");
    if (!state.catalogLoaded) {
      const catalog = await requestJson("/dbc-catalog");
      if (!current()) return;
      state.catalog = catalog.items;
      state.catalogLoaded = true;
    }
    await loadDevices(state.deviceId);
    if (!current()) return;
    await pollLive();
  } catch (error) {
    if (!current() || error.name === "AbortError") return;
    setBackendStatus(false, "Backend non raggiungibile");
    showToast(`Errore di connessione: ${error.message}`);
  } finally {
    if (current()) button.disabled = false;
  }
}

function formatAge(ageMs) {
  if (ageMs < 1000) return "Ultimo publish: ora";
  const seconds = ageMs / 1000;
  return `Ultimo publish: ${seconds.toLocaleString("it-IT", { maximumFractionDigits: 1 })} s fa`;
}

function renderLiveBanner() {
  if (state.view === 'live') { renderMobileNetwork(); renderGpsIndicator(); }
  const snapshot = state.liveSnapshot;
  const indicator = byId("live-indicator");
  const ageMs = snapshot
    ? snapshot.age_ms + Math.max(0, Math.round(performance.now() - state.liveSnapshotAt))
    : Number.POSITIVE_INFINITY;
  const online = Boolean(snapshot?.online && ageMs <= LIVE_TIMEOUT_MS);
  indicator.classList.toggle("is-online", online);
  byId("live-status").textContent = online ? "ESP in linea" : "ESP non in linea";
  byId("live-age").textContent = snapshot ? formatAge(ageMs) : "Nessun publish ricevuto";
  byId("live-trip-meta").textContent = snapshot
    ? `Trip ${Number(snapshot.trip_number) + 1} · SEQ ${snapshot.sequence_number} · BOOT ${snapshot.boot_id}`
    : "Trip — · SEQ —";
}

async function pollLive() {
  if (state.view === "live") renderLiveBanner();
  if (!state.deviceId || state.livePollPending) return;
  const current = beginRequest("live");
  state.livePollPending = true;
  try {
    const previousTrip = state.liveSnapshot
      ? `${state.liveSnapshot.boot_id}:${state.liveSnapshot.trip_number}` : null;
    const snapshot = await requestJson(
      `/devices/${encodeURIComponent(state.deviceId)}/live`);
    if (!current()) return;
    snapshot.receivedAt = performance.now();
    state.liveSnapshot = snapshot;
    state.liveSnapshotAt = snapshot.receivedAt;
    setBackendStatus(true, "Backend connesso");
    const currentTrip = `${snapshot.boot_id}:${snapshot.trip_number}`;
    if (previousTrip !== null && currentTrip !== previousTrip) {
      const tripsCurrent = beginRequest("trips");
      const trips = await fetchAll(`/devices/${encodeURIComponent(state.deviceId)}/trips`);
      if (!current()) return;
      if (tripsCurrent()) { state.trips = trips; renderTrips(); }
    }
    if (state.view === "live") {
      const publishKey = `${state.deviceId}:${snapshot.boot_id}:${snapshot.trip_number}:${snapshot.sequence_number}`;
      if (state.liveRenderedKey !== publishKey) {
        state.liveRenderedKey = publishKey;
        state.record = snapshot.publish;
        appendLiveTrackPoint(state.record);
        renderCurrent();
      } else renderLiveBanner();
    } else {
      renderLiveBanner();
    }
  } catch (error) {
    if (!current() || error.name === "AbortError") return;
    if (state.view === "live") renderLiveBanner();
    setBackendStatus(false, "Backend non raggiungibile");
  } finally {
    if (current()) state.livePollPending = false;
  }
}

function setView(view) {
  if (view !== state.view) invalidateContext();
  state.view = view;
  state.track = view === "archive" ? state.archiveTrack : [];
  state.trackRevision++;
  state.liveTrackKey = "";
  state.liveRenderedKey = "";
  state.mapTripKey = "";
  state.record = null;
  document.body.classList.toggle("is-live", view === "live");
  byId("live-tab").classList.toggle("is-active", view === "live");
  byId("archive-tab").classList.toggle("is-active", view === "archive");
  byId("live-tab").setAttribute("aria-selected", String(view === "live"));
  byId("archive-tab").setAttribute("aria-selected", String(view === "archive"));
  byId("live-banner").hidden = view !== "live";
  byId("archive-header").hidden = view !== "archive";
  byId("archive-replay").hidden = view !== "archive";
  if (view === "live") {
    state.record = state.liveSnapshot?.publish || null;
    if (state.record) appendLiveTrackPoint(state.record);
    renderCurrent();
    pollLive();
  } else {
    renderCurrent();
    if (state.trip && !state.publishes.length) selectTrip(state.trip);
    else loadCurrentRecord();
  }
  if (!state.devices.length || !state.catalogLoaded) refreshArchive();
}

async function changeDevice(deviceId) {
  if (!deviceId || deviceId === state.deviceId) return;
  invalidateContext();
  const context = state.contextGeneration;
  state.deviceId = deviceId;
  byId("device-select").value = deviceId;
  byId("live-device-select").value = deviceId;
  state.trip = null;
  state.trips = [];
  state.publishes = [];
  state.pageOffset = 0;
  state.index = 0;
  state.archiveTrack = [];
  state.liveSnapshot = null;
  state.record = null;
  state.track = [];
  state.trackRevision++;
  state.liveTrackKey = "";
  state.liveRenderedKey = "";
  state.mapTripKey = "";
  renderTrips();
  renderCurrent();
  const live = pollLive();
  await loadTrips(false).catch((error) => {
    if (context === state.contextGeneration && error.name !== "AbortError") showToast(error.message);
  });
  await live;
}


byId('radio-toggle').addEventListener('click',()=>{
  radio.enabled=!radio.enabled;
  if (!radio.enabled) resetRadio();
  syncRadio();renderRadio();
});
byId('radio-apply').addEventListener('click',()=>{
  radio.follow=false;radio.from=byId('radio-from').value.trim();radio.to=byId('radio-to').value.trim();loadRadio();
});
byId('radio-follow').addEventListener('click',()=>{radio.follow=true;radio.lastLoad=0;syncRadio();});
byId('radio-next').addEventListener('click',()=>loadRadio(true));
setInterval(()=>{if (radio.enabled && state.view==='live') syncRadio();},1000);
byId("refresh-button").addEventListener("click", refreshArchive);
byId("live-tab").addEventListener("click", () => setView("live"));
byId("archive-tab").addEventListener("click", () => setView("archive"));
byId("device-select").addEventListener("change", (event) => changeDevice(event.target.value));
byId("live-device-select").addEventListener("change", (event) => changeDevice(event.target.value));
byId("publish-slider").addEventListener("input", (event) => moveIndex(Number(event.target.value)));
byId("previous-button").addEventListener("click", () => moveIndex(state.index - 1));
byId("next-button").addEventListener("click", () => moveIndex(state.index + 1));
byId("step-back-button").addEventListener("click", () => moveIndex(state.index - 10));
byId("step-forward-button").addEventListener("click", () => moveIndex(state.index + 10));
byId("play-button").addEventListener("click", togglePlayback);
byId("replay-speed").addEventListener("change", (event) => {
  stopPlayback();
  const speed = Number(event.target.value);
  if ([0.25, 0.5, 1, 2, 4, 8].includes(speed)) state.replaySpeed = speed;
  byId("replay-timing").textContent = `Velocità ${state.replaySpeed}×; avvia il replay per verificare il tempo disponibile.`;
});
byId("show-missing").addEventListener("change", (event) => {
  state.showMissing = event.target.checked;
  renderSignals();
});
byId("signal-search").addEventListener("input", (event) => {
  state.search = event.target.value;
  renderSignals();
});
window.addEventListener("beforeunload", stopPlayback);
setView("archive");
setInterval(pollLive, LIVE_POLL_MS);

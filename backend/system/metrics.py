"""Metriche Prometheus del backend (WI-148, ADR-0134): registro minimo senza dipendenze e server su una porta interna.

Le metriche dirette (contatori e istogrammi di HTTP, ingest, login) si aggiornano dove succede la cosa; quelle di stato
(MQTT, DB, auto, viaggi, code) le calcolano i collettori al momento della lettura (`backend/system/metrics_collectors.py`).
La porta delle metriche non passa da Caddy né dal login: nel compose non è pubblicata, la legge solo Prometheus.
"""
import logging
import math
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

log = logging.getLogger(__name__)

CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8'
DEFAULT_BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0)
MAX_SERIES = 2000            # per metrica: oltre, le nuove combinazioni di etichette si scartano (contate in wave_metrics_series_dropped_total)
_NAME = re.compile(r'[a-zA-Z_:][a-zA-Z0-9_:]*\Z')
_LABEL = re.compile(r'[a-zA-Z_][a-zA-Z0-9_]*\Z')


def escape(value):
    return str(value).replace('\\', '\\\\').replace('\n', '\\n').replace('"', '\\"')


def format_value(value):
    value = float(value)
    if math.isnan(value):
        return 'NaN'
    if math.isinf(value):
        return '+Inf' if value > 0 else '-Inf'
    return repr(int(value)) if value.is_integer() and abs(value) < 2 ** 53 else repr(value)


def format_labels(names, values):
    if not names:
        return ''
    return '{' + ','.join(f'{n}="{escape(v)}"' for n, v in zip(names, values)) + '}'


class Family:
    """Una metrica calcolata da un collettore: `add(value, **labels)`."""

    def __init__(self, name, kind, help_text, labels=()):
        self.name, self.kind, self.help, self.labels = name, kind, help_text, tuple(labels)
        self.samples = []

    def add(self, value, **labels):
        if value is None:
            return self
        try:
            number = float(value)
        except (TypeError, ValueError):
            return self
        self.samples.append((tuple(str(labels.get(n, '')) for n in self.labels), number))
        return self

    def render(self, out):
        if not self.samples:
            return
        out.append(f'# HELP {self.name} {self.help}')
        out.append(f'# TYPE {self.name} {self.kind}')
        for values, number in self.samples:
            out.append(f'{self.name}{format_labels(self.labels, values)} {format_value(number)}')


class _Metric:
    kind = 'untyped'

    def __init__(self, registry, name, help_text, labels=()):
        if not _NAME.match(name) or not all(_LABEL.match(n) for n in labels):
            raise ValueError(f'invalid metric {name}')
        self.name, self.help, self.labels = name, help_text, tuple(labels)
        self._lock = threading.Lock()
        self._values = {}
        self._registry = registry
        registry.register(self)

    def _key(self, labels):
        if set(labels) != set(self.labels):
            raise ValueError(f'{self.name} wants labels {self.labels}')
        return tuple(str(labels[n]) for n in self.labels)

    def _slot(self, key, factory):
        slot = self._values.get(key)
        if slot is None:
            if len(self._values) >= MAX_SERIES:
                self._registry.dropped += 1
                return None
            slot = self._values[key] = factory()
        return slot


class Counter(_Metric):
    kind = 'counter'

    def inc(self, amount=1.0, **labels):
        if amount < 0:
            raise ValueError('a counter only goes up')
        key = self._key(labels)
        with self._lock:
            if self._slot(key, lambda: [0.0]) is not None:
                self._values[key][0] += amount

    def value(self, **labels):
        with self._lock:
            slot = self._values.get(self._key(labels))
            return slot[0] if slot else 0.0

    def render(self, out):
        with self._lock:
            items = sorted((k, v[0]) for k, v in self._values.items())
        if not items:
            return
        out.append(f'# HELP {self.name} {self.help}')
        out.append(f'# TYPE {self.name} counter')
        for key, number in items:
            out.append(f'{self.name}{format_labels(self.labels, key)} {format_value(number)}')


class Histogram(_Metric):
    kind = 'histogram'

    def __init__(self, registry, name, help_text, labels=(), buckets=DEFAULT_BUCKETS):
        super().__init__(registry, name, help_text, labels)
        self.buckets = tuple(sorted(buckets))

    def observe(self, value, **labels):
        key = self._key(labels)
        with self._lock:
            slot = self._slot(key, lambda: [[0] * len(self.buckets), 0, 0.0])
            if slot is None:
                return
            for i, bound in enumerate(self.buckets):
                if value <= bound:
                    slot[0][i] += 1
            slot[1] += 1
            slot[2] += value

    def render(self, out):
        with self._lock:
            items = sorted((k, (list(v[0]), v[1], v[2])) for k, v in self._values.items())
        if not items:
            return
        out.append(f'# HELP {self.name} {self.help}')
        out.append(f'# TYPE {self.name} histogram')
        names = self.labels + ('le',)
        for key, (counts, count, total) in items:
            for bound, n in zip(self.buckets, counts):
                out.append(f'{self.name}_bucket{format_labels(names, key + (format_value(bound),))} {n}')
            out.append(f'{self.name}_bucket{format_labels(names, key + ("+Inf",))} {count}')
            out.append(f'{self.name}_count{format_labels(self.labels, key)} {count}')
            out.append(f'{self.name}_sum{format_labels(self.labels, key)} {format_value(total)}')


class Registry:
    def __init__(self):
        self._metrics = {}
        self._collectors = []
        self._lock = threading.Lock()
        self.dropped = 0
        self.collector_errors = {}
        self.collector_seconds = {}

    def register(self, metric):
        with self._lock:
            if metric.name in self._metrics:
                raise ValueError(f'duplicate metric {metric.name}')
            self._metrics[metric.name] = metric

    def counter(self, name, help_text, labels=()):
        return Counter(self, name, help_text, labels)

    def histogram(self, name, help_text, labels=(), buckets=DEFAULT_BUCKETS):
        return Histogram(self, name, help_text, labels, buckets)

    def add_collector(self, name, function):
        """`function()` -> iterabile di Family; un collettore che fallisce non rompe gli altri (wave_metrics_collector_errors_total)."""
        with self._lock:
            self._collectors.append((name, function))

    def render(self):
        out = []
        for metric in list(self._metrics.values()):
            metric.render(out)
        seen = set(self._metrics)
        for name, function in list(self._collectors):
            started = time.monotonic()
            try:
                families = list(function() or ())
            except Exception:  # noqa: BLE001 - una sorgente rotta è una metrica, non un 500
                log.warning('metrics collector %s failed', name, exc_info=True)
                self.collector_errors[name] = self.collector_errors.get(name, 0) + 1
                families = []
            self.collector_seconds[name] = time.monotonic() - started
            for family in families:
                if family.name in seen:
                    continue
                seen.add(family.name)
                family.render(out)
        meta = [Family('wave_metrics_collector_errors_total', 'counter', 'Letture fallite di un collettore di metriche', ('collector',)),
                Family('wave_metrics_collector_duration_seconds', 'gauge', "Durata dell'ultima lettura di un collettore", ('collector',)),
                Family('wave_metrics_series_dropped_total', 'counter', 'Serie scartate oltre il limite per metrica').add(self.dropped)]
        for name, _ in self._collectors:
            meta[0].add(self.collector_errors.get(name, 0), collector=name)
            meta[1].add(self.collector_seconds.get(name, 0), collector=name)
        for family in meta:
            family.render(out)
        return '\n'.join(out) + '\n'


REGISTRY = Registry()

HTTP_REQUESTS = REGISTRY.counter('wave_http_requests_total', 'Richieste HTTP servite', ('method', 'route', 'status'))
# 15 s e 60 s sono i limiti di Caddy (generale e letture dei viaggi): le richieste oltre restano visibili anche se il proxy dà 504.
HTTP_BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 15.0, 30.0, 60.0)
HTTP_DURATION = REGISTRY.histogram('wave_http_request_duration_seconds', 'Durata delle richieste HTTP (stream SSE esclusi)',
                                   ('method', 'route'), buckets=HTTP_BUCKETS)
INGEST_TOTAL = REGISTRY.counter('wave_ingest_messages_total', 'Pacchetti del firmware elaborati (MQTT e HTTP) per esito',
                                ('stream', 'outcome'))
INGEST_DURATION = REGISTRY.histogram('wave_ingest_duration_seconds', 'Tempo di elaborazione di un pacchetto del firmware', ('stream',),
                                     buckets=(0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5))
# Ritardo della Live (WI-178): età del pacchetto all'arrivo (orologio GPS del dispositivo contro quello del backend), poi dal pacchetto salvato allo
# snapshot inviato al browser e costo dello snapshot. Coda MQTT: wave_mqtt_lag_seconds. Rete fino al browser e disegno restano fuori.
LIVE_TRANSIT = REGISTRY.histogram('wave_live_transit_seconds', "Età di un pacchetto del firmware all'arrivo al backend (ricezione meno ora UTC del dispositivo, solo con UTC valido)",
                                  buckets=(0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 5.0, 10.0, 30.0, 60.0))
LIVE_EMIT_DELAY = REGISTRY.histogram('wave_live_emit_delay_seconds', 'Dal pacchetto salvato allo snapshot inviato allo stream SSE della Live',
                                     buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5))
LIVE_SNAPSHOT = REGISTRY.histogram('wave_live_snapshot_seconds', 'Tempo per costruire uno snapshot della Live per lo stream SSE',
                                   buckets=(0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0))
LOGINS = REGISTRY.counter('wave_auth_logins_total', 'Tentativi di accesso per esito', ('outcome',))

_OUTCOME = re.compile(r'[a-z0-9_]{1,40}\Z')
_SEGMENT = re.compile(r'[a-z][a-z0-9_.-]{0,31}\Z')
_DEVICE_PARTS = frozenset({'live', 'radio', 'sessions', 'trips', 'messages', 'track', 'measurements', 'dbc-measurements'})


def outcome_label(value):
    value = str(value or '').lower()
    return value if _OUTCOME.match(value) else 'other'


def route_label(path, status, pages=frozenset(), static=frozenset()):
    """Etichetta a cardinalità limitata: pagine per nome, file statici insieme, id e numeri come {id}, 404 come `unmatched`."""
    if status == 404:
        return 'unmatched'
    if path in pages:
        return path
    if path in static or path.startswith('/gui/'):
        return 'static'
    parts = [p for p in path.split('/') if p]
    if parts[:1] == ['s']:   # link condivisi: il token non deve mai diventare un'etichetta
        return '/s/{token}' + (f'/{parts[2]}' if len(parts) > 2 and parts[2] in ('data', 'live', 'track', 'tiles') else '')
    if parts[:1] == ['devices'] and len(parts) >= 2:
        tail = '/'.join(parts[2:4])
        if tail == 'live/stream':
            return '/devices/{id}/live/stream'
        return '/devices/{id}' + (f'/{parts[2]}' if len(parts) > 2 and parts[2] in _DEVICE_PARTS else '')
    labelled = [p if _SEGMENT.match(p) else '{id}' for p in parts[:4]]
    return '/' + '/'.join(labelled) + ('/…' if len(parts) > 4 else '')


def observe_ingest(stream, function):
    """Esegue `function()` contando esito e durata; l'eccezione riparte invariata."""
    started = time.monotonic()
    try:
        outcome = function()
    except Exception as exc:
        INGEST_TOTAL.inc(stream=stream, outcome=outcome_label(getattr(exc, 'code', None) or 'invalid'))
        INGEST_DURATION.observe(time.monotonic() - started, stream=stream)
        raise
    result = getattr(outcome, 'result', None) or {}
    INGEST_TOTAL.inc(stream=stream, outcome=outcome_label(result.get('status') or 'ok'))
    INGEST_DURATION.observe(time.monotonic() - started, stream=stream)
    return outcome


def ingest_stream(stream):
    """Decoratore per i metodi `ingest_*_details` del servizio: vale per MQTT e HTTP."""
    def wrap(method):
        def instrumented(self, *args, **kwargs):
            return observe_ingest(stream, lambda: method(self, *args, **kwargs))
        instrumented.__name__, instrumented.__doc__ = method.__name__, method.__doc__
        return instrumented
    return wrap


def make_metrics_handler(registry):
    class MetricsHandler(BaseHTTPRequestHandler):
        timeout = 10

        def do_GET(self):
            if self.path.split('?')[0] != '/metrics':
                self.send_error(404)
                return
            body = registry.render().encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', CONTENT_TYPE)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format, *args):
            pass

    return MetricsHandler


def serve_metrics(host, port, registry=REGISTRY):
    """Avvia il server delle metriche in un thread demone; ritorna il server (per `shutdown()`)."""
    server = ThreadingHTTPServer((host, port), make_metrics_handler(registry))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, name='metrics-http', daemon=True).start()
    return server

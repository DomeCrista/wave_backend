"""WI-148: metriche Prometheus del backend (registro, rotte, ingest, collettori, server)."""
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

from backend.system import metrics

from backend.system import metrics_collectors
from backend.web.api import make_handler
from backend.core.errors import IngestionError
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from test_backend_ingestion import raw_v3_envelope
from test_system_status import HEALTH


def parse(text):
    """{'name{labels}': value} for every sample line."""
    samples = {}
    for line in text.splitlines():
        if line and not line.startswith('#'):
            key, value = line.rsplit(' ', 1)
            samples[key] = float(value)
    return samples


class RegistryTest(unittest.TestCase):
    def test_counter_histogram_and_families_render_in_the_text_format(self):
        registry = metrics.Registry()
        hits = registry.counter('t_hits_total', 'hits', ('path',))
        hits.inc(path='/a')
        hits.inc(2, path='a"b\\c\nd')
        took = registry.histogram('t_seconds', 'took', ('op',), buckets=(0.1, 1))
        took.observe(0.05, op='x')
        took.observe(5, op='x')
        registry.add_collector('ok', lambda: [metrics.Family('t_gauge', 'gauge', 'g', ('k',)).add(1.5, k='v').add(None, k='skip')])
        registry.add_collector('broken', lambda: 1 / 0)
        text = registry.render()
        samples = parse(text)
        self.assertIn('# TYPE t_hits_total counter', text)
        self.assertEqual(samples['t_hits_total{path="/a"}'], 1)
        self.assertEqual(samples['t_hits_total{path="a\\"b\\\\c\\nd"}'], 2)
        self.assertEqual(samples['t_seconds_bucket{op="x",le="0.1"}'], 1)
        self.assertEqual(samples['t_seconds_bucket{op="x",le="1"}'], 1)
        self.assertEqual(samples['t_seconds_bucket{op="x",le="+Inf"}'], 2)
        self.assertEqual(samples['t_seconds_count{op="x"}'], 2)
        self.assertAlmostEqual(samples['t_seconds_sum{op="x"}'], 5.05)
        self.assertEqual(samples['t_gauge{k="v"}'], 1.5)
        self.assertNotIn('t_gauge{k="skip"}', samples)
        self.assertEqual(samples['wave_metrics_collector_errors_total{collector="broken"}'], 1)
        self.assertEqual(samples['wave_metrics_collector_errors_total{collector="ok"}'], 0)

    def test_counters_refuse_to_go_down_and_wrong_labels(self):
        counter = metrics.Registry().counter('t_total', 't', ('a',))
        with self.assertRaises(ValueError):
            counter.inc(-1, a='x')
        with self.assertRaises(ValueError):
            counter.inc(b='x')

    def test_series_beyond_the_bound_are_dropped_not_stored(self):
        registry = metrics.Registry()
        counter = registry.counter('t_total', 't', ('a',))
        for n in range(metrics.MAX_SERIES + 5):
            counter.inc(a=n)
        self.assertEqual(registry.dropped, 5)
        self.assertEqual(counter.value(a=metrics.MAX_SERIES + 1), 0)

    def test_cached_collector_reuses_the_reading_until_the_ttl(self):
        calls, clock = [], [0.0]
        reader = metrics_collectors.cached(10, lambda: calls.append(1) or [], clock=lambda: clock[0])
        reader(); reader()
        clock[0] = 10
        reader()
        self.assertEqual(len(calls), 2)


class RouteLabelTest(unittest.TestCase):
    def test_routes_have_a_bounded_cardinality(self):
        label = metrics.route_label
        self.assertEqual(label('/anything/at/all', 404), 'unmatched')
        self.assertEqual(label('/next', 200, frozenset({'/next'})), '/next')
        self.assertEqual(label('/gui/js/x-1234.js', 200), 'static')
        self.assertEqual(label('/devices/esp-ABC_12/live/stream', 200), '/devices/{id}/live/stream')
        self.assertEqual(label('/devices/esp-ABC_12/trips/7', 200), '/devices/{id}/trips')
        self.assertEqual(label('/devices/esp-ABC_12/unknown', 200), '/devices/{id}')
        self.assertEqual(label('/driving/trips/123', 200), '/driving/trips/{id}')
        self.assertEqual(label('/map/tiles/12/2201/1500.png', 200), '/map/tiles/{id}/{id}/…')
        self.assertEqual(label('/api/app/weather', 200), '/api/app/weather')

    def test_outcomes_outside_the_alphabet_collapse_to_other(self):
        self.assertEqual(metrics.outcome_label('Accepted'), 'accepted')
        self.assertEqual(metrics.outcome_label('a b'), 'other')
        self.assertEqual(metrics.outcome_label(None), 'other')


class IngestMetricsTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def test_every_packet_is_counted_by_stream_and_outcome(self):
        before = metrics.INGEST_TOTAL.value(stream='telemetry', outcome='accepted')
        dup_before = metrics.INGEST_TOTAL.value(stream='telemetry', outcome='duplicate')
        payload = raw_v3_envelope(1).SerializeToString().hex()
        self.service.ingest_hex(payload)
        self.service.ingest_hex(payload)
        self.assertEqual(metrics.INGEST_TOTAL.value(stream='telemetry', outcome='accepted'), before + 1)
        self.assertEqual(metrics.INGEST_TOTAL.value(stream='telemetry', outcome='duplicate'), dup_before + 1)
        errors = sum(v for (s, _), v in ((k, v[0]) for k, v in metrics.INGEST_TOTAL._values.items()) if s == 'telemetry')
        with self.assertRaises(IngestionError):
            self.service.ingest_hex('zz')
        after = sum(v for (s, _), v in ((k, v[0]) for k, v in metrics.INGEST_TOTAL._values.items()) if s == 'telemetry')
        self.assertEqual(after, errors + 1)

    def test_live_transit_uses_the_device_utc_only_when_valid(self):
        # WI-178: età del pacchetto all'arrivo = ricezione − ora UTC del dispositivo; orologi sfasati non danno valori negativi
        def seen():
            slot = metrics.LIVE_TRANSIT._values.get(())
            return (slot[1], slot[2]) if slot else (0, 0.0)
        count, total = seen()
        envelope = raw_v3_envelope(7)
        envelope.utc_valid, envelope.utc_timestamp_ms = True, 1_700_000_000_000
        self.service.ingest_hex(envelope.SerializeToString().hex(), received_at_ms=1_700_000_000_800)
        self.assertEqual(seen()[0], count + 1)
        self.assertAlmostEqual(seen()[1], total + 0.8)
        envelope = raw_v3_envelope(8)
        envelope.utc_valid, envelope.utc_timestamp_ms = True, 1_700_000_005_000
        self.service.ingest_hex(envelope.SerializeToString().hex(), received_at_ms=1_700_000_004_000)
        self.assertAlmostEqual(seen()[1], total + 0.8, msg='clock ahead counts as zero')
        self.service.ingest_hex(raw_v3_envelope(9).SerializeToString().hex(), received_at_ms=1_700_000_006_000)
        self.assertEqual(seen()[0], count + 2, 'without a valid UTC nothing is observed')


class CollectorsTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)
        self.registry = metrics.Registry()
        metrics_collectors.install(self.registry, self.service, lambda: dict(HEALTH))

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def test_all_collectors_read_without_errors_and_see_the_car(self):
        now = int(time.time() * 1000)
        for sequence in range(1, 4):
            self.service.ingest_hex(raw_v3_envelope(sequence).SerializeToString().hex(), received_at_ms=now)
        samples = parse(self.registry.render())
        errors = {k: v for k, v in samples.items() if k.startswith('wave_metrics_collector_errors_total') and v}
        self.assertEqual(errors, {})
        self.assertEqual(samples['wave_mqtt_connected'], 1)
        self.assertEqual(samples['wave_mqtt_queue_depth'], HEALTH['queue_depth'])
        self.assertGreater(samples['wave_db_file_bytes{file="db"}'], 0)
        self.assertGreaterEqual(samples['wave_db_table_rows{table="messages"}'], 3)
        self.assertLess(samples['wave_device_last_seen_age_seconds{device="raw-device-001"}'], 120)
        self.assertIn('wave_vehicle_online{device="raw-device-001"}', samples)
        self.assertGreater(samples['wave_process_threads'], 0)
        self.assertEqual(samples['wave_auth_users'], 0)
        self.assertEqual(samples['wave_analytics_alive'], 0)   # thread non avviato nel test

    def test_without_mqtt_only_the_switch_is_exported(self):
        registry = metrics.Registry()
        metrics_collectors.install(registry, self.service, None)
        samples = parse(registry.render())
        self.assertEqual(samples['wave_mqtt_enabled'], 0)
        self.assertNotIn('wave_mqtt_connected', samples)


class HttpMetricsTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)
        self.servers = []

    def start(self, server):
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.servers.append(server)
        return f'http://127.0.0.1:{server.server_address[1]}'

    def tearDown(self):
        for server in self.servers:
            server.shutdown()
            server.server_close()
        self.storage.close()
        self.dir.cleanup()

    def test_requests_are_counted_by_bounded_route_and_status(self):
        base = self.start(ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.service, require_login=False)))
        health = metrics.HTTP_REQUESTS.value(method='GET', route='/health', status='200')
        missing = metrics.HTTP_REQUESTS.value(method='GET', route='unmatched', status='404')
        urlopen(base + '/health').read()
        with self.assertRaises(HTTPError):
            urlopen(base + '/no/such/page/123')
        # the server counts after the response is written: give its thread a moment
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline and (metrics.HTTP_REQUESTS.value(method='GET', route='/health', status='200') < health + 1 or
                                               metrics.HTTP_REQUESTS.value(method='GET', route='unmatched', status='404') < missing + 1):
            time.sleep(0.01)
        self.assertEqual(metrics.HTTP_REQUESTS.value(method='GET', route='/health', status='200'), health + 1)
        self.assertEqual(metrics.HTTP_REQUESTS.value(method='GET', route='unmatched', status='404'), missing + 1)

    def test_the_metrics_port_serves_only_metrics(self):
        registry = metrics.Registry()
        registry.counter('t_total', 't').inc()
        server = ThreadingHTTPServer(('127.0.0.1', 0), metrics.make_metrics_handler(registry))
        base = self.start(server)
        with urlopen(base + '/metrics') as response:
            self.assertTrue(response.headers['Content-Type'].startswith('text/plain; version=0.0.4'))
            self.assertIn('t_total 1', response.read().decode())
        with self.assertRaises(HTTPError) as caught:
            urlopen(base + '/health')
        self.assertEqual(caught.exception.code, 404)


if __name__ == '__main__':
    unittest.main()

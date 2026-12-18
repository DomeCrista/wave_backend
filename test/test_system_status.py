import tempfile
import unittest
from pathlib import Path

from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from backend.system.system_api import SystemRoutes
from backend.system.system_status import (DISK_CRITICAL_PERCENT, KEEP_MS, RANGES, SAMPLE_S, SystemMonitor, format_age, format_bytes, process_rss_bytes)
from test_backend_ingestion import raw_v3_envelope
from test_system_events import NOW, Fixture

MIN = 60_000
GB = 2 ** 30
HEALTH = {'enabled': True, 'healthy': True, 'connected': True, 'subscribed': True, 'network_running': True, 'worker_alive': True,
          'queue_depth': 2, 'queue_capacity': 64, 'lag_ms': 10, 'lag_budget_ms': 5000, 'accepted': 120, 'duplicates': 1, 'rejected': 0,
          'dropped_full': 0, 'dropped_oversize': 0, 'dropped_stopped': 0, 'storage_errors': 0, 'reconnects': 0}


class Outbox:
    def __init__(self, **values):
        self.values = {'enabled': True, 'pending': 0, 'sent': 5, 'failed': 0, 'dropped': 0, 'last_error': None, **values}

    def status(self):
        return self.values


class Ai:
    def __init__(self, enabled=True, models=()):
        self.enabled, self.models = enabled, list(models)

    def status(self):
        return {'enabled': self.enabled, 'models': self.models, 'stored_insights': 3}


class Analytics:
    worker_error, worker_failures, _dirty_devices = None, 0, ()

    class _thread:
        @staticmethod
        def is_alive():
            return True


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)
        self.now = 100 * 86_400_000
        self.health = dict(HEALTH)
        self.monitor = SystemMonitor(self.storage, clock=lambda: self.now, mqtt_health=lambda: self.health, outbox=Outbox(), ai=Ai(),
                                     analytics=Analytics(), cache_dirs={'Cache delle mappe': Path(self.dir.name) / 'cache'})

    def tearDown(self):
        self.monitor.close()
        self.storage.close()
        self.dir.cleanup()

    def put(self, at, **values):
        """A stored sample with the given columns (everything else empty)."""
        columns = {'process_start_ms': values.pop('process_start_ms', 1), **values}
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(f'INSERT INTO system_samples(at_ms,{",".join(columns)}) VALUES(?,{",".join("?" * len(columns))})',
                                            (at, *columns.values()))


class SampleTest(Base):
    def test_a_sample_reads_the_database_the_disk_and_mqtt_and_is_stored(self):
        for sequence in range(1, 4):
            self.service.ingest_hex(raw_v3_envelope(sequence).SerializeToString().hex(), received_at_ms=self.now - 1000)
        values = self.monitor.sample()
        self.assertGreater(values['db_bytes'], 0)
        self.assertGreater(values['disk_free_bytes'], 0)
        self.assertGreaterEqual(values['disk_total_bytes'], values['disk_free_bytes'])
        self.assertEqual((values['messages_total'] >= 3, values['mqtt_connected'], values['queue_depth'], values['mqtt_accepted']), (True, 1, 2, 120))
        self.assertEqual((values['outbox_pending'], values['outbox_failed']), (0, 0))
        self.assertIs(self.monitor.latest, values)
        with self.storage.reader() as c:
            self.assertEqual(c.execute('SELECT COUNT(*) FROM system_samples').fetchone()[0], 1)

    def test_old_samples_are_pruned_and_a_missing_source_is_not_an_error(self):
        self.put(self.now - KEEP_MS - 7_200_000, db_bytes=1)
        self.put(self.now - 10 * MIN, db_bytes=2)
        self.monitor.mqtt_health = None                                         # MQTT off in this run
        values = self.monitor.sample()
        self.assertIsNone(values.get('mqtt_connected'))
        with self.storage.reader() as c:
            self.assertEqual([r[0] for r in c.execute('SELECT db_bytes FROM system_samples ORDER BY at_ms')], [2, values['db_bytes']])

    def test_a_failing_source_does_not_stop_the_sample(self):
        def boom():
            raise RuntimeError('broker gone')
        self.monitor.mqtt_health = boom
        values = self.monitor.sample()
        self.assertIsNone(values.get('queue_depth'))
        self.assertGreater(values['db_bytes'], 0)

    def test_the_table_is_added_to_a_database_that_does_not_have_it(self):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('DROP TABLE system_samples')
        again = SystemMonitor(self.storage, clock=lambda: self.now)
        again.sample()
        self.assertIsNotNone(again.latest)

    def test_helpers_read_in_words(self):
        self.assertEqual([format_bytes(512), format_bytes(1536), format_bytes(5 * GB)], ['512 B', '1,5 KB', '5,0 GB'])
        self.assertEqual([format_age(30_000), format_age(90 * MIN), format_age(30 * 3_600_000), format_age(5 * 86_400_000)], ['1 min', '2 h', '30 h', '5 giorni'])
        rss = process_rss_bytes()
        self.assertTrue(rss is None or rss > 0)


class HistoryTest(Base):
    def test_ingest_rate_sizes_and_queue_per_bucket(self):
        start = (self.now // RANGES['1h'][1]) * RANGES['1h'][1] - 30 * MIN
        for i in range(0, 6):
            self.put(start + i * MIN, messages_total=1000 + i * 120, db_bytes=1000 + i, wal_bytes=5, disk_free_bytes=10 * GB - i, rss_bytes=100 + i,
                     queue_depth=i, lag_ms=i * 10, mqtt_connected=1 if i < 4 else 0)
        history = self.monitor.history('1h')
        self.assertEqual((history['range'], history['bucket_ms'], len(history['series'])), ('1h', MIN, 60))
        points = {p['t']: p for p in history['series']}
        self.assertEqual(points[start + 3 * MIN]['messages_per_min'], 120.0)       # 120 new rows in the minute before this sample
        self.assertIsNone(points[start]['messages_per_min'])                        # the first sample has nothing to compare with
        last = points[start + 5 * MIN]
        self.assertEqual((last['db_bytes'], last['queue_max'], last['lag_max_ms'], last['connected_pct']), (1005, 5, 50, 0))
        self.assertEqual(points[start + 2 * MIN]['connected_pct'], 100)
        self.assertEqual(history['first_sample_ms'], start - (0 if start >= self.now - 3_600_000 else 0))

    def test_a_hole_in_the_samples_is_not_a_rate_and_a_restart_does_not_count_the_counters_twice(self):
        base = ((self.now // RANGES['24h'][1]) * RANGES['24h'][1]) - 6 * 3_600_000
        self.put(base, messages_total=100, mqtt_dropped=5, mqtt_rejected=2, storage_errors=0, process_start_ms=1)
        self.put(base + MIN, messages_total=160, mqtt_dropped=9, mqtt_rejected=2, storage_errors=1, process_start_ms=1)
        self.put(base + 2 * MIN, messages_total=170, mqtt_dropped=0, mqtt_rejected=0, storage_errors=0, process_start_ms=2)      # backend restarted
        self.put(base + 3 * MIN + 10 * MIN, messages_total=5000, process_start_ms=2)                                             # monitor was off for 10 minutes
        series = self.monitor.history('24h')['series']
        total = lambda key: sum(p[key] for p in series)  # noqa: E731
        self.assertEqual((total('dropped'), total('rejected'), total('storage_errors')), (4, 0, 1))   # 5→9 counts, the restart resets and adds nothing
        rates = [p['messages_per_min'] for p in series if p['messages_per_min'] is not None]
        self.assertEqual(sum(1 for r in rates if r), 1)                                              # the 4,830-message jump after the hole is ignored
        self.assertLess(max(rates), 1000)

    def test_unknown_range_falls_back_and_empty_history_is_well_formed(self):
        history = self.monitor.history('bogus')
        self.assertEqual((history['range'], len(history['series']), history['first_sample_ms']), ('24h', 96, None))
        self.assertTrue(all(p['samples'] == 0 and p['messages_per_min'] is None for p in history['series']))
        self.assertEqual(SAMPLE_S, 60)
        self.assertEqual({k: v[0] // v[1] for k, v in RANGES.items()}, {'1h': 60, '24h': 96, '7d': 168, '14d': 112})


class StatusTest(Base):
    def status(self, **over):
        values = {'disk_free_bytes': 50 * GB, 'disk_total_bytes': 100 * GB, 'db_bytes': 10 * GB, 'wal_bytes': 0, 'messages_total': 500, 'last_seen_ms': self.now - 5000,
                  'rss_bytes': 200 * 2 ** 20, **over}
        original = self.monitor.collect
        self.monitor.collect = lambda now: {**original(now), **values}
        if not self.storage.list_devices(1, 0):
            self.service.ingest_hex(raw_v3_envelope(1).SerializeToString().hex(), received_at_ms=values['last_seen_ms'])
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE devices SET last_seen_ms=?', (values['last_seen_ms'],))
        return self.monitor.status()

    def check(self, status, identifier):
        return next(c for c in status['checks'] if c['id'] == identifier)

    def test_everything_fine(self):
        status = self.status()
        self.assertEqual((status['overall']['level'], status['overall']['warnings'], status['overall']['critical']), ('ok', 0, 0))
        self.assertEqual({c['id']: c['level'] for c in status['checks']},
                         {'data': 'ok', 'mqtt': 'ok', 'queue': 'ok', 'discards': 'ok', 'disk': 'ok', 'analytics': 'ok', 'telegram': 'ok', 'assistant': 'ok'})
        self.assertEqual(self.check(status, 'data')['level'], 'ok')
        self.assertEqual(status['data']['disk_total_bytes'], 100 * GB)
        self.assertEqual(status['devices'][0]['device_id'], 'raw-device-001')
        self.assertEqual(status['uptime_ms'], 0)

    def test_disk_levels_follow_the_free_percentage_and_the_forecast_is_worded(self):
        self.assertEqual(self.check(self.status(disk_free_bytes=14 * GB), 'disk')['level'], 'warning')
        critical = self.check(self.status(disk_free_bytes=(DISK_CRITICAL_PERCENT - 1) * GB), 'disk')
        self.assertEqual(critical['level'], 'critical')
        status = self.status()
        self.assertEqual(status['overall']['level'], 'ok')
        self.put(self.now - 3 * 86_400_000, db_bytes=10 * GB - 3 * GB, wal_bytes=0, messages_total=100)       # 1 GB a day for 3 days
        grown = self.status(disk_free_bytes=30 * GB)
        self.assertAlmostEqual(grown['data']['growth_bytes_per_day'] / GB, 1.0, places=1)
        self.assertAlmostEqual(grown['data']['days_to_full'], 30, delta=1)
        self.assertIn('si riempie tra circa', self.check(grown, 'disk')['detail'])

    def test_a_car_at_rest_is_normal_but_a_broken_mqtt_is_critical(self):
        resting = self.status(last_seen_ms=self.now - 6 * 3_600_000)
        self.assertEqual((self.check(resting, 'data')['level'], resting['overall']['level']), ('info', 'ok'))
        self.assertIn('normale', self.check(resting, 'data')['detail'])
        self.health.update(connected=False, last_disconnect_reason='timeout')
        down = self.status()
        self.assertEqual((self.check(down, 'mqtt')['level'], down['overall']['level']), ('critical', 'critical'))
        self.health.update(connected=True, queue_depth=60, dropped_full=3)
        busy = self.status()
        self.assertEqual((self.check(busy, 'queue')['level'], self.check(busy, 'discards')['level'], busy['overall']['level']), ('warning', 'warning', 'warning'))

    def test_telegram_assistant_and_analytics_checks(self):
        self.monitor.outbox = Outbox(failed=2, last_error='HTTP 401')
        self.monitor.ai = Ai(models=[{'model': 'a', 'exhausted': True, 'disabled': None}, {'model': 'b', 'disabled': 'HTTP 404'}])
        self.monitor.analytics.worker_error = 'boom'
        try:
            status = self.status()
        finally:
            Analytics.worker_error = None
        self.assertEqual([self.check(status, i)['level'] for i in ('telegram', 'assistant', 'analytics')], ['warning', 'warning', 'warning'])
        self.assertIn('HTTP 401', self.check(status, 'telegram')['detail'])
        self.monitor.ai = Ai(enabled=False)
        self.monitor.outbox = Outbox(enabled=False)
        status = self.status()
        self.assertEqual([self.check(status, i)['level'] for i in ('telegram', 'assistant')], ['info', 'info'])
        self.assertEqual({c['name'] for c in status['components']}, {'Ricezione MQTT', 'Analisi dei viaggi', 'Invio Telegram', 'Assistente'})

    def test_cache_sizes_are_measured_and_kept_for_a_while(self):
        cache = Path(self.dir.name) / 'cache'
        (cache / 'a').mkdir(parents=True)
        (cache / 'a' / 'x.bin').write_bytes(b'x' * 1000)
        self.assertEqual(self.status()['caches'], [{'name': 'Cache delle mappe', 'bytes': 1000}])
        (cache / 'a' / 'y.bin').write_bytes(b'y' * 500)
        self.assertEqual(self.status()['caches'][0]['bytes'], 1000)                 # inside the ten minutes: not walked again
        self.now += 11 * MIN
        self.assertEqual(self.status()['caches'][0]['bytes'], 1500)


class RoutesTest(Base):
    def test_routes_return_status_and_history(self):
        class Service:
            system_monitor = self.monitor
        routes = SystemRoutes(Service)
        self.assertTrue(routes.matches('/api/system/status'))
        self.assertFalse(routes.matches('/api/systemx'))
        status, body = routes.get('/api/system/status', {})
        self.assertEqual((status, sorted(body)[:3]), (200, ['caches', 'checks', 'components']))
        status, body = routes.get('/api/system/history', {'range': ['7d']})
        self.assertEqual((status, body['range'], len(body['series'])), (200, '7d', 168))
        self.assertEqual(routes.get('/api/system/other', {})[0], 404)

        class Empty:
            pass
        self.assertEqual(SystemRoutes(Empty).get('/api/system/status', {})[0], 404)


class DiskAlertTest(Fixture):
    def test_low_disk_alerts_once_and_says_when_it_recovers(self):
        class Monitor:
            latest = {'disk_free_bytes': 3 * GB, 'disk_total_bytes': 100 * GB}
        self.events.monitor = Monitor
        self.events.check_disk(NOW)
        self.events.check_disk(NOW + 200_000)
        self.assertEqual(self.sent(), [])                                           # not yet five minutes
        self.events.check_disk(NOW + 301_000)
        self.events.check_disk(NOW + 400_000)
        messages = self.sent()
        self.assertEqual(len(messages), 1)
        self.assertIn('3 % di spazio libero', messages[0])
        self.assertIn('💾', messages[0])
        Monitor.latest = {'disk_free_bytes': 40 * GB, 'disk_total_bytes': 100 * GB}
        self.events.check_disk(NOW + 500_000)
        self.assertEqual(len(self.sent()), 2)                                        # the alert and the recovery
        self.assertIn('di nuovo sufficiente', self.opener.requests[-1][1]['text'])
        setting = self.events.update_setting('disk_low', {'params': {'free_percent': 50}})
        self.assertEqual(setting['params']['free_percent'], 50)
        with self.assertRaises(ValueError):
            self.events.update_setting('disk_low', {'params': {'free_percent': 80}})
        self.events.monitor = None
        self.events.check_disk(NOW + 600_000)                                       # without a monitor the check does nothing


if __name__ == '__main__':
    unittest.main()

"""Panoramica del viaggio su disco e backfill (WI-175, ADR-0160)."""
import json
import threading
import time
import unittest
import zlib
from unittest.mock import patch

import test_trip_history_replay as fixtures
from backend.trips import overview_store, signals as trip_signals, trip_overview
from backend.trips.overview_store import OverviewBackfill, OverviewStore, calc_version, mqtt_busy
from backend.trips.trip_overview import calculate_cached
from backend.trips.trip_api import TripRoutes

DEVICE = fixtures.DEVICE


class Counting:
    """Sostituisce `trip_overview.calculate` contando le chiamate (e, se serve, rallentandole)."""

    def __init__(self, hold=None):
        self.real, self.calls, self.hold, self.entered = trip_overview.calculate, 0, hold, threading.Event()

    def __call__(self, history, device, trip_id):
        self.calls += 1
        self.entered.set()
        if self.hold is not None:
            self.hold.wait(5)
        return self.real(history, device, trip_id)


class StoreTestBase(unittest.TestCase):
    setUp = fixtures.TripHistoryTests.setUp
    tearDown = fixtures.TripHistoryTests.tearDown

    def setUp(self):
        fixtures.TripHistoryTests.setUp(self)
        self.store = self.service.overviews
        self.complete(self.trip)

    def complete(self, trip_id, state='COMPLETED'):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE physical_trips SET state=? WHERE id=?', (state, trip_id))

    def bump(self, trip_id):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE physical_trips SET boundary_version=boundary_version+1 WHERE id=?', (trip_id,))

    def rows(self):
        return self.storage.connection.execute('SELECT trip_id,boundary_version,calc_version FROM trip_overviews').fetchall()

    def read(self, store=None):
        return calculate_cached(self.h, store or self.store, DEVICE, self.trip)


class CachedCalculationTests(StoreTestBase):
    def test_empty_store_calculates_and_saves_then_serves_from_disk(self):
        spy = Counting()
        with patch.object(trip_overview, 'calculate', spy):
            first = self.read()
            second = self.read()
        self.assertEqual(spy.calls, 1)
        self.assertEqual(first, second)
        self.assertEqual(len(self.rows()), 1)
        self.assertEqual((self.store.computed, self.store.hits), (1, 1))
        self.assertEqual(first, trip_overview.calculate(self.h, DEVICE, self.trip))   # stesso risultato del calcolo diretto

    def test_payload_is_zlib_json_and_survives_a_new_store_instance(self):
        self.read()
        payload = self.storage.connection.execute('SELECT payload FROM trip_overviews').fetchone()[0]
        self.assertEqual(json.loads(zlib.decompress(payload))['trip_id'], self.trip)
        spy = Counting()
        with patch.object(trip_overview, 'calculate', spy):
            self.read(OverviewStore(self.storage))   # riavvio: niente ricalcolo
        self.assertEqual(spy.calls, 0)

    def test_boundary_change_recalculates(self):
        self.read()
        self.bump(self.trip)
        spy = Counting()
        with patch.object(trip_overview, 'calculate', spy):
            self.read()
            self.read()
        self.assertEqual(spy.calls, 1)
        self.assertEqual(self.rows()[0]['boundary_version'], 2)

    def test_signal_versions_or_calc_version_change_recalculates(self):
        self.read()
        changed = {**trip_signals.versions(), 'climate': 'x-99'}
        spy = Counting()
        with patch.object(trip_overview, 'calculate', spy), patch.object(trip_signals, 'versions', return_value=changed):
            self.read()
            self.read()
            self.assertEqual(spy.calls, 1)
            self.assertIn('x-99', self.rows()[0]['calc_version'])
        with patch.object(trip_overview, 'calculate', spy), patch.object(overview_store, 'OVERVIEW_VERSION', 'overview-99'):
            self.read()
        self.assertEqual(spy.calls, 2)
        self.assertTrue(calc_version().startswith('overview-1:'))

    def test_late_maneuvers_recalculate(self):
        self.read()
        with patch.object(overview_store, 'maneuver_count', return_value=7):
            spy = Counting()
            with patch.object(trip_overview, 'calculate', spy):
                self.read()
        self.assertEqual(spy.calls, 1)

    def test_management_revision_changes_version_without_recalculating(self):
        first = self.read()
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE physical_trip_management SET revision=revision+1 WHERE trip_id=?', (self.trip,))
        spy = Counting()
        with patch.object(trip_overview, 'calculate', spy):
            again = self.read()
        self.assertEqual(spy.calls, 0)
        with self.storage.reader() as c:
            self.assertEqual(again['version'], self.h.etag(self.h.snapshots(c, DEVICE)[str(self.trip)]))
        self.assertEqual({k: v for k, v in again.items() if k != 'version'}, {k: v for k, v in first.items() if k != 'version'})

    def test_trip_not_completed_is_never_saved(self):
        for state in ('IN_PROGRESS', 'PARTIAL', 'UNKNOWN'):
            self.complete(self.trip, state)
            spy = Counting()
            with patch.object(trip_overview, 'calculate', spy):
                self.read()
                self.read()
            self.assertEqual(spy.calls, 2, state)
            self.assertEqual(self.rows(), [], state)

    def test_unknown_trip_raises(self):
        with self.assertRaises(ValueError):
            calculate_cached(self.h, self.store, DEVICE, 987654)

    def test_without_store_behaves_as_before(self):
        spy = Counting()
        with patch.object(trip_overview, 'calculate', spy):
            calculate_cached(self.h, None, DEVICE, self.trip)
            calculate_cached(self.h, None, DEVICE, self.trip)
        self.assertEqual((spy.calls, self.rows()), (2, []))

    def test_concurrent_requests_calculate_once(self):
        gate = threading.Event()
        spy = Counting(hold=gate)
        results, errors = [], []

        def request():
            try:
                results.append(self.read())
            except Exception as exc:  # noqa: BLE001
                errors.append(exc)
        with patch.object(trip_overview, 'calculate', spy):
            threads = [threading.Thread(target=request) for _ in range(3)]
            for t in threads:
                t.start()
            self.assertTrue(spy.entered.wait(5))
            time.sleep(.2)   # gli altri due sono in attesa del lock del viaggio
            gate.set()
            for t in threads:
                t.join(10)
        self.assertEqual((errors, spy.calls, len(results)), ([], 1, 3))
        self.assertEqual(results[0], results[1])

    def test_write_error_still_returns_the_result_and_is_logged(self):
        with patch.object(OverviewStore, 'put', side_effect=OSError('disk full')), self.assertLogs('backend.trips.trip_overview', 'ERROR'):
            result = self.read()
        self.assertEqual(result['trip_id'], self.trip)
        self.assertEqual((self.store.errors['save'], self.rows()), (1, []))

    def test_calculation_error_propagates_and_is_counted(self):
        with patch.object(trip_overview, 'calculate', side_effect=RuntimeError('boom')):
            with self.assertRaises(RuntimeError):
                self.read()
        self.assertEqual(self.store.errors['compute'], 1)

    def test_corrupt_payload_is_recalculated(self):
        self.read()
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE trip_overviews SET payload=?', (b'not zlib',))
        with self.assertLogs('backend.trips.overview_store', 'WARNING'):
            self.assertEqual(self.read()['trip_id'], self.trip)
        self.assertEqual(self.store.computed, 2)

    def test_save_does_not_flush_the_response_cache(self):
        before = self.storage.data_version()
        self.read()
        after = self.storage.data_version()
        self.assertNotEqual(before, after)
        self.assertTrue(self.storage.same_content(before, after))   # commit neutro (ADR-0125)


class StartupTests(unittest.TestCase):
    def test_no_schema_statement_when_the_table_exists(self):
        import tempfile
        from pathlib import Path
        from backend.core.storage import TelemetryStorage
        with tempfile.TemporaryDirectory() as tmp:
            storage = TelemetryStorage(Path(tmp) / 't.sqlite3')
            try:
                OverviewStore(storage)   # prima volta: crea la tabella
                statements = []
                storage.connection.set_trace_callback(statements.append)
                OverviewStore(storage)
                storage.connection.set_trace_callback(None)
                self.assertTrue(statements)
                self.assertFalse([s for s in statements if s.split()[0].upper() in ('INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER')])
                self.assertEqual(storage.connection.execute('PRAGMA user_version').fetchone()[0], 9)
            finally:
                storage.close()


class ReadersTests(StoreTestBase):
    def test_overview_route_digest_and_share_use_the_store(self):
        spy = Counting()
        with patch.object(trip_overview, 'calculate', spy):
            routes = TripRoutes(self.service)
            status, body = routes.get(f'/driving/devices/{DEVICE}/trips/{self.trip}/overview', {})
            self.assertEqual((status, body['trip_id']), (200, self.trip))
            self.service.digests.digest(DEVICE, self.trip)
            self.service.shares._trip_payload(DEVICE, self.trip)
        self.assertEqual(spy.calls, 1)


class BackfillTests(StoreTestBase):
    def setUp(self):
        super().setUp()
        c = self.storage.connection
        with self.storage._lock, c:   # un secondo viaggio chiuso sugli stessi segmenti
            second = c.execute("INSERT INTO physical_trips(device_id,state,capture_status,created_at_ms) VALUES(?,'COMPLETED','observed',?)",
                               (DEVICE, 2)).lastrowid
            columns = [r[1] for r in c.execute('PRAGMA table_info(physical_trip_segments)') if r[1] not in ('id', 'trip_id')]
            selected = ','.join("CAST(CAST(start_us AS INTEGER)+1 AS TEXT)" if name == 'start_us' else name for name in columns)
            c.execute(f"INSERT INTO physical_trip_segments(trip_id,{','.join(columns)}) SELECT ?,{selected} "
                      f"FROM physical_trip_segments WHERE trip_id=?", (second, self.trip))
        self.second = second
        patcher = patch.object(overview_store, 'INGEST_RECENT_MS', 0)   # i messaggi della fixture sono di adesso: non è un'auto in marcia
        patcher.start()
        self.addCleanup(patcher.stop)
        self.backfill = OverviewBackfill(self.storage, self.h, self.store, self.service.digests, pause_s=0, busy_pause_s=.05, idle_s=.05, start_delay_s=0)

    def digests(self):
        return {r[0] for r in self.storage.connection.execute('SELECT trip_id FROM trip_digests')}

    def test_prepares_only_what_is_missing_newest_first(self):
        self.assertEqual([t for _, t in self.backfill.missing()], [self.second, self.trip])
        order = []
        real = self.service.digests.digest
        with patch.object(self.service.digests, 'digest', side_effect=lambda d, t: order.append(t) or real(d, t)):
            self.assertEqual(self.backfill.drain(), 2)
        self.assertEqual(order, [self.second, self.trip])
        self.assertEqual({r['trip_id'] for r in self.rows()}, {self.trip, self.second})
        self.assertEqual(self.digests(), {self.trip, self.second})
        self.assertEqual(self.store.missing_trips, 0)
        spy = Counting()
        with patch.object(trip_overview, 'calculate', spy):
            self.assertEqual(self.backfill.drain(), 0)   # niente da rifare
            self.bump(self.second)
            self.assertEqual([t for _, t in self.backfill.missing()], [self.second])
            self.assertEqual(self.backfill.drain(), 1)
        self.assertEqual(spy.calls, 1)

    def test_digest_missing_even_with_overview_present(self):
        self.read()
        self.assertIn(self.trip, [t for _, t in self.backfill.missing()])   # il riassunto non c'è
        self.service.digests.digest(DEVICE, self.trip)
        self.assertNotIn(self.trip, [t for _, t in self.backfill.missing()])

    def test_in_progress_trips_are_skipped(self):
        self.complete(self.second, 'IN_PROGRESS')
        self.assertEqual([t for _, t in self.backfill.missing()], [self.trip])

    def test_stop_ends_the_run(self):
        real = self.service.digests.digest

        def digest_then_stop(device, trip_id):
            result = real(device, trip_id)
            self.backfill._stop.set()
            return result
        with patch.object(self.service.digests, 'digest', side_effect=digest_then_stop):
            self.assertEqual(self.backfill.drain(), 1)
        self.assertEqual(len(self.rows()), 1)

    def test_a_failing_trip_is_not_retried_and_does_not_block_the_others(self):
        real = trip_overview.calculate

        def broken_first(history, device, trip_id):
            if trip_id == self.second:
                raise RuntimeError('boom')
            return real(history, device, trip_id)
        with patch.object(trip_overview, 'calculate', broken_first), self.assertLogs('backend.trips.overview_store', 'ERROR'):
            self.assertEqual(self.backfill.drain(), 2)
            self.assertEqual(self.backfill.drain(), 0)
        self.assertEqual([r['trip_id'] for r in self.rows()], [self.trip])
        self.assertGreaterEqual(self.store.errors['digest'], 1)

    def test_thread_runs_stops_and_respects_the_switch(self):
        with patch.dict('os.environ', {'WAVECAR_OVERVIEW_BACKFILL': '0'}):
            self.backfill.start()
            self.assertIsNone(self.backfill._thread)
        with patch.dict('os.environ', {'WAVECAR_OVERVIEW_BACKFILL': '1'}):
            self.backfill.start()
        deadline = time.time() + 20
        while time.time() < deadline and self.store.missing_trips != 0:
            time.sleep(.05)
        self.backfill.close()
        self.assertEqual(self.store.missing_trips, 0)
        self.assertFalse(self.backfill._thread.is_alive())

    def test_busy_makes_the_thread_wait(self):
        self.backfill.busy = lambda: True
        with patch.dict('os.environ', {'WAVECAR_OVERVIEW_BACKFILL': '1'}):
            self.backfill.start()
        time.sleep(.3)
        self.backfill.close()
        self.assertEqual(self.rows(), [])

    def test_recent_ingest_means_busy(self):
        self.assertFalse(self.backfill._busy())
        with patch.object(overview_store, 'INGEST_RECENT_MS', 10 ** 12):
            self.assertTrue(self.backfill._busy())

    def test_mqtt_busy(self):
        self.assertTrue(mqtt_busy(lambda: {'enabled': True, 'queue_depth': 90, 'queue_capacity': 100})())
        self.assertTrue(mqtt_busy(lambda: {'enabled': True, 'queue_depth': 0, 'queue_capacity': 100, 'lag_ms': 5, 'lag_budget_ms': 1})())
        self.assertFalse(mqtt_busy(lambda: {'enabled': True, 'queue_depth': 10, 'queue_capacity': 100, 'lag_ms': 0, 'lag_budget_ms': 5})())
        self.assertFalse(mqtt_busy(lambda: {'enabled': False})())


class EndOfTripTests(StoreTestBase):
    def test_prepare_job_saves_overview_and_digest(self):
        self.service.system_events._prepare_job(DEVICE, self.trip)
        self.assertEqual(len(self.rows()), 1)
        self.assertIsNotNone(self.storage.connection.execute('SELECT 1 FROM trip_digests WHERE trip_id=?', (self.trip,)).fetchone())

    def test_prepare_job_errors_only_in_the_log(self):
        with patch.object(trip_overview, 'calculate', side_effect=RuntimeError('boom')), \
                self.assertLogs('backend.notify.system_events', 'ERROR'):
            self.service.system_events._prepare_job(DEVICE, self.trip)

    def test_prepare_runs_after_settle_and_not_after_stop(self):
        events = self.service.system_events
        calls = []
        events._prepare_job = lambda *a: calls.append(a)
        events._ai_job = lambda *a: calls.append(('ai', *a))
        events.ai_settle_s = 0
        events._ai_later(DEVICE, self.trip, None)
        self.assertEqual(calls, [(DEVICE, self.trip), ('ai', DEVICE, self.trip, None)])
        calls.clear()
        events._stop.set()
        events._ai_later(DEVICE, self.trip, None)
        self.assertEqual(calls, [])


if __name__ == '__main__':
    unittest.main()

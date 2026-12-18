import tempfile
import unittest
from pathlib import Path

from backend.core.response_cache import ResponseCache
from backend.core.storage import CACHE_KIB_MAIN, CACHE_KIB_READER, MMAP_BYTES, TelemetryStorage


class ResponseCacheTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.folder.name) / "t.sqlite3")
        self.calls = 0

    def tearDown(self):
        self.storage.close()
        self.folder.cleanup()

    def compute(self):
        self.calls += 1
        return 200, {"n": self.calls}

    def test_hit_until_a_commit_then_recomputed(self):
        cache = ResponseCache(self.storage)
        self.assertEqual((200, {"n": 1}), cache.get_or_compute("k", self.compute))
        self.assertEqual((200, {"n": 1}), cache.get_or_compute("k", self.compute))
        self.assertEqual(1, self.calls)
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute("CREATE TABLE IF NOT EXISTS probe_t(x)")
        self.assertEqual((200, {"n": 2}), cache.get_or_compute("k", self.compute))
        self.assertEqual((1, 2), (cache.hits, cache.misses))

    def test_two_identical_requests_at_the_same_time_compute_once(self):
        import threading
        cache = ResponseCache(self.storage); started = threading.Event(); release = threading.Event(); out = []

        def slow():
            self.calls += 1; started.set(); release.wait(5)
            return 200, {"n": self.calls}

        first = threading.Thread(target=lambda: out.append(cache.get_or_compute("k", slow)))
        first.start(); started.wait(5)
        second = threading.Thread(target=lambda: out.append(cache.get_or_compute("k", slow)))
        second.start()
        for _ in range(100):
            if cache.shared: break
            threading.Event().wait(.01)
        release.set(); first.join(5); second.join(5)
        self.assertEqual([(200, {"n": 1})] * 2, out)
        self.assertEqual((1, 1), (self.calls, cache.shared))

    def test_a_failed_computation_is_not_shared_and_not_kept(self):
        cache = ResponseCache(self.storage)

        def bad():
            raise ValueError("boom")
        with self.assertRaises(ValueError):
            cache.get_or_compute("k", bad)
        self.assertEqual((200, {"n": 1}), cache.get_or_compute("k", self.compute))

    def test_result_is_not_kept_when_a_commit_lands_during_the_computation(self):
        cache = ResponseCache(self.storage)

        def compute_with_write():
            self.calls += 1
            with self.storage._lock, self.storage.connection:
                self.storage.connection.execute("CREATE TABLE IF NOT EXISTS probe_t(x)")
                self.storage.connection.execute("INSERT INTO probe_t VALUES(?)", (self.calls,))
            return 200, {"n": self.calls}
        cache.get_or_compute("k", compute_with_write)
        cache.get_or_compute("k", self.compute)
        self.assertEqual(2, self.calls)

    def test_errors_are_not_cached_and_bounds_hold(self):
        cache = ResponseCache(self.storage, max_entries=2)
        with self.assertRaises(ValueError):
            cache.get_or_compute("bad", lambda: (_ for _ in ()).throw(ValueError("x")))
        for key in "abc":
            cache.get_or_compute(key, self.compute)
        self.assertLessEqual(len(cache._entries), 2)

    def test_disabled_on_in_memory_database(self):
        memory = TelemetryStorage(":memory:")
        try:
            cache = ResponseCache(memory)
            cache.get_or_compute("k", self.compute)
            cache.get_or_compute("k", self.compute)
            self.assertEqual(2, self.calls)
        finally:
            memory.close()

    def test_connections_use_large_page_cache_and_mmap(self):
        with self.storage.reader() as c:
            self.assertEqual(-CACHE_KIB_READER, c.execute("PRAGMA cache_size").fetchone()[0])
            self.assertEqual(MMAP_BYTES, c.execute("PRAGMA mmap_size").fetchone()[0])
        self.assertEqual(-CACHE_KIB_MAIN, self.storage.connection.execute("PRAGMA cache_size").fetchone()[0])
        self.assertEqual("full", {0: "off", 1: "normal", 2: "full"}[self.storage.connection.execute("PRAGMA synchronous").fetchone()[0]])

    def test_trip_list_route_is_served_from_cache_until_the_database_changes(self):
        from backend.driving.driving_api import DrivingRoutes
        from backend.ingest.service import IngestionService
        routes = DrivingRoutes(IngestionService(self.storage)).trip_routes
        first = routes.get("/driving/trips", {"limit": ["5"]})
        self.assertEqual(first, routes.get("/driving/trips", {"limit": ["5"]}))
        self.assertEqual((1, 1), (routes.cache.hits, routes.cache.misses))
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute("CREATE TABLE IF NOT EXISTS probe_t(x)")
        routes.get("/driving/trips", {"limit": ["5"]})
        self.assertEqual((1, 2), (routes.cache.hits, routes.cache.misses))


    # ---- commit neutri (campionatore, rinnovo delle sessioni) ----------------------------------------------------
    def _write(self, value):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute("CREATE TABLE IF NOT EXISTS probe_t(x)")
            self.storage.connection.execute("INSERT INTO probe_t VALUES(?)", (value,))

    def _neutral(self, value):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute("CREATE TABLE IF NOT EXISTS neutral_t(x)")
        with self.storage.neutral_write() as c:
            c.execute("INSERT INTO neutral_t VALUES(?)", (value,))

    def test_neutral_commits_keep_the_cache(self):
        cache = ResponseCache(self.storage)
        self._neutral(0)
        cache.get_or_compute("k", self.compute)
        for value in range(1, 4):
            self._neutral(value)
            self.assertEqual((200, {"n": 1}), cache.get_or_compute("k", self.compute))
        self.assertEqual((1, 3), (self.calls, cache.hits))

    def test_an_ordinary_commit_among_neutral_ones_empties_the_cache(self):
        cache = ResponseCache(self.storage)
        self._neutral(0)
        cache.get_or_compute("k", self.compute)
        self._write(1)       # nessuna lettura della cache in mezzo: deve comunque contare
        self._neutral(2)
        self.assertEqual((200, {"n": 2}), cache.get_or_compute("k", self.compute))

    def test_neutral_write_inside_an_open_transaction_is_an_ordinary_commit(self):
        cache = ResponseCache(self.storage)
        self._neutral(0)
        self._write(0)
        cache.get_or_compute("k", self.compute)
        with self.storage._lock:
            self.storage.connection.execute("INSERT INTO probe_t VALUES(1)")   # transazione aperta, non ancora confermata
            with self.storage.neutral_write() as c:
                c.execute("INSERT INTO neutral_t VALUES(1)")
        self.assertFalse(self.storage.connection.in_transaction)
        self.assertEqual((200, {"n": 2}), cache.get_or_compute("k", self.compute))

    def test_result_is_kept_when_only_a_neutral_commit_lands_during_the_computation(self):
        cache = ResponseCache(self.storage)
        self._neutral(0)

        def compute_with_sample():
            self._neutral(1)
            return self.compute()
        cache.get_or_compute("k", compute_with_sample)
        self.assertEqual((200, {"n": 1}), cache.get_or_compute("k", self.compute))
        self.assertEqual(1, cache.hits)

    def test_sampler_and_session_renewal_are_neutral(self):
        from backend.system.system_status import SystemMonitor
        cache = ResponseCache(self.storage)
        monitor = SystemMonitor(self.storage)
        monitor.sample(1_000_000)
        cache.get_or_compute("k", self.compute)
        monitor.sample(1_060_000)
        self.assertEqual((200, {"n": 1}), cache.get_or_compute("k", self.compute))

    def test_session_renewal_is_neutral(self):
        from backend.web import auth as auth_module
        now = [1_800_000_000_000]
        auth = auth_module.AuthService(self.storage, clock=lambda: now[0])
        auth.add_user('domeaa', 'segreta1', first_name='Mario', last_name='Rossi', email='m@example.com', role='admin')
        _, token = auth.login('domeaa', 'segreta1', remember=True)
        cache = ResponseCache(self.storage)
        cache.get_or_compute("k", self.compute)
        now[0] += auth_module.RENEW_EVERY_MS + 1
        self.assertTrue(auth.session(token)['renewed'])
        self.assertEqual((200, {"n": 1}), cache.get_or_compute("k", self.compute))


    def test_metrics_show_hits_and_misses(self):
        from backend.system.metrics_collectors import response_cache_families
        cache = ResponseCache(self.storage, name="test-metrics")
        cache.get_or_compute("k", self.compute)
        cache.get_or_compute("k", self.compute)
        out = []
        for family in response_cache_families():
            family.render(out)
        text = "\n".join(out)
        self.assertIn('wave_response_cache_lookups_total{cache="test-metrics",outcome="hit"} 1', text)
        self.assertIn('wave_response_cache_lookups_total{cache="test-metrics",outcome="miss"} 1', text)
        self.assertIn('wave_response_cache_entries{cache="test-metrics"} 1', text)


if __name__ == "__main__":
    unittest.main()

import io
import os
import tempfile
import threading
import time
import unittest
import urllib.error
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

from backend.web.api import make_handler
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from backend.maps.tile_proxy import FRESH_S, MAX_TILE_BYTES, NEGATIVE_S, PNG, TileProxy, TileUnavailable, user_agent

TILE = PNG + b'fake-tile-data' * 10


class FakeUpstream:
    """Stands in for urlopen: records requests and replays results (bytes body or an exception)."""

    def __init__(self, *results, delay=0.0):
        self.results, self.requests, self.delay = list(results), [], delay
        self.lock = threading.Lock()

    def __call__(self, request, timeout=None):
        with self.lock:
            self.requests.append(request)
            result = self.results.pop(0) if self.results else TILE
        time.sleep(self.delay)
        if isinstance(result, Exception):
            raise result
        return io.BytesIO(result)


def refused(code=403):
    return HTTPError('https://tile.example/x', code, 'refused', {}, io.BytesIO(b'blocked'))


class ProxyTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.now = 1_000_000.0
        self.upstream = FakeUpstream()
        self.proxy = TileProxy(Path(self.dir.name) / 'cache', opener=self.upstream, clock=lambda: self.now,
                               base_url='https://tile.example')

    def tearDown(self):
        self.dir.cleanup()

    def age(self, z, x, y, seconds):
        path = self.proxy._path(z, x, y)
        stamp = self.now - seconds
        os.utime(path, (stamp, stamp))

    def test_validation_rejects_everything_but_real_tiles(self):
        for bad in ((20, 0, 0), (-1, 0, 0), (3, 8, 0), (3, 0, 8), (3, -1, 0), ('3', 0, 0), (True, 0, 0), (3, 0.5, 0)):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.proxy.get(*bad)
        self.assertEqual(self.upstream.requests, [])

    def test_miss_then_hit_without_touching_upstream_again(self):
        self.assertEqual(self.proxy.get(15, 17180, 12100), ('miss', TILE))
        self.assertEqual(self.proxy.get(15, 17180, 12100), ('hit', TILE))
        self.assertEqual(len(self.upstream.requests), 1)
        self.assertEqual(self.upstream.requests[0].full_url, 'https://tile.example/15/17180/12100.png')

    def test_request_identifies_the_app_without_personal_data(self):
        self.proxy.get(1, 0, 0)
        agent = self.upstream.requests[0].headers['User-agent']
        self.assertTrue(agent.startswith('WaveCarTelemetry/1.0'))
        self.assertNotIn('@', agent)
        self.assertIn('owner@example.org', user_agent('owner@example.org'))
        self.assertEqual(user_agent('  '), user_agent(''))

    def test_stale_tile_is_refreshed_and_kept_when_upstream_fails(self):
        self.proxy.get(2, 1, 1)
        self.age(2, 1, 1, FRESH_S + 10)
        self.assertEqual(self.proxy.get(2, 1, 1)[0], 'miss')  # refreshed
        self.age(2, 1, 1, FRESH_S + 10)
        self.upstream.results = [refused(429)]
        self.assertEqual(self.proxy.get(2, 1, 1), ('stale', TILE))  # an old tile beats a hole in the map

    def test_errors_are_not_retried_for_a_while_and_not_cached(self):
        self.upstream.results = [refused(403)]
        with self.assertRaises(TileUnavailable):
            self.proxy.get(4, 3, 3)
        with self.assertRaises(TileUnavailable):
            self.proxy.get(4, 3, 3)  # inside the negative window: no new upstream call
        self.assertEqual(len(self.upstream.requests), 1)
        self.now += NEGATIVE_S + 1
        self.assertEqual(self.proxy.get(4, 3, 3)[0], 'miss')
        self.assertEqual(len(self.upstream.requests), 2)

    def test_non_png_oversized_and_network_failures_are_rejected(self):
        for result in (b'<html>Access blocked</html>', PNG + b'x' * (MAX_TILE_BYTES + 5), urllib.error.URLError('down')):
            self.upstream.results = [result]
            self.proxy._failed.clear()
            with self.assertRaises(TileUnavailable):
                self.proxy.get(5, 1, 1)
        self.assertFalse(self.proxy._path(5, 1, 1).exists())

    def test_cache_is_bounded(self):
        proxy = TileProxy(Path(self.dir.name) / 'small', opener=self.upstream, clock=lambda: self.now,
                          base_url='https://tile.example', max_bytes=len(TILE) * 10)
        for x in range(40):
            proxy.get(6, x, 0)
            self.now += 1
        size = sum(f.stat().st_size for f in (Path(self.dir.name) / 'small').rglob('*.png'))
        self.assertLessEqual(size, len(TILE) * 10)
        self.assertEqual(proxy.get(6, 39, 0)[0], 'hit')  # the newest survive

    def test_concurrent_requests_for_one_tile_download_it_once_and_downloads_are_capped(self):
        slow = FakeUpstream(delay=0.2)
        proxy = TileProxy(Path(self.dir.name) / 'c', opener=slow, base_url='https://tile.example')
        results = []
        threads = [threading.Thread(target=lambda: results.append(proxy.get(7, 5, 5))) for _ in range(8)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(len(slow.requests), 1)
        self.assertEqual(sorted({r[0] for r in results}), ['hit', 'miss'])
        # many different tiles at once never use more than two connections
        active, peak, guard = [0], [0], threading.Lock()

        class Counting(FakeUpstream):
            def __call__(self, request, timeout=None):
                with guard:
                    active[0] += 1
                    peak[0] = max(peak[0], active[0])
                try:
                    return super().__call__(request, timeout)
                finally:
                    with guard:
                        active[0] -= 1

        counting = Counting(delay=0.1)
        proxy = TileProxy(Path(self.dir.name) / 'd', opener=counting, base_url='https://tile.example')
        threads = [threading.Thread(target=proxy.get, args=(8, i, 0)) for i in range(8)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertLessEqual(peak[0], 2)
        self.assertEqual(len(counting.requests), 8)

    def test_unwritable_cache_still_serves_the_tile(self):
        blocker = Path(self.dir.name) / 'file'
        blocker.write_text('not a directory')
        proxy = TileProxy(blocker / 'cache', opener=self.upstream, base_url='https://tile.example')
        self.assertEqual(proxy.get(3, 1, 1), ('miss', TILE))


class HttpTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 'h.sqlite3')
        self.service = IngestionService(self.storage)
        self.upstream = FakeUpstream()
        proxy = TileProxy(Path(self.dir.name) / 'cache', opener=self.upstream, base_url='https://tile.example')
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.service, tile_proxy=proxy, require_login=False))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.storage.close()
        self.dir.cleanup()

    def fetch(self, path):
        try:
            with urlopen(self.base + path) as response:
                return response.status, dict(response.headers), response.read()
        except HTTPError as exc:
            return exc.code, dict(exc.headers), exc.read()

    def test_tile_endpoint(self):
        status, headers, body = self.fetch('/map/tiles/12/2145/1512.png')
        self.assertEqual((status, headers['Content-Type'], body), (200, 'image/png', TILE))
        self.assertEqual(headers['X-Tile-Cache'], 'miss')
        self.assertIn('max-age=86400', headers['Cache-Control'])
        self.assertEqual(self.fetch('/map/tiles/12/2145/1512.png')[1]['X-Tile-Cache'], 'hit')
        self.assertEqual(self.fetch('/map/tiles/3/9/0.png')[0], 400)       # outside the world
        self.assertEqual(self.fetch('/map/tiles/25/0/0.png')[0], 400)      # zoom too high
        self.assertEqual(self.fetch('/map/tiles/a/b/c.png')[0], 404)       # not even a tile path
        self.assertEqual(self.fetch('/map/tiles/3/1/1.png/../x')[0], 404)
        self.upstream.results = [refused(403)]
        self.assertEqual(self.fetch('/map/tiles/9/100/100.png')[0], 502)
        self.assertEqual(len(self.upstream.requests), 2)

    def test_disabled_proxy_answers_404(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.service, require_login=False))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with self.assertRaises(HTTPError) as caught:
                urlopen(f'http://127.0.0.1:{server.server_port}/map/tiles/1/0/0.png')
            self.assertEqual(caught.exception.code, 404)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()

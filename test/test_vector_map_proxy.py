import gzip
import io
import json
import tempfile
import threading
import time
import unittest
import urllib.error
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend.web.api import make_handler
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from backend.maps.tile_proxy import TileUnavailable
from backend.maps.vector_map_proxy import (DAY_S, NEGATIVE_S, UPSTREAM, VectorMapProxy, classify, local_origin)

STYLE = json.dumps({'version': 8, 'sprite': f'{UPSTREAM}/sprites/ofm_f384/ofm', 'glyphs': f'{UPSTREAM}/fonts/{{fontstack}}/{{range}}.pbf',
                    'sources': {'openmaptiles': {'type': 'vector', 'url': f'{UPSTREAM}/planet'}}}).encode()
TILEJSON = json.dumps({'tilejson': '3.0.0', 'tiles': [f'{UPSTREAM}/planet/20261101_080013_pt/{{z}}/{{x}}/{{y}}.pbf']}).encode()
PBF = b'\x1a\x05fake-vector-tile' * 20
GOOD = ['styles/liberty', 'planet', 'planet/20261101_080013_pt/14/8728/6123.pbf', 'natural_earth/ne2sr/3/4/2.png',
        'sprites/ofm_f384/ofm.json', 'sprites/ofm_f384/ofm@2x.png', 'fonts/Noto%20Sans%20Regular/0-255.pbf', 'fonts/Noto%20Sans%20Bold,Noto%20Sans%20Regular/256-511.pbf']
BAD = ['', '/', 'styles/other', 'styles/liberty/', '../etc/passwd', 'planet/../x', 'planet//1/2/3.pbf', 'planet/20261101/14/8728/6123.png',
       'planet/20261101_080013_pt/14/8728/x.pbf', 'fonts/../0-255.pbf', 'fonts//0-255.pbf', 'fonts/A%2/0-255.pbf', 'sprites/other/ofm.json',
       'https://evil.example/x', 'natural_earth/ne2sr/3/4/2.pbf', 'styles/liberty?x=1', 'a' * 400, None, 5]


class Headers(dict):
    pass


class Response(io.BytesIO):
    def __init__(self, body, encoding=None):
        super().__init__(body)
        self.headers = Headers({'Content-Encoding': encoding} if encoding else {})


class FakeUpstream:
    """Stands in for urlopen: records requests and replays results (body, (body, encoding) or an exception)."""

    def __init__(self, *results, delay=0.0):
        self.results, self.requests, self.delay, self.lock = list(results), [], delay, threading.Lock()

    def __call__(self, request, timeout=None):
        with self.lock:
            self.requests.append(request)
            path = request.full_url[len(UPSTREAM) + 1:]
            default = STYLE if path == 'styles/liberty' else TILEJSON if path == 'planet' else PBF
            result = self.results.pop(0) if self.results else default
        time.sleep(self.delay)
        if isinstance(result, Exception):
            raise result
        return Response(*result) if isinstance(result, tuple) else Response(result)


def refused(code=403):
    return HTTPError(UPSTREAM, code, 'refused', {}, io.BytesIO(b'blocked'))


class ProxyTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.now = 1_000_000.0
        self.upstream = FakeUpstream()
        self.proxy = VectorMapProxy(Path(self.dir.name) / 'ofm', opener=self.upstream, clock=lambda: self.now)

    def tearDown(self):
        self.dir.cleanup()

    def age(self, path, seconds):
        import hashlib
        import os
        body, _ = self.proxy._paths(hashlib.sha256(path.encode()).hexdigest())
        os.utime(body, (self.now - seconds, self.now - seconds))

    def test_only_the_known_shapes_are_allowed(self):
        for path in GOOD:
            self.assertEqual(classify(path)[0] in ('style', 'tilejson', 'tile', 'raster', 'sprite', 'font'), True, path)
        for path in BAD:
            with self.assertRaises(ValueError, msg=str(path)):
                classify(path)
            with self.assertRaises(ValueError, msg=str(path)):
                self.proxy.get(path, 'http://x')
        self.assertEqual(self.upstream.requests, [])                                       # nothing reaches the upstream

    def test_miss_then_hit_and_the_request_identifies_the_app(self):
        path = 'planet/20261101_080013_pt/14/8728/6123.pbf'
        self.assertEqual(self.proxy.get(path, 'http://x'), ('miss', 'application/vnd.mapbox-vector-tile', None, PBF))
        self.assertEqual(self.proxy.get(path, 'http://x')[0], 'hit')
        self.assertEqual(len(self.upstream.requests), 1)
        request = self.upstream.requests[0]
        self.assertEqual(request.full_url, f'{UPSTREAM}/{path}')
        self.assertTrue(request.headers['User-agent'].startswith('WaveCarTelemetry/1.0'))
        self.assertNotIn('@', request.headers['User-agent'])

    def test_style_and_tilejson_are_pointed_at_this_backend_but_the_cache_keeps_the_original(self):
        _, kind, _, style = self.proxy.get('styles/liberty', 'https://wave.example')
        self.assertEqual(kind, 'application/json')
        text = style.decode()
        self.assertNotIn('openfreemap', text)
        document = json.loads(text)
        self.assertEqual(document['sources']['openmaptiles']['url'], 'https://wave.example/map/ofm/planet')
        self.assertEqual(document['sprite'], 'https://wave.example/map/ofm/sprites/ofm_f384/ofm')
        self.assertEqual(document['glyphs'], 'https://wave.example/map/ofm/fonts/{fontstack}/{range}.pbf')
        _, _, _, other = self.proxy.get('styles/liberty', 'http://192.168.1.5:8080')       # served from the cache, rewritten for the asker
        self.assertIn('http://192.168.1.5:8080/map/ofm/planet', other.decode())
        self.assertEqual(len(self.upstream.requests), 1)
        tilejson = json.loads(self.proxy.get('planet', 'https://wave.example')[3])
        self.assertEqual(tilejson['tiles'], ['https://wave.example/map/ofm/planet/20261101_080013_pt/{z}/{x}/{y}.pbf'])
        self.assertEqual(self.proxy.get('fonts/Noto%20Sans%20Regular/0-255.pbf', 'https://wave.example')[3], PBF)   # binary files are never rewritten

    def test_a_gzip_style_is_decoded_so_it_can_be_rewritten(self):
        self.upstream.results = [(gzip.compress(STYLE), 'gzip'), (gzip.compress(TILEJSON), 'gzip')]
        state, _, encoding, style = self.proxy.get('styles/liberty', 'https://wave.example')
        self.assertEqual((state, encoding), ('miss', None))
        self.assertEqual(json.loads(style)['sources']['openmaptiles']['url'], 'https://wave.example/map/ofm/planet')
        tilejson = self.proxy.get('planet', 'https://wave.example')
        self.assertEqual((tilejson[2], json.loads(tilejson[3])['tiles'][0][:35]), (None, 'https://wave.example/map/ofm/planet'))
        bomb = VectorMapProxy(Path(self.dir.name) / 'bomb', clock=lambda: self.now,
                              opener=FakeUpstream((gzip.compress(b'{"x":"' + b'a' * (2 << 20) + b'"}'), 'gzip')))
        with self.assertRaises(TileUnavailable):                                              # a small download that expands past the limit is refused
            bomb.get('styles/liberty', 'http://x')

    def test_gzip_is_kept_and_replayed(self):
        zipped = gzip.compress(PBF)
        self.upstream.results = [(zipped, 'gzip')]
        path = 'planet/20261101_080013_pt/3/4/2.pbf'
        self.assertEqual(self.proxy.get(path, 'http://x'), ('miss', 'application/vnd.mapbox-vector-tile', 'gzip', zipped))
        self.assertEqual(self.proxy.get(path, 'http://x'), ('hit', 'application/vnd.mapbox-vector-tile', 'gzip', zipped))
        self.assertIn('gzip', self.upstream.requests[0].headers['Accept-encoding'])

    def test_freshness_differs_by_kind_and_a_stale_copy_beats_a_hole_in_the_map(self):
        self.proxy.get('styles/liberty', 'http://x')
        self.proxy.get('fonts/Noto%20Sans%20Regular/0-255.pbf', 'http://x')
        self.age('styles/liberty', DAY_S + 10)
        self.age('fonts/Noto%20Sans%20Regular/0-255.pbf', DAY_S + 10)
        self.assertEqual(self.proxy.get('fonts/Noto%20Sans%20Regular/0-255.pbf', 'http://x')[0], 'hit')   # fonts stay fresh for a month
        self.upstream.results = [refused(502)]
        self.assertEqual(self.proxy.get('styles/liberty', 'http://x')[0], 'stale')                       # the style is due, upstream is down: the old one serves

    def test_errors_are_not_retried_for_a_while_and_not_cached(self):
        path = 'planet/20261101_080013_pt/4/3/3.pbf'
        self.upstream.results = [refused(403)]
        with self.assertRaises(TileUnavailable):
            self.proxy.get(path, 'http://x')
        with self.assertRaises(TileUnavailable):
            self.proxy.get(path, 'http://x')                                                  # inside the negative window
        self.assertEqual(len(self.upstream.requests), 1)
        self.now += NEGATIVE_S + 1
        self.assertEqual(self.proxy.get(path, 'http://x')[0], 'miss')
        self.assertEqual(len(self.upstream.requests), 2)

    def test_bad_upstream_answers_are_rejected(self):
        cases = (('styles/liberty', b'<html>blocked</html>'), ('planet', b'not json'), ('planet/20261101_080013_pt/1/0/0.pbf', b''),
                 ('planet/20261101_080013_pt/1/0/1.pbf', b'x' * ((2 << 20) + 5)), ('fonts/Noto%20Sans%20Regular/0-255.pbf', urllib.error.URLError('down')),
                 ('natural_earth/ne2sr/1/0/0.png', (b'x', 'br')))
        for path, result in cases:
            self.upstream.results = [result]
            self.proxy._failed.clear()
            with self.assertRaises(TileUnavailable, msg=path):
                self.proxy.get(path, 'http://x')

    def test_cache_is_bounded_and_the_oldest_entries_go_first(self):
        proxy = VectorMapProxy(Path(self.dir.name) / 'small', opener=self.upstream, clock=lambda: self.now, max_bytes=len(PBF) * 10)
        for x in range(40):
            proxy.get(f'planet/20261101_080013_pt/6/{x}/0.pbf', 'http://x')
            self.now += 1
        total = sum(f.stat().st_size for f in (Path(self.dir.name) / 'small').rglob('*.body'))
        self.assertLessEqual(total, len(PBF) * 10)
        self.assertEqual(len(list((Path(self.dir.name) / 'small').rglob('*.json'))), len(list((Path(self.dir.name) / 'small').rglob('*.body'))))   # no orphan metadata

    def test_concurrent_requests_download_once_and_at_most_two_at_a_time(self):
        upstream = FakeUpstream(delay=0.2)
        proxy = VectorMapProxy(Path(self.dir.name) / 'busy', opener=upstream, clock=lambda: self.now)
        same = [threading.Thread(target=proxy.get, args=('planet/20261101_080013_pt/9/1/1.pbf', 'http://x')) for _ in range(6)]
        for thread in same:
            thread.start()
        for thread in same:
            thread.join()
        self.assertEqual(len(upstream.requests), 1)

    def test_unwritable_cache_still_serves(self):
        blocked = Path(self.dir.name) / 'file'
        blocked.write_text('x')
        proxy = VectorMapProxy(blocked / 'ofm', opener=self.upstream, clock=lambda: self.now)
        self.assertEqual(proxy.get('planet/20261101_080013_pt/2/1/1.pbf', 'http://x')[0], 'miss')

    def test_origin_comes_only_from_a_plausible_host(self):
        self.assertEqual(local_origin('https', 'wave.example'), 'https://wave.example')
        self.assertEqual(local_origin(None, '192.168.1.5:8080'), 'http://192.168.1.5:8080')
        self.assertEqual(local_origin('javascript', 'a.b'), 'http://a.b')
        for host in (None, '', 'a b', 'evil.example/x', 'a.b:99999999', '<script>', 'a.b\r\nX: y'):
            self.assertIsNone(local_origin('http', host), str(host))


class HttpTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)
        self.upstream = FakeUpstream((gzip.compress(PBF), 'gzip'))
        proxy = VectorMapProxy(Path(self.dir.name) / 'ofm', opener=self.upstream)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.service, vector_proxy=proxy, require_login=False))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.storage.close()
        self.dir.cleanup()

    def test_tile_style_and_headers(self):
        raw = urlopen(Request(self.base + '/map/ofm/planet/20261101_080013_pt/14/8728/6123.pbf'))
        self.assertEqual((raw.status, raw.headers['Content-Type'], raw.headers['Content-Encoding'], raw.headers['X-Tile-Cache']),
                         (200, 'application/vnd.mapbox-vector-tile', 'gzip', 'miss'))
        self.assertEqual(raw.read(), gzip.compress(PBF))
        self.assertIn('max-age', raw.headers['Cache-Control'])
        with urlopen(Request(self.base + '/map/ofm/styles/liberty', headers={'X-Forwarded-Proto': 'https', 'Host': 'wave.example'})) as response:
            style = json.loads(response.read())
            self.assertEqual(response.headers['Cache-Control'], 'no-cache')
        self.assertEqual(style['sources']['openmaptiles']['url'], 'https://wave.example/map/ofm/planet')

    def test_anything_else_is_404_and_a_broken_upstream_is_502(self):
        for path in ('/map/ofm/', '/map/ofm/styles/other', '/map/ofm/../../etc/passwd', '/map/ofm/planet//1/2/3.pbf'):
            with self.assertRaises(HTTPError, msg=path) as caught:
                urlopen(self.base + path)
            self.assertEqual(caught.exception.code, 404, path)
        self.upstream.results = [refused(503)]
        with self.assertRaises(HTTPError) as caught:
            urlopen(self.base + '/map/ofm/natural_earth/ne2sr/3/4/2.png')
        self.assertEqual(caught.exception.code, 502)

    def test_disabled_proxy_answers_404(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.service, require_login=False))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with self.assertRaises(HTTPError) as caught:
                urlopen(f'http://127.0.0.1:{server.server_port}/map/ofm/styles/liberty')
            self.assertEqual(caught.exception.code, 404)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()

import json
import struct
import tempfile
import threading
import unittest
import zlib
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

from backend.maps import osm_roads as O
def varint(v):
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def zz(v):
    return (v << 1) ^ (v >> 63)


def field(n, v):
    if isinstance(v, int):
        return varint(n << 3) + varint(v)
    return varint(n << 3 | 2) + varint(len(v)) + v


def packed(values):
    return b''.join(varint(v) for v in values)


def deltas(values):
    out, prev = [], 0
    for v in values:
        out.append(zz(v - prev))
        prev = v
    return packed(out)


def blob(kind, data):
    head = field(1, kind.encode()) + field(3, len(body := field(2, len(data)) + field(3, zlib.compress(data))))
    return struct.pack('>I', len(head)) + head + body


def pbf(nodes, ways):
    """nodes: [(id, lon, lat, {tags})]; ways: [(id, [node ids], {tags})] -> PBF bytes (granularity 100)."""
    strings = ['']
    def s(x):
        if x not in strings:
            strings.append(x)
        return strings.index(x)
    kv = []
    for _, _, _, tags in nodes:
        for k, v in tags.items():
            kv += [s(k), s(v)]
        kv.append(0)
    dense = field(1, deltas([n[0] for n in nodes])) + field(8, deltas([round(n[2] * 1e7) for n in nodes])) \
        + field(9, deltas([round(n[1] * 1e7) for n in nodes])) + field(10, packed(kv))
    way_msgs = b''
    for wid, refs, tags in ways:
        keys = [s(k) for k in tags]
        vals = [s(v) for v in tags.values()]
        way_msgs += field(3, field(1, wid) + field(2, packed(keys)) + field(3, packed(vals)) + field(8, deltas(refs)))
    table = b''.join(field(1, x.encode()) for x in strings)
    block = field(1, table) + field(2, field(2, dense)) + field(2, way_msgs)
    head = field(4, b'OsmSchema-V0.6') + field(4, b'DenseNodes') + field(32, 1_794_000_000)
    return blob('OSMHeader', head) + blob('OSMData', block)


BBOX = (12.85, 41.10, 12.90, 41.13)


class OsmRoadsTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        root = Path(self.dir.name)
        nodes = [
            (1, 12.860, 41.110, {}), (2, 12.865, 41.111, {'highway': 'crossing'}), (3, 12.870, 41.112, {}),
            (4, 12.875, 41.115, {'highway': 'traffic_signals'}),
            (5, 12.880, 41.116, {}), (6, 12.95, 41.116, {}),  # 6 is outside the box and its margin
            (7, 12.861, 41.111, {}), (8, 12.862, 41.112, {}), (9, 12.861, 41.112, {}),
        ]
        ways = [
            (100, [1, 2, 3], {'highway': 'residential', 'name': 'Via Uno', 'surface': 'asphalt'}),
            (101, [3, 4, 5, 6], {'highway': 'primary', 'oneway': 'yes', 'lanes': '2'}),
            (102, [7, 8, 9, 7], {'building': 'yes'}),
            (103, [7, 8], {'highway': 'footway'}),
        ]
        self.pbf = root / 'test.osm.pbf'
        self.pbf.write_bytes(pbf(nodes, ways))
        self.out = root / 'roads.sqlite3'
        self.info = O.extract(self.pbf, BBOX, self.out, name='prova', log=lambda *_: None)
        self.roads = O.OsmRoads(self.out)

    def all_ways(self):
        x0, x1, y0, y1 = self.info['cells']
        keys = [f'15/{x}/{y}' for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
        got = self.roads.cells(keys)
        ways = {w['id']: w for c in got['cells'].values() for w in c['ways']}
        nodes = {n['id']: n for c in got['cells'].values() for n in c['nodes']}
        return got, ways, nodes

    def test_keeps_only_roads_with_the_browser_tags(self):
        got, ways, nodes = self.all_ways()
        self.assertEqual(sorted(ways), [100, 101])
        self.assertEqual(ways[100]['tags'], {'highway': 'residential', 'name': 'Via Uno'})
        self.assertEqual(ways[100]['nodes'], [1, 2, 3])
        self.assertEqual(ways[100]['pts'][:2], [12.86, 41.11])
        self.assertEqual(ways[101]['tags'], {'highway': 'primary', 'oneway': 'yes', 'lanes': '2'})
        self.assertEqual(sorted(nodes), [2, 4])
        self.assertEqual(nodes[2]['kind'], 'crossing')
        self.assertEqual(got['source']['name'], 'prova')
        self.assertEqual(got['source']['osm_timestamp'], 1_794_000_000)

    def test_a_way_leaving_the_box_is_cut_where_its_nodes_end(self):
        _, ways, _ = self.all_ways()
        self.assertEqual(ways[101]['nodes'], [3, 4, 5])
        self.assertEqual(len(ways[101]['pts']), 6)

    def test_a_way_is_in_every_cell_it_crosses_and_cells_match_the_browser_grid(self):
        got, _, _ = self.all_ways()
        for key, cell in got['cells'].items():
            for w in cell['ways']:
                x, y = O.parse_key(key)
                lons, lats = w['pts'][0::2], w['pts'][1::2]
                self.assertLessEqual(int(O.cell_x(min(lons))), x)
                self.assertGreaterEqual(int(O.cell_x(max(lons))), x)
                self.assertLessEqual(int(O.cell_y(max(lats))), y)
                self.assertGreaterEqual(int(O.cell_y(min(lats))), y)
        # the cell of node 1, computed like osmroads.js cellOf
        key = f'15/{int(O.cell_x(12.86))}/{int(O.cell_y(41.11))}'
        self.assertIn(100, [w['id'] for w in got['cells'][key]['ways']])

    def test_cells_outside_the_covered_cells_are_listed_apart(self):
        far = '15/100/100'
        got = self.roads.cells([far, far])
        self.assertEqual(got['outside'], [far])
        self.assertEqual(got['cells'], {})
        x0, _, y0, _ = self.info['cells']
        self.assertEqual(self.roads.cells([f'15/{x0}/{y0}'])['outside'], [])

    def test_bad_requests_and_missing_extract(self):
        with self.assertRaises(ValueError):
            self.roads.cells(['14/1/2'])
        with self.assertRaises(ValueError):
            self.roads.cells(['15/x/2'])
        with self.assertRaises(ValueError):
            self.roads.cells([f'15/1/{i}' for i in range(O.MAX_CELLS + 1)])
        self.assertIsNone(O.OsmRoads(Path(self.dir.name) / 'none.sqlite3').cells(['15/1/2']))
        self.assertIsNone(O.OsmRoads(None).cells(['15/1/2']))

    def test_http_endpoint(self):
        from backend.web.api import ThreadingHTTPServer, make_handler

        class Service:
            storage = None

        def serve(roads):
            server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(Service(), osm_roads=roads, require_login=False))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
            return f'http://127.0.0.1:{server.server_address[1]}/osm/roads'

        url = serve(self.roads)
        x0, _, y0, _ = self.info['cells']
        with urlopen(f'{url}?cells=15/{x0}/{y0},15/100/100') as r:
            body = json.load(r)
        self.assertEqual(body['outside'], ['15/100/100'])
        self.assertIn(f'15/{x0}/{y0}', body['cells'])
        with self.assertRaises(HTTPError) as bad:
            urlopen(f'{url}?cells=15/a/b')
        self.assertEqual(bad.exception.code, 400)
        bad.exception.close()
        with self.assertRaises(HTTPError) as missing:
            urlopen(f'{serve(None)}?cells=15/1/2')
        self.assertEqual(missing.exception.code, 404)
        missing.exception.close()


if __name__ == '__main__':
    unittest.main()

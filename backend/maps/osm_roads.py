"""OpenStreetMap roads for the 3D replay world (WI-130, ADR-0105).

`extract` reads an OSM PBF file (Geofabrik) with the standard library only and keeps, inside a box, the ways the 3D world draws, cut
into the zoom-15 cells the browser asks for (`gui/wave/src/osmroads.js`), in the browser's own compact format. The result is a small
SQLite file, read only by `OsmRoads`, which serves `/osm/roads`. The telemetry database is not involved.
Data (c) OpenStreetMap contributors, ODbL.
"""
from __future__ import annotations

import bisect
import json
import math
import os
import sqlite3
import struct
import time
import zlib
from array import array
from pathlib import Path

ZOOM = 15
N = 2 ** ZOOM
MAX_CELLS = 64
FORMAT = 1
# Kept identical to gui/wave/src/osmroads.js (HIGHWAYS, NODE_KINDS, TAGS).
HIGHWAYS = frozenset(('motorway trunk primary secondary tertiary unclassified residential living_street service road '
                      'motorway_link trunk_link primary_link secondary_link tertiary_link').split())
NODE_KINDS = frozenset('crossing traffic_signals mini_roundabout stop give_way'.split())
TAGS = ('highway', 'oneway', 'junction', 'lanes', 'lanes:forward', 'lanes:backward', 'width', 'bridge', 'tunnel', 'layer',
        'service', 'sidewalk', 'name', 'ref', 'access', 'area', 'covered')
MARGIN_DEG = 0.02  # nodes kept around the box, so a road leaving a covered cell keeps its shape for ~1.5 km
MAX_BLOB = 64 * 1024 * 1024


def cell_x(lon: float) -> float:
    return (lon + 180) / 360 * N


def cell_y(lat: float) -> float:
    return (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * N


def parse_key(key: str) -> tuple[int, int]:
    parts = key.split('/')
    if len(parts) != 3 or parts[0] != str(ZOOM) or not all(p.isdigit() for p in parts[1:]):
        raise ValueError(f'invalid cell {key[:40]!r}: expected {ZOOM}/x/y')
    x, y = int(parts[1]), int(parts[2])
    if x >= N or y >= N:
        raise ValueError(f'invalid cell {key[:40]!r}: out of range')
    return x, y


# --- protobuf wire format (only what PBF needs) ---

def _varint(b: bytes, i: int) -> tuple[int, int]:
    v = shift = 0
    while True:
        x = b[i]
        i += 1
        v |= (x & 0x7F) << shift
        if x < 0x80:
            return v, i
        shift += 7


def _fields(b: bytes):
    """(field number, value): int for varints, bytes for length-delimited; fixed-size fields are skipped."""
    i, n = 0, len(b)
    while i < n:
        key, i = _varint(b, i)
        wire = key & 7
        if wire == 0:
            v, i = _varint(b, i)
        elif wire == 2:
            size, i = _varint(b, i)
            v, i = b[i:i + size], i + size
        elif wire == 1:
            i += 8
            continue
        elif wire == 5:
            i += 4
            continue
        else:
            raise ValueError(f'unsupported protobuf wire type {wire}')
        yield key >> 3, v


def _packed(b: bytes) -> list[int]:
    out, i, n = [], 0, len(b)
    append = out.append
    while i < n:
        x = b[i]
        i += 1
        if x < 0x80:
            append(x)
            continue
        v, shift = x & 0x7F, 7
        while True:
            x = b[i]
            i += 1
            v |= (x & 0x7F) << shift
            if x < 0x80:
                break
            shift += 7
        append(v)
    return out


def _signed_deltas(b: bytes) -> list[int]:
    """Packed sint64 deltas (zigzag) as absolute values."""
    out, acc = _packed(b), 0
    for k, v in enumerate(out):
        acc += (v >> 1) ^ -(v & 1)
        out[k] = acc
    return out


def _zigzag(v: int) -> int:
    return (v >> 1) ^ -(v & 1)


def blocks(path: str | os.PathLike):
    """(type, data) of each block of a PBF file, inflated."""
    with open(path, 'rb') as f:
        while True:
            head = f.read(4)
            if not head:
                return
            if len(head) < 4:
                raise ValueError('truncated PBF file')
            (size,) = struct.unpack('>I', head)
            if size > 64 * 1024:
                raise ValueError('PBF blob header too large')
            kind, datasize = None, 0
            for field, v in _fields(f.read(size)):
                if field == 1:
                    kind = v.decode()
                elif field == 3:
                    datasize = v
            if not 0 < datasize <= MAX_BLOB:
                raise ValueError('PBF blob size out of range')
            raw = zipped = None
            for field, v in _fields(f.read(datasize)):
                if field == 1:
                    raw = v
                elif field == 3:
                    zipped = v
                elif field in (4, 6, 7):
                    raise ValueError('PBF compression not supported (only zlib)')
            yield kind, raw if raw is not None else zlib.decompress(zipped)


def header(data: bytes) -> dict:
    out = {'required': [], 'timestamp': None}
    for field, v in _fields(data):
        if field == 4:
            out['required'].append(v.decode())
        elif field == 32:
            out['timestamp'] = v
    return out


class _Block:
    def __init__(self, data: bytes):
        self.strings, self.groups = [], []
        self.granularity, self.lat_offset, self.lon_offset = 100, 0, 0
        for field, v in _fields(data):
            if field == 1:
                self.strings = [s for f, s in _fields(v) if f == 1]
            elif field == 2:
                self.groups.append(v)
            elif field == 17:
                self.granularity = v
            elif field == 19:  # int64, not zigzag
                self.lat_offset = v - (1 << 64) if v >= 1 << 63 else v
            elif field == 20:
                self.lon_offset = v - (1 << 64) if v >= 1 << 63 else v
        self.index = {s: k for k, s in enumerate(self.strings)}

    def to_e7(self, raw: int, offset: int) -> int:
        return (offset + self.granularity * raw) // 100


def _box_e7(bbox, margin=0.0):
    w, s, e, n = bbox
    return (round((w - margin) * 1e7), round((s - margin) * 1e7), round((e + margin) * 1e7), round((n + margin) * 1e7))


def _nodes(block: _Block, box, ids, lats, lons, features):
    """Nodes of a block inside the box (lat/lon in 1e-7 degrees); traffic features among them."""
    w, s, e, n = box
    hw = block.index.get(b'highway')
    kinds = {block.index[k.encode()] for k in NODE_KINDS if k.encode() in block.index}
    for group in block.groups:
        for field, v in _fields(group):
            if field == 2:  # DenseNodes
                did = dlat = dlon = kv = b''
                for f2, v2 in _fields(v):
                    if f2 == 1: did = v2
                    elif f2 == 8: dlat = v2
                    elif f2 == 9: dlon = v2
                    elif f2 == 10: kv = v2
                node_ids, node_lats, node_lons = _signed_deltas(did), _signed_deltas(dlat), _signed_deltas(dlon)
                tags = _packed(kv) if kv and hw is not None and kinds else None
                t = 0
                for k, nid in enumerate(node_ids):
                    lat, lon = block.to_e7(node_lats[k], block.lat_offset), block.to_e7(node_lons[k], block.lon_offset)
                    inside = s <= lat <= n and w <= lon <= e
                    if inside:
                        ids.append(nid); lats.append(lat); lons.append(lon)
                    if tags is not None:
                        while t < len(tags) and tags[t] != 0:
                            if inside and tags[t] == hw and tags[t + 1] in kinds:
                                features[nid] = block.strings[tags[t + 1]].decode()
                            t += 2
                        t += 1
            elif field == 1:  # plain Node
                nid = lat = lon = 0
                keys = vals = []
                for f2, v2 in _fields(v):
                    if f2 == 1: nid = _zigzag(v2)
                    elif f2 == 2: keys = _packed(v2)
                    elif f2 == 3: vals = _packed(v2)
                    elif f2 == 8: lat = block.to_e7(_zigzag(v2), block.lat_offset)
                    elif f2 == 9: lon = block.to_e7(_zigzag(v2), block.lon_offset)
                if s <= lat <= n and w <= lon <= e:
                    ids.append(nid); lats.append(lat); lons.append(lon)
                    for a, b in zip(keys, vals):
                        if a == hw and b in kinds:
                            features[nid] = block.strings[b].decode()


def _ways(block: _Block):
    """Road ways of a block: (id, node ids, tags)."""
    hw = block.index.get(b'highway')
    if hw is None:
        return
    roads = {block.index[k.encode()] for k in HIGHWAYS if k.encode() in block.index}
    for group in block.groups:
        for field, v in _fields(group):
            if field != 3:
                continue
            wid, keys, vals, refs = 0, b'', b'', b''
            for f2, v2 in _fields(v):
                if f2 == 1: wid = v2
                elif f2 == 2: keys = v2
                elif f2 == 3: vals = v2
                elif f2 == 8: refs = v2
            if not keys:
                continue
            ks, vs = _packed(keys), _packed(vals)
            pairs = dict(zip(ks, vs))
            if pairs.get(hw) not in roads:
                continue
            tags = {}
            for a, b in zip(ks, vs):
                name = block.strings[a].decode()
                if name in TAGS:
                    tags[name] = block.strings[b].decode()
            yield wid, _signed_deltas(refs), tags


def covered_range(bbox) -> tuple[int, int, int, int]:
    """Cells wholly inside the box: x0, x1, y0, y1 (inclusive)."""
    w, s, e, n = bbox
    x0, x1 = math.ceil(cell_x(w) - 1e-9), math.floor(cell_x(e) + 1e-9) - 1
    y0, y1 = math.ceil(cell_y(n) - 1e-9), math.floor(cell_y(s) + 1e-9) - 1
    if x0 > x1 or y0 > y1:
        raise ValueError('box smaller than one zoom-15 cell')
    return x0, x1, y0, y1


def extract(pbf: str | os.PathLike, bbox, out: str | os.PathLike, *, name: str = '', log=print) -> dict:
    """Builds the road cells of `bbox` (west, south, east, north) from a PBF file into the SQLite file `out` (replaced atomically)."""
    started = time.monotonic()
    x0, x1, y0, y1 = covered_range(bbox)
    box = _box_e7(bbox, MARGIN_DEG)
    ids, lats, lons, features = array('q'), array('i'), array('i'), {}
    meta, kinds = None, []
    for kind, data in blocks(pbf):  # pass 1: nodes
        if kind == 'OSMHeader':
            meta = header(data)
            missing = set(meta['required']) - {'OsmSchema-V0.6', 'DenseNodes'}
            if missing:
                raise ValueError(f'PBF features not supported: {sorted(missing)}')
        elif kind == 'OSMData':
            _nodes(_Block(data), box, ids, lats, lons, features)
    log(f'nodes in the box: {len(ids)} ({time.monotonic() - started:.0f} s)')
    if any(ids[k] > ids[k + 1] for k in range(len(ids) - 1)):
        order = sorted(range(len(ids)), key=ids.__getitem__)
        ids, lats, lons = array('q', (ids[k] for k in order)), array('i', (lats[k] for k in order)), array('i', (lons[k] for k in order))

    def where(nid):
        k = bisect.bisect_left(ids, nid)
        return k if k < len(ids) and ids[k] == nid else -1

    cells: dict[tuple[int, int], dict] = {}
    used: set[int] = set()
    count = 0
    for kind, data in blocks(pbf):  # pass 2: ways
        if kind != 'OSMData':
            continue
        for wid, refs, tags in _ways(_Block(data)):
            at = [where(r) for r in refs]
            best, start = (0, 0), None  # longest run of nodes inside the box
            for k, p in enumerate(at + [-1]):
                if p >= 0 and start is None:
                    start = k
                elif p < 0 and start is not None:
                    if k - start > best[1] - best[0]:
                        best = (start, k)
                    start = None
            if best[1] - best[0] < 2:
                continue
            nodes, pos = refs[best[0]:best[1]], at[best[0]:best[1]]
            xs = [lons[p] / 1e7 for p in pos]
            ys = [lats[p] / 1e7 for p in pos]
            cx0, cx1 = max(x0, int(cell_x(min(xs)))), min(x1, int(cell_x(max(xs))))
            cy0, cy1 = max(y0, int(cell_y(max(ys)))), min(y1, int(cell_y(min(ys))))
            if cx0 > cx1 or cy0 > cy1:
                continue
            pts = []
            for a, b in zip(xs, ys):
                pts += (a, b)
            way = {'id': wid, 'nodes': nodes, 'pts': pts, 'tags': tags}
            for cx in range(cx0, cx1 + 1):
                for cy in range(cy0, cy1 + 1):
                    cells.setdefault((cx, cy), {'ways': [], 'nodes': []})['ways'].append(way)
            used.update(nodes)
            count += 1
    for nid, kind in features.items():
        if nid not in used:
            continue
        p = where(nid)
        lon, lat = lons[p] / 1e7, lats[p] / 1e7
        cx, cy = int(cell_x(lon)), int(cell_y(lat))
        if x0 <= cx <= x1 and y0 <= cy <= y1:
            cells.setdefault((cx, cy), {'ways': [], 'nodes': []})['nodes'].append({'id': nid, 'lon': lon, 'lat': lat, 'kind': kind})
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + '.tmp')
    tmp.unlink(missing_ok=True)
    info = {'format': FORMAT, 'zoom': ZOOM, 'name': name, 'bbox': list(bbox), 'cells': [x0, x1, y0, y1],
            'source': Path(pbf).name, 'osm_timestamp': (meta or {}).get('timestamp'), 'built_at': int(time.time()),
            'ways': count, 'stored_cells': len(cells)}
    db = sqlite3.connect(tmp)
    try:
        with db:
            db.execute('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
            db.execute('CREATE TABLE cells (key TEXT PRIMARY KEY, data BLOB NOT NULL)')
            db.executemany('INSERT INTO meta VALUES (?, ?)', [(k, json.dumps(v)) for k, v in info.items()])
            for (cx, cy), cell in sorted(cells.items()):
                cell['ways'].sort(key=lambda w: w['id'])
                cell['nodes'].sort(key=lambda n: n['id'])
                db.execute('INSERT INTO cells VALUES (?, ?)', (f'{ZOOM}/{cx}/{cy}', zlib.compress(json.dumps(cell, separators=(',', ':')).encode(), 6)))
    finally:
        db.close()
    os.replace(tmp, out)
    log(f'{count} ways in {len(cells)} cells -> {out} ({time.monotonic() - started:.0f} s)')
    return info


class OsmRoads:
    """Read-only access to the cells built by `extract`. Missing file = not available (the browser falls back to Overpass)."""

    def __init__(self, path: str | os.PathLike | None):
        self.path = Path(path) if path else None
        self._meta = None
        self._stamp = None

    def _connect(self):
        return sqlite3.connect(self.path.resolve().as_uri() + '?mode=ro', uri=True)

    def meta(self) -> dict | None:
        if self.path is None or not self.path.is_file():
            return None
        stamp = self.path.stat().st_mtime_ns
        if self._meta is None or stamp != self._stamp:
            db = self._connect()
            try:
                self._meta = {k: json.loads(v) for k, v in db.execute('SELECT key, value FROM meta')}
            finally:
                db.close()
            self._stamp = stamp
        return self._meta

    def cells(self, keys: list[str]) -> dict | None:
        """{"source", "cells": {key: {ways, nodes}}, "outside": [keys not covered]} or None when no extract is installed."""
        if len(keys) > MAX_CELLS:
            raise ValueError(f'at most {MAX_CELLS} cells per request')
        wanted = list(dict.fromkeys(keys))
        parsed = [parse_key(k) for k in wanted]
        meta = self.meta()
        if meta is None:
            return None
        x0, x1, y0, y1 = meta['cells']
        inside = [k for k, (x, y) in zip(wanted, parsed) if x0 <= x <= x1 and y0 <= y <= y1]
        out = {k: {'ways': [], 'nodes': []} for k in inside}
        if inside:
            db = self._connect()
            try:
                marks = ','.join('?' * len(inside))
                for key, data in db.execute(f'SELECT key, data FROM cells WHERE key IN ({marks})', inside):
                    out[key] = json.loads(zlib.decompress(data))
            finally:
                db.close()
        source = {k: meta.get(k) for k in ('name', 'bbox', 'source', 'osm_timestamp', 'built_at')}
        return {'source': source, 'cells': out, 'outside': [k for k in wanted if k not in out]}

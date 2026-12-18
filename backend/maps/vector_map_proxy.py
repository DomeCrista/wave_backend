"""Same-origin proxy with a bounded disk cache for the OpenFreeMap vector map: style, tiles, fonts, sprites (ADR-0122).

The browser asks this backend instead of tiles.openfreemap.org: the maps keep working when the phone has a weak
connection (a visited area is served from the cache), and the coordinates of the drive stay between the browser and
the backend. Only paths of the known shapes below are ever requested (no user-supplied URL), the upstream host is
fixed, at most two downloads run at once, an upstream error is not retried for five minutes, and the cache is bounded.
"""
import hashlib
import json
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path

from backend.maps.tile_proxy import TileUnavailable, user_agent

log = logging.getLogger(__name__)

UPSTREAM = 'https://tiles.openfreemap.org'
DAY_S = 86400
NEGATIVE_S = 300
MAX_BYTES = 300 * 1024 * 1024
MAX_BODY = {'style': 1 << 20, 'tilejson': 1 << 20, 'tile': 2 << 20, 'raster': 1 << 20, 'sprite': 1 << 20, 'font': 1 << 20}
UPSTREAM_SLOTS = 2
TIMEOUT_S = 15
FONT_STACK = r'(?:[A-Za-z0-9_+,.-]|%[0-9A-Fa-f]{2}){1,160}'
# (kind, path shape, how long a cached copy is fresh, content type served)
ROUTES = (
    ('style', re.compile(r'styles/liberty'), DAY_S, 'application/json'),
    ('tilejson', re.compile(r'planet'), DAY_S, 'application/json'),
    ('tile', re.compile(r'planet/[0-9A-Za-z_]{1,40}/[0-9]{1,2}/[0-9]{1,8}/[0-9]{1,8}\.pbf'), 30 * DAY_S, 'application/vnd.mapbox-vector-tile'),
    ('raster', re.compile(r'natural_earth/ne2sr/[0-9]{1,2}/[0-9]{1,8}/[0-9]{1,8}\.png'), 30 * DAY_S, 'image/png'),
    ('sprite', re.compile(r'sprites/ofm_[0-9a-f]{1,12}/ofm(?:@2x)?\.json'), 30 * DAY_S, 'application/json'),
    ('sprite', re.compile(r'sprites/ofm_[0-9a-f]{1,12}/ofm(?:@2x)?\.png'), 30 * DAY_S, 'image/png'),
    ('font', re.compile(r'fonts/' + FONT_STACK + r'/[0-9]{1,5}-[0-9]{1,5}\.pbf'), 30 * DAY_S, 'application/x-protobuf'),
)
REWRITTEN = {'style', 'tilejson'}   # carry absolute URLs of the upstream host: they are pointed at this backend
HOST = re.compile(r'[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?')


def classify(path):
    """(kind, fresh seconds, content type) of an allowed path; ValueError for anything else."""
    if not isinstance(path, str) or '..' in path or '//' in path or len(path) > 300:
        raise ValueError('path not allowed')
    for kind, pattern, fresh, content_type in ROUTES:
        if pattern.fullmatch(path):
            return kind, fresh, content_type
    raise ValueError('path not allowed')


def local_origin(scheme, host):
    """`http(s)://host` of the request, for the URLs inside the style; None when the header is not a plausible host."""
    return f'{scheme if scheme in ("http", "https") else "http"}://{host}' if isinstance(host, str) and HOST.fullmatch(host) else None


class VectorMapProxy:
    def __init__(self, cache_dir, *, contact='', base_url=UPSTREAM, max_bytes=MAX_BYTES, opener=None, clock=time.time):
        self.cache_dir = Path(cache_dir)
        self.user_agent = user_agent(contact)
        self.base_url, self.max_bytes = base_url.rstrip('/'), max_bytes
        self._open = opener or urllib.request.urlopen
        self._clock = clock
        self._mutex = threading.Lock()
        self._locks = {}
        self._failed = {}
        self._slots = threading.Semaphore(UPSTREAM_SLOTS)
        self._size = None

    # ---- request ------------------------------------------------------------------
    def get(self, path, origin):
        """Returns (state, content type, content encoding or None, body); state is 'hit', 'miss' or 'stale'.

        Raises ValueError (path not allowed) or TileUnavailable (upstream failed and nothing is cached)."""
        kind, fresh, content_type = classify(path)
        key = hashlib.sha256(path.encode()).hexdigest()
        cached = self._read(key)
        state, entry = None, None
        if cached and self._clock() - cached[2] <= fresh:
            state, entry = 'hit', cached
        else:
            with self._lock_for(key):
                cached = self._read(key)
                if cached and self._clock() - cached[2] <= fresh:
                    state, entry = 'hit', cached
                elif self._failed.get(key, 0) > self._clock():
                    state, entry = self._fallback(cached, 'recently refused by upstream')
                else:
                    try:
                        body, encoding = self._download(path, kind)
                    except TileUnavailable as exc:
                        self._failed[key] = self._clock() + NEGATIVE_S
                        state, entry = self._fallback(cached, str(exc))
                    else:
                        self._failed.pop(key, None)
                        self._write(key, body, encoding)
                        state, entry = 'miss', (body, encoding, self._clock())
        body, encoding = entry[0], entry[1]
        if kind in REWRITTEN and origin:
            body = body.replace(UPSTREAM.encode(), f'{origin}/map/ofm'.encode())
        return state, content_type, encoding, body

    @staticmethod
    def _fallback(cached, reason):
        if cached:
            return 'stale', cached   # an old copy is better than a hole in the map
        raise TileUnavailable(reason)

    def _lock_for(self, key):
        with self._mutex:
            lock = self._locks.setdefault(key, threading.Lock())
            if len(self._locks) > 512:
                for k in [k for k, v in self._locks.items() if not v.locked() and k != key]:
                    del self._locks[k]
            return lock

    # ---- upstream -------------------------------------------------------------------
    def _download(self, path, kind):
        request = urllib.request.Request(f'{self.base_url}/{path}', headers={'User-Agent': self.user_agent, 'Accept-Encoding': 'gzip'})
        limit = MAX_BODY[kind]
        with self._slots:
            try:
                with self._open(request, timeout=TIMEOUT_S) as response:
                    body = response.read(limit + 1)
                    encoding = (getattr(response, 'headers', None) or {}).get('Content-Encoding')
            except urllib.error.HTTPError as exc:
                raise TileUnavailable(f'upstream HTTP {exc.code}') from None
            except (urllib.error.URLError, OSError) as exc:
                raise TileUnavailable(f'upstream unreachable ({type(exc).__name__})') from None
        if encoding not in (None, '', 'identity', 'gzip'):
            raise TileUnavailable('upstream used an unsupported encoding')
        encoding = 'gzip' if encoding == 'gzip' else None
        if not body or len(body) > limit:
            raise TileUnavailable('upstream answer empty or too large')
        if kind in REWRITTEN:
            # The style and the TileJSON are stored as plain text: their addresses are rewritten for the asker.
            try:
                if encoding == 'gzip':
                    body, encoding = zlib.decompressobj(16 + zlib.MAX_WBITS).decompress(body, limit + 1), None
                if not body or len(body) > limit:
                    raise ValueError('empty or too large')
                json.loads(body)
            except (ValueError, zlib.error):
                raise TileUnavailable('upstream did not return JSON') from None
        return body, encoding

    # ---- cache ----------------------------------------------------------------------
    def _paths(self, key):
        folder = self.cache_dir / key[:2]
        return folder / f'{key}.body', folder / f'{key}.json'

    def _read(self, key):
        body_path, meta_path = self._paths(key)
        try:
            meta = json.loads(meta_path.read_text())
            return body_path.read_bytes(), meta.get('encoding'), body_path.stat().st_mtime
        except (OSError, ValueError):
            return None

    def _write(self, key, body, encoding):
        body_path, meta_path = self._paths(key)
        try:
            body_path.parent.mkdir(parents=True, exist_ok=True)
            suffix = f'.{threading.get_ident()}.tmp'
            temp_meta = meta_path.with_suffix(suffix)
            temp_meta.write_text(json.dumps({'encoding': encoding}))
            os.replace(temp_meta, meta_path)
            temp = body_path.with_suffix(suffix)
            temp.write_bytes(body)
            os.replace(temp, body_path)
        except OSError:
            log.warning('vector map cache is not writable: %s', self.cache_dir)
            return
        with self._mutex:
            if self._size is None:
                self._size = sum(f.stat().st_size for f in self.cache_dir.rglob('*.body'))
            else:
                self._size += len(body)
            over = self._size > self.max_bytes
        if over:
            self.prune()

    def prune(self):
        """Delete the oldest entries until the cache is back under 80 % of the limit."""
        files = []
        for entry in self.cache_dir.rglob('*.body'):
            try:
                stat = entry.stat()
                files.append((stat.st_mtime, stat.st_size, entry))
            except OSError:
                continue
        total = sum(size for _, size, _ in files)
        for _, size, entry in sorted(files):
            if total <= self.max_bytes * 0.8:
                break
            try:
                entry.unlink()
                entry.with_suffix('.json').unlink(missing_ok=True)
                total -= size
            except OSError:
                continue
        with self._mutex:
            self._size = total
        return total

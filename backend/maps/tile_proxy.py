"""Same-origin OpenStreetMap raster tile proxy with a bounded disk cache (WI-134, ADR-0108).

The browser asks this backend for tiles instead of tile.openstreetmap.org. The backend is then the single,
identified client the OSM tile usage policy asks for: valid User-Agent, a long-lived cache, at most two
simultaneous downloads, no hammering after errors. Only tiles computed from validated integers are ever
requested (no user-supplied URL), and the cache directory is bounded.
"""
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

log = logging.getLogger(__name__)

UPSTREAM = 'https://tile.openstreetmap.org'
MAX_ZOOM = 19
FRESH_S = 14 * 86400        # the policy asks to honour cache headers (at least 7 days)
NEGATIVE_S = 300            # after an upstream error the tile is not asked again for 5 minutes
MAX_BYTES = 300 * 1024 * 1024
MAX_TILE_BYTES = 512 * 1024
UPSTREAM_SLOTS = 2          # the policy allows at most two download connections
TIMEOUT_S = 10
PNG = b'\x89PNG\r\n\x1a\n'
APP = 'WaveCarTelemetry/1.0'


class TileUnavailable(Exception):
    """Upstream refused or failed and no cached copy exists."""


def user_agent(contact=''):
    """Identifies the application; an optional contact (WAVECAR_TILE_CONTACT) is appended when the owner sets one."""
    detail = 'personal vehicle telemetry, tile cache' + (f'; {contact.strip()}' if contact and contact.strip() else '')
    return f'{APP} ({detail})'


class TileProxy:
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
        self._size = None  # bytes in cache, measured once on the first write

    # ---- request ---------------------------------------------------------------
    @staticmethod
    def validate(z, x, y):
        if not all(isinstance(v, int) and not isinstance(v, bool) for v in (z, x, y)):
            raise ValueError('tile coordinates must be integers')
        if not 0 <= z <= MAX_ZOOM:
            raise ValueError(f'zoom must be 0..{MAX_ZOOM}')
        if not (0 <= x < 2 ** z and 0 <= y < 2 ** z):
            raise ValueError('tile outside the world')

    def _path(self, z, x, y):
        return self.cache_dir / str(z) / str(x) / f'{y}.png'

    def get(self, z, x, y):
        """Returns (state, png bytes); state is 'hit', 'miss' or 'stale'. Raises ValueError or TileUnavailable."""
        self.validate(z, x, y)
        path, key = self._path(z, x, y), (z, x, y)
        cached = self._read(path)
        if cached and self._clock() - cached[1] <= FRESH_S:
            return 'hit', cached[0]
        with self._lock_for(key):
            cached = self._read(path)  # another request may have filled it while this one waited
            if cached and self._clock() - cached[1] <= FRESH_S:
                return 'hit', cached[0]
            if self._failed.get(key, 0) > self._clock():
                return self._fallback(cached, 'recently refused by upstream')
            try:
                body = self._download(z, x, y)
            except TileUnavailable as exc:
                self._failed[key] = self._clock() + NEGATIVE_S
                return self._fallback(cached, str(exc))
            self._failed.pop(key, None)
            self._write(path, body)
            return 'miss', body

    @staticmethod
    def _fallback(cached, reason):
        if cached:
            return 'stale', cached[0]  # an old tile is better than a hole in the map
        raise TileUnavailable(reason)

    def _lock_for(self, key):
        with self._mutex:
            lock = self._locks.setdefault(key, threading.Lock())
            if len(self._locks) > 512:  # bounded: forget idle locks
                for k in [k for k, v in self._locks.items() if not v.locked() and k != key]:
                    del self._locks[k]
            return lock

    # ---- upstream ---------------------------------------------------------------
    def _download(self, z, x, y):
        request = urllib.request.Request(f'{self.base_url}/{z}/{x}/{y}.png', headers={
            'User-Agent': self.user_agent, 'Accept': 'image/png,image/*;q=0.8'})
        with self._slots:
            try:
                with self._open(request, timeout=TIMEOUT_S) as response:
                    body = response.read(MAX_TILE_BYTES + 1)
            except urllib.error.HTTPError as exc:
                raise TileUnavailable(f'upstream HTTP {exc.code}') from None
            except (urllib.error.URLError, OSError) as exc:
                raise TileUnavailable(f'upstream unreachable ({type(exc).__name__})') from None
        if len(body) > MAX_TILE_BYTES or not body.startswith(PNG):
            raise TileUnavailable('upstream did not return a PNG tile')
        return body

    # ---- cache --------------------------------------------------------------------
    @staticmethod
    def _read(path):
        try:
            stat = path.stat()
            return path.read_bytes(), stat.st_mtime
        except OSError:
            return None

    def _write(self, path, body):
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            temp = path.with_suffix(f'.{threading.get_ident()}.tmp')
            temp.write_bytes(body)
            os.replace(temp, path)
        except OSError:
            log.warning('tile cache is not writable: %s', self.cache_dir)  # tiles are still served, just not kept
            return
        with self._mutex:
            if self._size is None:
                self._size = sum(f.stat().st_size for f in self.cache_dir.rglob('*.png'))
            else:
                self._size += len(body)
            over = self._size > self.max_bytes
        if over:
            self.prune()

    def prune(self):
        """Delete the oldest tiles until the cache is back under 80 % of the limit."""
        files = []
        for entry in self.cache_dir.rglob('*.png'):
            try:
                stat = entry.stat()
                files.append((stat.st_mtime, stat.st_size, entry))
            except OSError:
                continue
        total = sum(size for _, size, _ in files)
        target = self.max_bytes * 0.8
        for _, size, entry in sorted(files):
            if total <= target:
                break
            try:
                entry.unlink()
                total -= size
            except OSError:
                continue
        with self._mutex:
            self._size = total
        return total

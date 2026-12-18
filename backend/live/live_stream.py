"""Notifica in-process "dispositivo aggiornato" per lo stream SSE Live (WI-124)."""
import threading
import time

MAX_LIVE_STREAMS = 8
MIN_SNAPSHOT_INTERVAL_S = 0.25
HEARTBEAT_S = 2.0
HEALTH_INTERVAL_S = 10.0


class LiveBus:
    def __init__(self, max_streams: int = MAX_LIVE_STREAMS):
        self._cond = threading.Condition()
        self._versions: dict[str, int] = {}
        self._published: dict[str, float] = {}  # monotonic dell'ultimo publish, per misurare il ritardo fino all'invio
        self._streams = 0
        self._max_streams = max_streams
        self._closed = False

    def publish(self, device_id: str) -> None:
        with self._cond:
            self._versions[device_id] = self._versions.get(device_id, 0) + 1
            self._published[device_id] = time.monotonic()
            self._cond.notify_all()

    def version(self, device_id: str) -> int:
        with self._cond:
            return self._versions.get(device_id, 0)

    def published_at(self, device_id: str) -> float | None:
        with self._cond:
            return self._published.get(device_id)

    def wait(self, device_id: str, seen: int, timeout: float) -> int:
        """Attende una versione diversa da `seen`; ritorna l'ultima nota (invariata al timeout)."""
        deadline = time.monotonic() + timeout
        with self._cond:
            while not self._closed and self._versions.get(device_id, 0) == seen:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                self._cond.wait(remaining)
            return self._versions.get(device_id, 0)

    @property
    def closed(self) -> bool:
        return self._closed

    def acquire_stream(self) -> bool:
        with self._cond:
            if self._closed or self._streams >= self._max_streams:
                return False
            self._streams += 1
            return True

    def release_stream(self) -> None:
        with self._cond:
            self._streams = max(0, self._streams - 1)

    def close(self) -> None:
        with self._cond:
            self._closed = True
            self._cond.notify_all()

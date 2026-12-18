import http.client
import json
import socket
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

from backend.web.api import ThreadingHTTPServer, make_handler
from backend.live.live_stream import LiveBus
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from test_backend_api import current_v3_payload


def read_events(response, count, timeout=6):
    """Legge `count` eventi SSE (event, data) dalla risposta."""
    events, event, deadline = [], None, time.monotonic() + timeout
    while len(events) < count and time.monotonic() < deadline:
        line = response.fp.readline().decode("utf-8").rstrip("\n")
        if line.startswith("event: "):
            event = line[7:]
        elif line.startswith("data: "):
            events.append((event, json.loads(line[6:])))
    return events


class LiveBusTest(unittest.TestCase):
    def test_wait_returns_on_publish_and_close_releases_waiters(self):
        bus = LiveBus(max_streams=1)
        self.assertEqual(0, bus.wait("d", 0, 0.05))
        threading.Timer(0.05, bus.publish, ("d",)).start()
        self.assertEqual(1, bus.wait("d", 0, 2))
        self.assertTrue(bus.acquire_stream())
        self.assertFalse(bus.acquire_stream())
        bus.release_stream()
        threading.Timer(0.05, bus.close).start()
        started = time.monotonic()
        bus.wait("d", 1, 5)
        self.assertLess(time.monotonic() - started, 2)
        self.assertFalse(bus.acquire_stream())


class LiveStreamApiTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temporary.name) / "s.sqlite3")
        self.service = IngestionService(self.storage)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.service, require_login=False))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_port

    def tearDown(self):
        self.service.live_bus.close()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.storage.close()
        self.temporary.cleanup()

    def open_stream(self, device="trip-v3"):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=6)
        conn.request("GET", f"/devices/{device}/live/stream")
        return conn, conn.getresponse()

    def test_unknown_device_is_404_without_stream(self):
        with self.assertRaises(HTTPError) as caught:
            urlopen(f"http://127.0.0.1:{self.port}/devices/none/live/stream")
        self.assertEqual(404, caught.exception.code)

    def test_stream_pushes_snapshot_health_and_new_message(self):
        self.service.ingest_hex(current_v3_payload(0, 0))
        conn, response = self.open_stream()
        try:
            self.assertEqual(200, response.status)
            self.assertIn("text/event-stream", response.getheader("Content-Type"))
            first = read_events(response, 2)
            self.assertEqual({"health", "snapshot"}, {name for name, _ in first})
            snapshot = next(v for n, v in first if n == "snapshot")
            self.assertEqual(0, snapshot["sequence_number"])
            self.service.ingest_hex(current_v3_payload(1, 1000))
            started = time.monotonic()
            event, pushed = read_events(response, 1)[0]
            self.assertEqual("snapshot", event)
            self.assertEqual(1, pushed["sequence_number"])
            self.assertLess(time.monotonic() - started, 1.5)
        finally:
            conn.close()

    def test_stream_asks_for_a_quick_retry_and_measures_the_delay_to_the_browser(self):
        from backend.system import metrics
        delay = lambda: (metrics.LIVE_EMIT_DELAY._values.get(()) or [0, 0])[1]
        build = lambda: (metrics.LIVE_SNAPSHOT._values.get(()) or [0, 0])[1]
        self.service.ingest_hex(current_v3_payload(0, 0))
        delays, builds = delay(), build()
        conn, response = self.open_stream()
        try:
            self.assertEqual("retry: 1000", response.fp.readline().decode("utf-8").strip())
            read_events(response, 2)
            self.service.ingest_hex(current_v3_payload(1, 1000))
            self.assertEqual(1, read_events(response, 1)[0][1]["sequence_number"])
            self.assertGreaterEqual(build(), builds + 2)
            self.assertEqual(delays + 1, delay(), "only a changed snapshot counts the delay")
            self.assertIsNotNone(self.service.live_bus.published_at("trip-v3"))
        finally:
            conn.close()

    def test_stream_limit_returns_503_and_slot_is_released_on_disconnect(self):
        self.service.ingest_hex(current_v3_payload())
        self.service.live_bus._max_streams = 1
        raw = socket.create_connection(("127.0.0.1", self.port), timeout=6)
        raw.sendall(b"GET /devices/trip-v3/live/stream HTTP/1.1\r\nHost: x\r\n\r\n")
        self.assertIn(b"200", raw.recv(4096))
        with self.assertRaises(HTTPError) as caught:
            urlopen(f"http://127.0.0.1:{self.port}/devices/trip-v3/live/stream")
        self.assertEqual(503, caught.exception.code)
        caught.exception.close()
        raw.close()
        deadline = time.monotonic() + 8
        released = False
        while time.monotonic() < deadline and not released:
            released = self.service.live_bus.acquire_stream()
            if not released:
                time.sleep(0.2)
        self.assertTrue(released, "stream slot not released after client disconnect")

    def test_bus_close_ends_open_stream(self):
        self.service.ingest_hex(current_v3_payload())
        conn, response = self.open_stream()
        try:
            read_events(response, 1)
            self.service.live_bus.close()
            started = time.monotonic()
            response.fp.read()  # termina (EOF) invece di bloccarsi
            self.assertLess(time.monotonic() - started, 3)
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()

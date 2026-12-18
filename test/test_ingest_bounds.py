from pathlib import Path
import http.client
import json
import socket
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from backend.web.api import ThreadingHTTPServer, make_handler
from backend.core.config import HttpRequestLimits, MAX_INGEST_HEX_BYTES
from backend.ingest.decoder import decode_hex_envelope, validate_envelope
from backend.core.errors import IngestionError
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from test_backend_ingestion import raw_v3_envelope
from test_backend_mqtt import GOLDEN


class DecoderBoundsTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temporary.name) / "bounds.sqlite3")
        self.service = IngestionService(self.storage)

    def tearDown(self):
        self.storage.close()
        self.temporary.cleanup()

    def assert_invalid(self, envelope, code):
        with self.assertRaises(IngestionError) as caught:
            self.service.ingest_hex(envelope.SerializeToString().hex())
        self.assertEqual(code, caught.exception.code)
        self.assertEqual(0, self.storage.count("messages"))

    def test_preparse_size_and_payload_types(self):
        # Oversize is rejected before constructing any protobuf, including padding.
        with patch("backend.ingest.decoder.telemetry_pb2.TelemetryEnvelope") as proto:
            for payload in (b"0" * (MAX_INGEST_HEX_BYTES + 1),
                            " " * (MAX_INGEST_HEX_BYTES + 1),
                            "0" * (MAX_INGEST_HEX_BYTES + 1)):
                with self.subTest(type=type(payload)), self.assertRaises(IngestionError) as caught:
                    decode_hex_envelope(payload)
                self.assertEqual("payload_too_large", caught.exception.code)
            proto.assert_not_called()
        for payload in (None, 123, [], {}, bytearray(GOLDEN)):
            with self.subTest(payload=type(payload)), self.assertRaises(IngestionError) as caught:
                decode_hex_envelope(payload)
            self.assertEqual("invalid_payload_type", caught.exception.code)
        with self.assertRaises(IngestionError) as caught:
            validate_envelope({})
        self.assertEqual("invalid_envelope_type", caught.exception.code)

    def test_hex_ascii_whitespace_and_exact_cap(self):
        valid = GOLDEN.strip()
        padded = valid + b" " * (MAX_INGEST_HEX_BYTES - len(valid))
        _, raw = decode_hex_envelope(padded)
        self.assertEqual(bytes.fromhex(valid.decode()), raw)
        for payload in (b"ZZ", b"0", b"00 00", b"\xff\xff", "\u00a000\u00a0"):
            with self.subTest(payload=payload), self.assertRaises(IngestionError) as caught:
                decode_hex_envelope(payload)
            self.assertEqual("invalid_hex", caught.exception.code)

    def test_all_gps_floats_reject_nonfinite_even_without_fix(self):
        for flag in (False, True):
            for name in ("latitude", "longitude", "altitude_m", "speed_kmh", "course_deg", "pdop", "hdop", "vdop"):
                for value in (float("nan"), float("inf"), -float("inf")):
                    with self.subTest(fix=flag, field=name, value=value):
                        envelope = raw_v3_envelope()
                        envelope.gps.fix_valid = flag
                        envelope.gps.fix_mode = 2
                        setattr(envelope.gps, name, value)
                        self.assert_invalid(envelope, "invalid_gps")
        self.assertEqual(0, self.storage.count("measurements"))
        self.assertEqual(0, self.storage.count("dbc_measurements"))

    def test_gps_physical_bounds_and_fix_modes(self):
        for name, value in (("latitude", 91), ("longitude", -181), ("course_deg", 361),
                            ("speed_kmh", -1), ("pdop", -1), ("hdop", -1), ("vdop", -1)):
            with self.subTest(field=name):
                envelope = raw_v3_envelope()
                setattr(envelope.gps, name, value)
                self.assert_invalid(envelope, "invalid_gps")
        envelope = raw_v3_envelope()
        envelope.gps.fix_valid = True
        envelope.gps.fix_mode = 99
        self.assert_invalid(envelope, "invalid_gps")
        # Zero coordinates are legal numeric values; absence is the fix flag.
        envelope.gps.fix_mode = 2
        envelope.gps.latitude = -90
        envelope.gps.longitude = 180
        envelope.gps.altitude_m = -430
        envelope.gps.course_deg = 360
        self.assertEqual("accepted", self.service.ingest_hex(envelope.SerializeToString().hex())["status"])

    def test_timestamp_sqlite_domain_and_full_boot_id(self):
        envelope = raw_v3_envelope()
        envelope.uptime_ms = 1 << 63
        self.assert_invalid(envelope, "invalid_timestamp")
        envelope.uptime_ms = 0
        envelope.utc_valid = True
        envelope.utc_timestamp_ms = 1 << 63
        self.assert_invalid(envelope, "invalid_timestamp")
        envelope.utc_timestamp_ms = (1 << 63) - 1
        envelope.uptime_ms = (1 << 63) - 1
        envelope.boot_id = (1 << 64) - 1
        self.assertEqual("accepted", self.service.ingest_hex(envelope.SerializeToString().hex())["status"])
        self.assertEqual(str((1 << 64) - 1), self.storage.connection.execute(
            "SELECT boot_id FROM messages").fetchone()[0])

    def test_mqtt_uses_shared_cap_and_rejects_nonfinite_without_persistence(self):
        from backend.core.config import MqttConfiguration
        from backend.ingest.mqtt import MqttSubscriber
        from backend.ingest.mqtt_adapter import MqttIngestionAdapter
        from test_backend_mqtt import FakeClient, Message
        subscriber = MqttSubscriber(
            MqttConfiguration("example", 1883, Message.topic, "bounds"),
            MqttIngestionAdapter(self.service, Message.topic), lambda _: FakeClient(), log_mode="off")
        subscriber.start(network=False)
        try:
            self.assertEqual(MAX_INGEST_HEX_BYTES, subscriber.max_payload_bytes)
            message = Message()
            message.payload = b"0" * (MAX_INGEST_HEX_BYTES + 1)
            subscriber._on_message(None, None, message)
            self.assertEqual(1, subscriber.dropped_oversize)
            envelope = raw_v3_envelope()
            envelope.gps.speed_kmh = float("nan")
            message.payload = envelope.SerializeToString().hex().encode()
            subscriber._on_message(None, None, message)
            subscriber._queue.join()
            self.assertEqual(1, subscriber.rejected)
            self.assertEqual(0, self.storage.count("messages"))
            message.payload = GOLDEN.strip() + b" " * (MAX_INGEST_HEX_BYTES - len(GOLDEN.strip()))
            subscriber._on_message(None, None, message)
            subscriber._queue.join()
            self.assertEqual(1, subscriber.accepted)
        finally:
            self.assertTrue(subscriber.stop())

    def test_string_producer_bounds_and_unknown_enum(self):
        for name, value in (("device_id", "x" * 32), ("vehicle_id", "x" * 32),
                            ("firmware_version", "x" * 24), ("firmware_version", "\u00e8" * 12),
                            ("vehicle_id", "car\x00"), ("dbc_sha256", "f" * 65)):
            with self.subTest(field=name, value=value):
                envelope = raw_v3_envelope()
                setattr(envelope, name, value)
                self.assert_invalid(envelope, "invalid_string_field")
        envelope = raw_v3_envelope()
        envelope.dbc_sha256 = "z" * 64
        self.assert_invalid(envelope, "invalid_dbc_hash")
        envelope.dbc_sha256 = ""
        envelope.network_health.state = 99
        self.assert_invalid(envelope, "invalid_network_state")


class HttpBodyBoundsTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temporary.name) / "http.sqlite3")
        self.service = IngestionService(self.storage)
        self.limits = HttpRequestLimits(body_timeout_s=0.3, header_timeout_s=1)
        self.server = ThreadingHTTPServer(
            ("127.0.0.1", 0), make_handler(self.service, limits=self.limits, require_login=False))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.address = self.server.server_address

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.storage.close()
        self.temporary.cleanup()

    @staticmethod
    def response(sock):
        response = http.client.HTTPResponse(sock)
        response.begin()
        try:
            return response.status, json.loads(response.read())
        finally:
            response.close()

    def request(self, headers, body=b"", method="POST", path="/ingest", half_close=True):
        with socket.create_connection(self.address, timeout=2) as sock:
            sock.sendall(f"{method} {path} HTTP/1.1\r\nHost: localhost\r\n".encode() + headers + b"\r\n" + body)
            if half_close:
                sock.shutdown(socket.SHUT_WR)
            return self.response(sock)

    def test_invalid_or_ambiguous_content_length_never_reads_body(self):
        cases = ((b"", 411, "length_required"),
                 (b"Content-Length: -1\r\n", 400, "invalid_content_length"),
                 (b"Content-Length: abc\r\n", 400, "invalid_content_length"),
                 (b"Content-Length: +5\r\n", 400, "invalid_content_length"),
                 (b"Content-Length: 1.0\r\n", 400, "invalid_content_length"),
                 (b"Content-Length: 0\r\n", 400, "empty_body"),
                 (f"Content-Length: {MAX_INGEST_HEX_BYTES + 1}\r\n".encode(), 413, "payload_too_large"),
                 (b"Content-Length: " + b"9" * 5000 + b"\r\n", 413, "payload_too_large"),
                 (b"Content-Length: 2\r\nContent-Length: 2\r\n", 400, "invalid_content_length"),
                 (b"Transfer-Encoding: chunked\r\n", 400, "unsupported_transfer_encoding"),
                 (b"Content-Length: 2\r\nTransfer-Encoding: chunked\r\n", 400, "unsupported_transfer_encoding"))
        for headers, expected, code in cases:
            with self.subTest(headers=headers[:80]):
                status, result = self.request(headers, half_close=False)
                self.assertEqual(expected, status)
                self.assertEqual(code, result["error"])
        self.assertEqual(0, self.storage.count("messages"))

    def test_truncated_and_stalled_bodies(self):
        for method, path in (("POST", "/ingest"), ("PATCH", "/devices/x/trips/0?boot_id=1")):
            with self.subTest(method=method):
                status, result = self.request(b"Content-Length: 10\r\n", b"0", method, path)
                self.assertEqual((400, "truncated_body"), (status, result["error"]))
                start = time.monotonic()
                status, result = self.request(b"Content-Length: 10\r\n", b"0", method, path, half_close=False)
                self.assertEqual((408, "body_timeout"), (status, result["error"]))
                self.assertLess(time.monotonic() - start, 1)
        self.assertEqual(0, self.storage.count("messages"))

    def test_trickle_body_does_not_renew_total_deadline(self):
        with socket.create_connection(self.address, timeout=2) as sock:
            start = time.monotonic()
            sock.sendall(b"POST /ingest HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n")
            for _ in range(4):
                sock.sendall(b"0")
                time.sleep(0.06)
            status, result = self.response(sock)
            elapsed = time.monotonic() - start
        self.assertEqual((408, "body_timeout"), (status, result["error"]))
        self.assertLess(elapsed, 0.48)

    def test_nonfinite_gps_returns_structured_http_error(self):
        envelope = raw_v3_envelope()
        envelope.gps.altitude_m = float("inf")
        body = envelope.SerializeToString().hex().encode()
        status, response = self.request(f"Content-Length: {len(body)}\r\n".encode(), body)
        self.assertEqual((400, "invalid_gps"), (status, response["error"]))
        self.assertEqual(0, self.storage.count("messages"))

    def test_fragmented_valid_body_and_health_survive_errors(self):
        with socket.create_connection(self.address, timeout=2) as sock:
            sock.sendall(f"POST /ingest HTTP/1.1\r\nHost: localhost\r\nContent-Length: {len(GOLDEN)}\r\n\r\n".encode())
            for chunk in (GOLDEN[:20], GOLDEN[20:100], GOLDEN[100:]):
                sock.sendall(chunk)
                time.sleep(0.01)
            status, result = self.response(sock)
        self.assertEqual((202, "accepted"), (status, result["status"]))
        self.request(b"Content-Length: -1\r\n")
        connection = http.client.HTTPConnection(*self.address, timeout=2)
        try:
            connection.request("GET", "/health")
            response = connection.getresponse()
            health = json.loads(response.read())
            self.assertEqual("ok", health["status"])
            self.assertFalse(health["mqtt"]["enabled"])
        finally:
            connection.close()

    def test_rename_and_retired_physical_delete_preserve_data(self):
        envelope = raw_v3_envelope()
        result = self.service.ingest_hex(envelope.SerializeToString().hex())
        path = f"/devices/{result['device_id']}/trips/0?boot_id={result['boot_id']}"
        for body in (b"{", b"[]", b'{"name": NaN}', b'{"name":"x","extra":Infinity}', b'{"name":"x","extra":1e999}',
                     b"[" * 1500 + b"]" * 1500, b'\xff'):
            with self.subTest(body=body):
                status, response = self.request(f"Content-Length: {len(body)}\r\n".encode(), body, "PATCH", path)
                self.assertEqual((400, "invalid_request"), (status, response["error"]))
        status, response = self.request(b"Content-Length: 4097\r\n", method="PATCH", path=path)
        self.assertEqual((413, "payload_too_large"), (status, response["error"]))
        body = b'{"name": "Viaggio test"}'
        status, response = self.request(f"Content-Length: {len(body)}\r\n".encode(), body, "PATCH", path)
        self.assertEqual((200, "renamed"), (status, response["status"]))
        status, response = self.request(b"", method="DELETE", path=path)
        self.assertEqual((410, "physical_trip_deletion_retired"), (status, response["error"]))
        self.assertEqual(1, self.storage.count("messages"))

    def test_timeout_configuration_rejects_nonfinite(self):
        for value in (0, -1, True, "bad", float("nan"), float("inf")):
            with self.subTest(value=value), self.assertRaises(ValueError):
                HttpRequestLimits(body_timeout_s=value).validate()


if __name__ == "__main__":
    unittest.main()

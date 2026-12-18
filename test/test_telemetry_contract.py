from pathlib import Path
import unittest
from google.protobuf.json_format import Parse
from backend.generated import telemetry_pb2 as pb
from backend.ingest.decoder import decode_hex_envelope
from backend.core.errors import IngestionError
from tools.generate_golden_payload import build_envelope

ROOT = Path(__file__).resolve().parents[1]


class TelemetryContractTest(unittest.TestCase):
    def test_current_golden_matches_generator_and_json(self):
        raw = bytes.fromhex((ROOT / "test/data/telemetry_v3_golden.hex").read_text())
        envelope, decoded_raw = decode_hex_envelope(raw.hex())
        json_envelope = Parse((ROOT / "test/data/telemetry_v3_golden.json").read_text(encoding="utf-8"),
                              pb.TelemetryEnvelope())
        self.assertEqual(raw, decoded_raw)
        self.assertEqual(raw, build_envelope().SerializeToString(deterministic=True))
        self.assertEqual(raw, json_envelope.SerializeToString(deterministic=True))
        self.assertEqual(3, envelope.schema_version)
        self.assertEqual(20, len(envelope.raw_frames))
        self.assertLessEqual(len(raw) * 2, 3800)
        self.assertEqual(45, envelope.network_health.last_publish_latency_ms)
        self.assertTrue(envelope.gps.fix_valid)

    def test_old_fixture_versions_are_rejected(self):
        for name in ("telemetry_v1_golden.hex", "telemetry_v2_golden.hex", "telemetry_v2_all_dbc_demo.hex"):
            with self.subTest(name=name), self.assertRaises(IngestionError) as caught:
                decode_hex_envelope((ROOT / "test/data" / name).read_text())
            expected = "payload_too_large" if name == "telemetry_v2_all_dbc_demo.hex" else "unsupported_schema"
            self.assertEqual(expected, caught.exception.code)

    def test_retired_and_unknown_wire_fields_are_rejected(self):
        raw = build_envelope().SerializeToString()
        for field in (bytes([0x5A, 0]), bytes([0x7A, 0]), bytes([0x88, 1, 1])):
            with self.subTest(field=field), self.assertRaises(IngestionError) as caught:
                decode_hex_envelope((raw + field).hex())
            self.assertEqual("invalid_schema_payload", caught.exception.code)
        nested = build_envelope()
        nested.gps.ParseFromString(nested.gps.SerializeToString() + bytes([0x90, 2, 1]))
        with self.assertRaises(IngestionError) as caught:
            decode_hex_envelope(nested.SerializeToString().hex())
        self.assertEqual("invalid_schema_payload", caught.exception.code)


if __name__ == "__main__":
    unittest.main()

"""Unified schema interoperability and legacy receiver isolation."""
from pathlib import Path
import unittest
from google.protobuf.json_format import Parse
from backend.generated import telemetry_pb2 as pb
from backend.ingest.decoder import decode_hex_envelope
from backend.core.errors import IngestionError
from tools.generate_unified_golden import build_envelope
from tools.generate_golden_payload import build_envelope as legacy

ROOT = Path(__file__).resolve().parents[1]

class UnifiedContract(unittest.TestCase):
    def test_one_wire_payload_contains_all_sections(self):
        raw = bytes.fromhex((ROOT/'test/data/telemetry_v4_golden.hex').read_text())
        e = pb.TelemetryEnvelopeV4.FromString(raw)
        self.assertEqual(raw, build_envelope().SerializeToString(deterministic=True))
        self.assertEqual(e, Parse((ROOT/'test/data/telemetry_v4_golden.json').read_text(encoding='utf-8'), pb.TelemetryEnvelopeV4()))
        self.assertEqual(4, e.schema_version)
        self.assertEqual(20, len(e.raw_frames))
        self.assertTrue(e.gps.fix_valid)
        self.assertEqual(20, e.mobile_network.power.csq_code)
        self.assertEqual(-73, e.mobile_network.power.rssi_dbm)
        self.assertEqual(7, e.mobile_network.connection.cops_act)
        self.assertEqual(3, e.mobile_network.connection.technology)
        self.assertLessEqual(len(raw)*2, 3800)

    def test_receiver_accepts_v4_but_rejects_extensions_disguised_as_v3(self):
        e = build_envelope()
        self.assertEqual(e, decode_hex_envelope(e.SerializeToString().hex())[0])
        e.schema_version = 3
        with self.assertRaises(IngestionError) as caught:
            decode_hex_envelope(e.SerializeToString().hex())
        self.assertEqual('invalid_schema_payload', caught.exception.code)

    def test_original_v3_tags_and_golden_preserved(self):
        old = pb.TelemetryEnvelope.DESCRIPTOR.fields_by_name
        new = pb.TelemetryEnvelopeV4.DESCRIPTOR.fields_by_name
        for name, field in old.items():
            self.assertEqual(field.number, new[name].number)
            self.assertEqual(field.type, new[name].type)
        self.assertNotIn('mobile_network', old)
        self.assertEqual(bytes.fromhex((ROOT/'test/data/telemetry_v3_golden.hex').read_text()),legacy().SerializeToString(deterministic=True))

    def test_optional_sections_and_uint64_presence(self):
        e = pb.TelemetryEnvelopeV4.FromString(legacy().SerializeToString());e.schema_version=4
        self.assertFalse(e.HasField('mobile_network'))
        e.boot_id=2**64-1
        e.mobile_network.schema_version=2
        e.mobile_network.power.csq_code=0
        e.mobile_network.power.observation.observed_uptime_ms=2**64-1
        copy=pb.TelemetryEnvelopeV4.FromString(e.SerializeToString())
        self.assertEqual(2**64-1,copy.boot_id)
        self.assertTrue(copy.mobile_network.power.HasField('csq_code'))
        self.assertFalse(copy.mobile_network.power.HasField('rssi_dbm'))

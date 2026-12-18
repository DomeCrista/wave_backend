import hashlib
from pathlib import Path
import sqlite3
import tempfile
import unittest

from backend.ingest.dbc_decoder import RAW_CAN_IDS
from backend.generated import telemetry_pb2 as pb
from tools.analyze_unknown_raw_context import analyze, modulo_rates, simple_checksum_probes


class UnknownRawContextTest(unittest.TestCase):
    def test_checksum_relation_detects_a_corrupted_nibble(self):
        entries = []
        for counter in range(16):
            data = [counter, 12, 37, 51, 128, 17, 0]
            checksum = (13-counter-sum((b & 15)+(b >> 4) for b in data)) % 16
            entries.append({'data': bytes(data+[counter*16+checksum])})
        self.assertEqual([(13, 16)], simple_checksum_probes(entries)['low']['sum_constant_top'])
        entries[0]['data'] = entries[0]['data'][:-1] + bytes([entries[0]['data'][-1] ^ 1])
        self.assertEqual([(13, 15)], simple_checksum_probes(entries)['low']['sum_constant_top'])

    def test_modulo_rates_handle_wrap_and_reject_gaps_or_reverse_time(self):
        entries = [{'clock': t, 'seq': s} for t,s in [(0,0),(500,1),(1000,3),(900,4),(3000,5)]]
        pairs = modulo_rates(entries, [32760, 2, 20, 30, 40], 32768)
        self.assertEqual([(entries[1], 20.0)], pairs)

    def test_read_only_audit_excludes_stale_and_duplicate_observations(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'fixture.sqlite3'
            connection = sqlite3.connect(path)
            connection.execute('CREATE TABLE messages(id INTEGER,device_id TEXT,boot_id TEXT,trip_number INTEGER,sequence_number INTEGER,uptime_ms INTEGER,raw_payload BLOB)')
            for seq, byte, age in [(0,128,0),(1,129,0),(2,129,500),(3,140,2000)]:
                envelope = pb.TelemetryEnvelope(schema_version=3, device_id='test', boot_id=1,
                                               sequence_number=seq, uptime_ms=10000+seq*500)
                for cid in RAW_CAN_IDS:
                    frame = envelope.raw_frames.add(can_id=cid, age_ms=0xFFFFFFFF)
                    if cid == 0x3AD:
                        frame.observed = True; frame.age_ms = age
                        frame.data = bytes([0,0,0,0,byte,1,0,0])
                connection.execute('INSERT INTO messages VALUES (?,?,?,?,?,?,?)',
                    (seq,'test','1',13,seq,envelope.uptime_ms,envelope.SerializeToString()))
            connection.commit(); connection.close()
            before = hashlib.sha256(path.read_bytes()).digest()
            result = analyze(path, '1')
            self.assertEqual(before, hashlib.sha256(path.read_bytes()).digest())
            item = result['ids']['3AD']
            self.assertEqual({'snapshots':4,'duplicate':1,'excluded':1}, item['coverage'])
            self.assertEqual([128,129], item['fields']['byte4']['range'])
            self.assertEqual(2, item['fields']['byte4']['samples'])
            with self.assertRaisesRegex(ValueError, 'exactly one session'):
                analyze(path, 'missing')


if __name__ == '__main__':
    unittest.main()

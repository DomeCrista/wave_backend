import hashlib
from pathlib import Path
import sqlite3
import tempfile
import unittest

from backend.ingest.dbc_decoder import DbcRawDecoder, RAW_CAN_IDS
from backend.generated import telemetry_pb2 as pb
from tools.analyze_trip_fuel_signal import analyze, SIGNAL


class TripFuelSignalAnalysisTest(unittest.TestCase):
    def test_every_raw_byte_decodes_with_the_dbc_scale(self):
        message = DbcRawDecoder().messages[0x588]
        for raw in range(256):
            # Adjacent bytes differ to detect extraction from the wrong byte.
            data = bytes([0xFE, 0xFF, 0x80, raw, 0x13, 0x51, 0, 0x18])
            self.assertEqual(raw, message.decode(data, decode_choices=False, scaling=False)[SIGNAL])
            self.assertEqual(raw * 80, message.decode(data, decode_choices=False)[SIGNAL])

    def test_read_only_audit_distinguishes_motion_stale_absence_and_real_nonzero(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / 'fixture.sqlite3'
            connection = sqlite3.connect(database)
            connection.executescript('''
                CREATE TABLE messages(id INTEGER, device_id TEXT, boot_id TEXT, trip_number INTEGER,
                    sequence_number INTEGER, uptime_ms INTEGER, raw_payload BLOB);
                CREATE TABLE dbc_signal_definitions(id INTEGER,can_id INTEGER,signal_name TEXT);
                CREATE TABLE dbc_samples(message_id INTEGER,definition_id INTEGER,value REAL,quality INTEGER,age_ms INTEGER);
            ''')
            decoder = DbcRawDecoder()
            connection.execute('INSERT INTO dbc_signal_definitions VALUES (1,?,?)', (0x588, SIGNAL))
            cases = [(0,0,0,0,True),(1,2000,0,0,True),(2,2000,35,0,True),
                     (7,2000,35,2000,True),(0,0,0,0,False)]
            for sequence, (raw,rpm,speed,age,observed) in enumerate(cases):
                envelope = pb.TelemetryEnvelope(schema_version=3,device_id='test',boot_id=1,
                                               sequence_number=sequence,uptime_ms=10000+sequence*500)
                for can_id in RAW_CAN_IDS:
                    envelope.raw_frames.add(can_id=can_id,age_ms=0xFFFFFFFF)
                by_id = {frame.can_id:frame for frame in envelope.raw_frames}
                for can_id, data in [(0x208,(rpm*8).to_bytes(2,'big')+bytes(6)),
                                     (0x30D,(speed*100).to_bytes(2,'big')+bytes(6)),
                                     (0x588,bytes([0xFE,0xFF,0,raw,0,0x51,0,6]))]:
                    by_id[can_id].observed=observed;by_id[can_id].data=data;by_id[can_id].age_ms=age
                connection.execute('INSERT INTO messages VALUES (?,?,?,?,?,?,?)',
                                   (sequence,'test','1',11,sequence,envelope.uptime_ms,envelope.SerializeToString()))
                for measurement in decoder.decode(envelope.raw_frames).measurements:
                    if measurement.signal_name==SIGNAL:
                        connection.execute('INSERT INTO dbc_samples VALUES (?,?,?,?,?)',
                                           (sequence,1,measurement.value,measurement.quality,measurement.age_ms))
            connection.commit();connection.close()
            before=hashlib.sha256(database.read_bytes()).digest()
            result=analyze(database,12)
            self.assertEqual(before,hashlib.sha256(database.read_bytes()).digest())
            self.assertEqual(5,result['publish_count'])
            self.assertEqual(4,result['raw_persisted_comparisons'])
            self.assertEqual(1,result['absent_or_invalid_frame_count'])
            self.assertEqual(160,result['groups']['moving_engine_running']['first']['physical_mm3'])
            self.assertEqual(80,result['groups']['stationary_engine_running']['first']['physical_mm3'])
            self.assertEqual(1,result['groups']['unknown_or_stale']['samples'])
            self.assertEqual('PASS',result['raw_persisted_result'])
            connection=sqlite3.connect(database)
            connection.execute('UPDATE dbc_samples SET value=123 WHERE message_id=2')
            connection.commit();connection.close()
            with self.assertRaisesRegex(AssertionError,'Raw/persisted mismatch at SEQ2'):
                analyze(database,12)


if __name__ == '__main__':
    unittest.main()

import hashlib
from pathlib import Path
import sqlite3
import tempfile
import unittest

from backend.ingest.dbc_decoder import DbcRawDecoder, RAW_CAN_IDS
from backend.generated import telemetry_pb2 as pb
from backend.ingest.decoder import parse_wire_envelope
from tools.analyze_trip_controls import analyze


class TripControlsAnalysisTest(unittest.TestCase):
    def test_read_only_audit_extracts_raw_candidates_without_promoting_them_to_dbc(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / 'fixture.sqlite3'
            connection = sqlite3.connect(database)
            connection.executescript('''
                CREATE TABLE messages(id INTEGER, device_id TEXT, boot_id TEXT, trip_number INTEGER,
                    sequence_number INTEGER, uptime_ms INTEGER, raw_payload BLOB);
                CREATE TABLE dbc_signal_definitions(id INTEGER,can_id INTEGER,signal_name TEXT);
                CREATE TABLE dbc_samples(message_id INTEGER,definition_id INTEGER,value REAL,quality INTEGER,age_ms INTEGER);
            ''')
            decoder = DbcRawDecoder(include_vehicle_extensions=False); definitions = {}
            for message_id, (sequence, mode, rear, age) in enumerate([(2990,2,0,0),(2991,0,1,0),(2992,1,0,2000)], 1):
                envelope = pb.TelemetryEnvelope(schema_version=3, device_id='test', boot_id=1,
                                               sequence_number=sequence, uptime_ms=sequence*500)
                for can_id in RAW_CAN_IDS:
                    envelope.raw_frames.add(can_id=can_id, age_ms=0xFFFFFFFF)
                by_id = {f.can_id:f for f in envelope.raw_frames}
                for can_id, data in [(0x56E,bytes([0,mode<<6,0,0,0,0,0])),(0x412,bytes([0,0,0,0,0,0,rear<<6,0])),
                                     (0x612,bytes([0,{2990:0xA2,2991:0xA6,2992:0x62}[sequence],0,0,0,0,0,0]))]:
                    by_id[can_id].data=data; by_id[can_id].observed=True; by_id[can_id].age_ms=age
                connection.execute('INSERT INTO messages VALUES (?,?,?,?,?,?,?)',
                    (message_id,'test','1',55,sequence,sequence*500,envelope.SerializeToString()))
                for measurement in decoder.decode(envelope.raw_frames).measurements:
                    key = (measurement.can_id,measurement.signal_name)
                    if key not in definitions:
                        definitions[key]=len(definitions)+1
                        connection.execute('INSERT INTO dbc_signal_definitions VALUES (?,?,?)',(definitions[key],*key))
                    connection.execute('INSERT INTO dbc_samples VALUES (?,?,?,?,?)',
                        (message_id,definitions[key],measurement.value,measurement.quality,measurement.age_ms))
            connection.commit(); connection.close()
            before = hashlib.sha256(database.read_bytes()).digest()
            result = analyze(database,56,2990,2992)
            self.assertEqual(3,result['publish_count']); self.assertEqual([],result['missing_sequences'])
            mode = result['raw_candidate_fields']['56E:byte1:bits7_6']
            self.assertEqual(2,mode['samples']); self.assertEqual(0,mode['transitions'][0]['value'])
            self.assertEqual(2991,mode['transitions'][0]['sequence'])
            self.assertEqual([],result['sparse_raw_bit_transitions']['412:byte6:bit6']['dbc_signals'])
            self.assertGreater(result['raw_persisted_comparisons'],0)
            self.assertEqual(['A2','A6'],[run['hex'] for run in result['light_byte_runs']])
            self.assertEqual([2,2],[run['direction_code'] for run in result['light_byte_runs']])
            self.assertEqual([0,1],[run['high_beam_bit'] for run in result['light_byte_runs']])
            self.assertEqual(2,result['raw_candidate_fields']['612:byte1']['samples'])
            self.assertEqual(before,hashlib.sha256(database.read_bytes()).digest())
            connection=sqlite3.connect(database)
            extension_decoder=DbcRawDecoder()
            for offset,(can_id,name) in enumerate(((0x56E,'DRIVER_SELECTED_DRIVE_MODE'),(0x412,'DOORS_STATUS'))):
                definition_id=len(definitions)+1+offset
                connection.execute('INSERT INTO dbc_signal_definitions VALUES (?,?,?)',(definition_id,can_id,name))
                for message_id,payload in connection.execute('SELECT id,raw_payload FROM messages').fetchall():
                    measurement=next(s for s in extension_decoder.decode(parse_wire_envelope(payload).raw_frames).measurements
                                     if s.signal_name==name)
                    connection.execute('INSERT INTO dbc_samples VALUES (?,?,?,?,?)',
                                       (message_id,definition_id,measurement.value,measurement.quality,measurement.age_ms))
            connection.commit();connection.close()
            before=hashlib.sha256(database.read_bytes()).digest()
            extended=analyze(database,56,2990,2992,include_vehicle_extensions=True)
            self.assertEqual('PASS',extended['raw_persisted_result'])
            self.assertTrue(extended['include_vehicle_extensions'])
            self.assertEqual(before,hashlib.sha256(database.read_bytes()).digest())
            with self.assertRaisesRegex(AssertionError,'Raw/persisted mismatch'):
                analyze(database,56,2990,2992)
            connection=sqlite3.connect(database)
            connection.execute('UPDATE dbc_samples SET value=value+1 WHERE rowid=(SELECT min(rowid) FROM dbc_samples)')
            connection.commit(); connection.close()
            with self.assertRaisesRegex(AssertionError,'Raw/persisted mismatch'):
                analyze(database,56,2990,2992,include_vehicle_extensions=True)


if __name__ == '__main__':
    unittest.main()

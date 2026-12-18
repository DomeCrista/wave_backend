import tempfile
import unittest
from pathlib import Path

from backend.ingest.dbc_decoder import DbcRawDecoder
from backend.generated import telemetry_pb2 as pb
from backend.ingest.human_friendly import build_dbc_catalog
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage


class DriveModeTest(unittest.TestCase):
    def setUp(self):
        self.decoder = DbcRawDecoder()

    def test_all_second_byte_values_decode_only_bits_7_6(self):
        for byte in range(256):
            frame=pb.RawCanFrame(can_id=0x56E,observed=True,age_ms=0,data=bytes([255,byte,255,255,255,255]))
            result=self.decoder.decode([frame])
            signal=next(m for m in result.measurements if m.signal_name=='DRIVER_SELECTED_DRIVE_MODE')
            self.assertEqual(byte>>6,signal.value)
            self.assertEqual(pb.QUALITY_OUT_OF_RANGE if byte>>6==3 else pb.QUALITY_VALID,signal.quality)
        frame.age_ms=2000;frame.data=bytes([0,128,0,0,0,0])
        self.assertEqual(pb.QUALITY_STALE,next(m for m in self.decoder.decode([frame]).measurements if m.signal_name=='DRIVER_SELECTED_DRIVE_MODE').quality)
        for observed,data in [(False,frame.data),(True,b'\x00\x80')]:
            frame.observed=observed;frame.data=data
            self.assertFalse(any(m.signal_name=='DRIVER_SELECTED_DRIVE_MODE' for m in self.decoder.decode([frame]).measurements))

    def test_catalog_choices_and_ingestion_persist_the_same_identity(self):
        item=next(r for r in build_dbc_catalog(self.decoder) if r['signal_name']=='DRIVER_SELECTED_DRIVE_MODE')
        self.assertEqual({'0':'NORMAL','1':'SPORT','2':'ECO'},item['choices'])
        self.assertTrue(item['collected'])
        self.assertEqual('user_confirmed_trip56',item['vehicle_validation'])
        with tempfile.TemporaryDirectory() as directory:
            storage=TelemetryStorage(Path(directory)/'fixture.sqlite3')
            try:
                service=IngestionService(storage,self.decoder)
                # Real wire ingestion, with the normal complete set of raw frame slots.
                from test_backend_api import current_v3_payload
                envelope=pb.TelemetryEnvelope()
                envelope.ParseFromString(bytes.fromhex(current_v3_payload().decode()))
                frame=next(f for f in envelope.raw_frames if f.can_id==0x56E)
                frame.observed=True;frame.age_ms=0;frame.data=bytes([0,64,0,0,0,0])
                service.ingest_hex(envelope.SerializeToString().hex(),received_at_ms=1000)
                rows=storage.list_dbc_measurements('trip-v3',signal_name='DRIVER_SELECTED_DRIVE_MODE')
                self.assertEqual(1,len(rows));self.assertEqual(1,rows[0]['value'])
            finally:
                storage.close()

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend.core.device_visibility import DeviceVisibility
from backend.driving.driving_api import DrivingRoutes
from backend.generated import telemetry_pb2 as pb
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage


class DeviceVisibilityTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.path=Path(self.tmp.name)/'visibility.json'
        self.visibility=DeviceVisibility(self.path)
        self.patch=patch('backend.core.device_visibility.visibility',self.visibility);self.patch.start()
        self.storage=TelemetryStorage(':memory:');self.service=IngestionService(self.storage)
        for device,received in [('hidden-device',20000),('visible-device',10000)]:
            e=pb.TelemetryEnvelope(schema_version=3,device_id=device,boot_id=77,sequence_number=0,uptime_ms=1000,firmware_version='fixture',dbc_sha256='f'*64)
            self.storage.ingest(e,e.SerializeToString(),received,semantic_measurements=[],dbc_measurements=[],decoder_dbc_sha256='f'*64)

    def tearDown(self):
        self.service.analytics.close();self.storage.close();self.patch.stop();self.tmp.cleanup()

    def save(self,ids):self.path.write_text(json.dumps({'hidden_device_ids':ids}),encoding='utf-8')

    def test_hide_before_pagination_and_keep_all_acquired_records(self):
        before=[tuple(r) for r in self.storage.connection.execute('SELECT * FROM messages')]
        self.save(['hidden-device'])
        self.assertEqual([r['device_id'] for r in self.storage.list_devices(1)],['visible-device'])
        self.assertEqual(self.storage.list_devices(1,1),[])
        status,body=DrivingRoutes(self.service).get('/driving/devices',{})
        self.assertEqual(status,200);self.assertEqual(body['items'],['visible-device'])
        self.assertIsNotNone(self.storage.get_live_snapshot('hidden-device',20000))
        self.assertEqual(before,[tuple(r) for r in self.storage.connection.execute('SELECT * FROM messages')])

    def test_live_reload_bad_file_retains_last_good_and_removal_restores(self):
        self.save(['hidden-device']);self.assertEqual(len(self.storage.list_devices()),1)
        for value in ['{broken','{"hidden_device_ids":["invalid id"]}','[]']:
            self.path.write_text(value,encoding='utf-8');self.assertEqual(len(self.storage.list_devices()),1)
        self.path.unlink();self.assertEqual(len(self.storage.list_devices()),2)

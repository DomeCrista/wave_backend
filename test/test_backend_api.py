from pathlib import Path
import json
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend.web.api import ThreadingHTTPServer, make_handler
from backend.ingest.dbc_decoder import RAW_CAN_IDS
from backend.generated import telemetry_pb2 as pb
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage


ROOT = Path(__file__).resolve().parents[1]
GOLDEN = (ROOT / "test/data/telemetry_v3_golden.hex").read_bytes()
GOLDEN_CURRENT = GOLDEN


def current_v3_payload(sequence_number: int = 0, uptime_ms: int = 0) -> bytes:
    envelope = pb.TelemetryEnvelope(
        schema_version=3, device_id="trip-v3", boot_id=77,
        sequence_number=sequence_number, uptime_ms=uptime_ms,
        firmware_version="test", dbc_sha256="f" * 64)
    for can_id in RAW_CAN_IDS:
        envelope.raw_frames.add(can_id=can_id, age_ms=0xFFFFFFFF, observed=False)
    envelope.gps.SetInParent()
    envelope.can_health.SetInParent()
    envelope.network_health.SetInParent()
    return envelope.SerializeToString().hex().encode("ascii")


class BackendApiTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temporary.name) / "api.sqlite3")
        self.mqtt_state = {"enabled": False, "healthy": None}
        self.server = ThreadingHTTPServer(
            ("127.0.0.1", 0), make_handler(IngestionService(self.storage), lambda: self.mqtt_state, require_login=False))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.storage.close()
        self.temporary.cleanup()

    def test_editable_labels_reload_in_the_same_http_server_and_keep_last_good(self):
        from backend.core import label_config
        path=Path(self.temporary.name)/'labels.json'
        data=json.loads((ROOT/'config/frontend-labels.json').read_text(encoding='utf-8'))
        path.write_text(json.dumps(data),encoding='utf-8')
        with patch.object(label_config,'LABEL_CONFIG_PATH',path):
            def get():
                with urlopen(self.base_url+'/dbc-catalog') as response:return json.load(response)
            before=get();data['dbc']['0x2F5:ANGLE']='Angolo nuovo'
            data['semantic']['5']='Acceleratore nuovo';data['widgets']['rpm']='RPM nuovo'
            path.write_text(json.dumps(data),encoding='utf-8');after=get()
            self.assertEqual('Acceleratore nuovo',after['semantic_labels']['5'])
            self.assertEqual('RPM nuovo',after['widget_labels']['rpm'])
            self.assertEqual(len(before['items']),len(after['items']))
            steering=next(s for s in after['items'] if s['can_id']==0x2F5 and s['signal_name']=='ANGLE')
            self.assertEqual('Angolo nuovo',steering['label'])
            path.write_text('{',encoding='utf-8')
            with self.assertLogs('backend.core.label_config',level='ERROR'):self.assertEqual(after,get())

    def test_health_and_ingestion_endpoints(self):
        with urlopen(self.base_url + "/health") as response:
            health = json.load(response)
            self.assertRegex(health.pop("version"), r"^\d+\.\d+\.\d+$")
            health.pop("build")
            self.assertEqual({"status": "ok", "http": {"healthy": True},
                              "mqtt": {"enabled": False, "healthy": None}}, health)
        request = Request(self.base_url + "/ingest", data=GOLDEN, method="POST")
        with urlopen(request) as response:
            self.assertEqual(202, response.status)
            self.assertEqual("accepted", json.load(response)["status"])
        with urlopen(self.base_url + "/devices") as response:
            self.assertEqual("esp32s3_telem_001", json.load(response)["items"][0]["device_id"])
        with urlopen(self.base_url + "/devices/esp32s3_telem_001/sessions") as response:
            self.assertEqual(1, json.load(response)["items"][0]["message_count"])
        with urlopen(self.base_url + "/devices/esp32s3_telem_001/measurements?signal_id=5") as response:
            items = json.load(response)["items"]
            self.assertEqual(1, len(items))
            self.assertEqual(1.0, items[0]["value"])

    def test_health_distinguishes_http_from_failed_mqtt_worker(self):
        self.mqtt_state = {
            "enabled": True, "healthy": False, "worker_alive": True,
            "storage_errors": 1, "worker_error": "OperationalError", "lag_ms": 1500,
        }
        with urlopen(self.base_url + "/health") as response:
            health = json.load(response)
        self.assertEqual("degraded", health["status"])
        self.assertTrue(health["http"]["healthy"])
        self.assertEqual(self.mqtt_state, health["mqtt"])
        self.mqtt_state = {"enabled": True, "healthy": True}
        with urlopen(self.base_url + "/health") as response:
            self.assertEqual("ok", json.load(response)["status"])

    def test_dbc_measurement_query_endpoint(self):
        request = Request(self.base_url + "/ingest", data=GOLDEN_CURRENT, method="POST")
        with urlopen(request) as response:
            self.assertEqual("accepted", json.load(response)["status"])
        url = (self.base_url + "/devices/esp32s3_telem_001/dbc-measurements"
               "?signal_name=P000_Com_nEng")
        with urlopen(url) as response:
            items = json.load(response)["items"]
        self.assertEqual(1, len(items))
        self.assertEqual(0x208, items[0]["can_id"])
        self.assertEqual("1/min", items[0]["unit"])
        self.assertEqual(850.0, items[0]["value"])

    def test_trip_publish_replay_and_complete_dbc_catalog(self):
        request = Request(self.base_url + "/ingest", data=GOLDEN_CURRENT, method="POST")
        with urlopen(request) as response:
            self.assertEqual(0, json.load(response)["trip_number"])

        with urlopen(self.base_url + "/devices/esp32s3_telem_001/trips") as response:
            trip = json.load(response)["items"][0]
        self.assertEqual(0, trip["trip_number"])
        self.assertEqual(1, trip["message_count"])

        trip_query = f"?boot_id={trip['boot_id']}&trip_number=0"
        with urlopen(self.base_url + "/devices/esp32s3_telem_001/messages" + trip_query) as response:
            publish = json.load(response)["items"][0]
        self.assertEqual(trip["first_sequence"], publish["sequence_number"])

        detail_query = trip_query + f"&sequence_number={publish['sequence_number']}"
        with urlopen(self.base_url + "/devices/esp32s3_telem_001/messages" + detail_query) as response:
            record = json.load(response)["item"]
        self.assertGreater(len(record["dbc_measurements"]), 0)
        self.assertEqual(3, len(record["measurements"]))
        self.assertIn("raw_frames", record)
        self.assertIn("decoder_dbc_sha256", record)

        with urlopen(self.base_url + "/dbc-catalog") as response:
            catalog = json.load(response)["items"]
        self.assertEqual(428, len(catalog))
        self.assertTrue(all("category" in item and "label" in item for item in catalog))
        self.assertFalse(any(item["classification"] in {"checksum", "contatore"}
                             for item in catalog))
        cruise_state = next(item for item in catalog
                            if item["signal_name"] == "P037_VehV_stXVV")
        from backend.core.label_config import load_labels
        labels=load_labels()
        self.assertEqual(labels['dbc'][(cruise_state['can_id'],cruise_state['signal_name'])],cruise_state['label'])
        self.assertEqual(153,sum(item['collected'] for item in catalog))
        unknown = next(item for item in catalog if item["signal_name"] == "DISTANCE_ROUES")
        self.assertEqual(labels['dbc'][(unknown['can_id'],unknown['signal_name'])],unknown['label'])

        with urlopen(self.base_url + "/debug") as response:
            page = response.read().decode("utf-8").lower()
        self.assertIn("archivio trip", page)
        self.assertIn('id="live-tab"', page)
        self.assertIn('id="archive-tab"', page)
        self.assertIn('id="live-device-select"', page)

    def test_new_live_and_debug_static_routes_preserve_legacy_assets(self):
        for path in ('/', '/live'):
            with urlopen(self.base_url + path) as response:
                page = response.read().decode('utf-8')
            self.assertIn('id="trip-title"', page)
            self.assertIn('id="trip-consumption"', page)
            self.assertNotIn('id="vehicle-twin"', page)
            self.assertIn('href="/debug"', page)
            self.assertIn('/live-model.js', page)
        static = ROOT / 'backend/static'
        for path, filename in [('/debug','index.html'),('/debug/','index.html'),
                               ('/app.js','app.js'),('/app.css','app.css'),
                               ('/live-model.js','live-model.js'),('/live-map.js','live-map.js'),
                               ('/live.js','live.js')]:
            with urlopen(self.base_url + path) as response:
                self.assertEqual((static / filename).read_bytes(), response.read())
        for gone in ('/live-twin.js', '/live.css'):                  # removed as unused (ADR-0121)
            with self.assertRaises(HTTPError) as caught:
                urlopen(self.base_url + gone)
            self.assertEqual(caught.exception.code, 404)

    def test_cooladmin_generated_assets_and_static_boundary(self):
        static = ROOT / 'backend/static'
        manifest = json.loads((static / 'gui/asset-manifest.json').read_text())
        for path, (filename, mime) in manifest.items():
            with self.subTest(path=path), urlopen(self.base_url + path) as response:
                self.assertEqual(mime, response.headers['Content-Type'])
                self.assertEqual((static / filename).read_bytes(), response.read())
        for path in ('/gui/../api.py', '/gui/%2e%2e/api.py', '/gui/src/live.pug', '/gui/'):
            with self.subTest(path=path), self.assertRaises(HTTPError) as error:
                urlopen(self.base_url + path)
            self.assertEqual(404, error.exception.code)
            error.exception.close()
        with urlopen(self.base_url + '/debug') as response:
            page = response.read().decode()
        self.assertNotIn('/gui/', page)
        with urlopen(self.base_url + '/live') as response:
            page = response.read().decode()
        self.assertIn('/gui/css/app.css', page)
        self.assertNotIn('/live.css', page)
        self.assertNotIn('main-vanilla.js', page)
        self.assertNotIn('rsms.me', page)

    def test_latest_v3_record_keeps_zero_valued_gps_and_diagnostics(self):
        request = Request(self.base_url + "/ingest", data=current_v3_payload(), method="POST")
        with urlopen(request) as response:
            self.assertEqual("accepted", json.load(response)["status"])
        url = (self.base_url + "/devices/trip-v3/messages"
               "?boot_id=77&trip_number=0&sequence_number=0")
        with urlopen(url) as response:
            record = json.load(response)["item"]
        self.assertEqual(20, len(record["raw_frames"]))
        self.assertEqual({field.name for field in pb.GpsData.DESCRIPTOR.fields}, set(record["gps"]))
        self.assertEqual(5, len(record["can_health"]))
        self.assertEqual(7, len(record["network_health"]))
        self.assertEqual(0, record["gps"]["latitude"])
        self.assertFalse(record["gps"]["fix_valid"])
        self.assertEqual(0, record["can_health"]["frames_received"])

    def test_trip_track_is_bounded_and_filters_invalid_coordinates(self):
        envelope = pb.TelemetryEnvelope.FromString(
            bytes.fromhex(current_v3_payload().decode("ascii")))
        envelope.gps.fix_valid = True
        envelope.gps.fix_mode = 2
        envelope.gps.latitude = 45.4642
        envelope.gps.longitude = 9.1900
        request = Request(self.base_url + "/ingest", data=envelope.SerializeToString().hex().encode("ascii"), method="POST")
        with urlopen(request) as response:
            self.assertEqual("accepted", json.load(response)["status"])
        invalid_request = Request(
            self.base_url + "/ingest", data=current_v3_payload(1), method="POST")
        with urlopen(invalid_request) as response:
            self.assertEqual("accepted", json.load(response)["status"])
        url = self.base_url + "/devices/trip-v3/track?boot_id=77&trip_number=0"
        with urlopen(url) as response:
            points = json.load(response)["items"]
        point = points[0]
        self.assertTrue(point["fix_valid"])
        self.assertAlmostEqual(45.4642, point["latitude"], places=5)
        self.assertAlmostEqual(9.19, point["longitude"], places=5)
        self.assertFalse(points[1]["fix_valid"])
        self.assertIsNone(points[1]["latitude"])
        self.assertIsNone(points[1]["longitude"])

    def test_trip_track_preserves_valid_zero_coordinates_and_nofix(self):
        envelope = pb.TelemetryEnvelope.FromString(bytes.fromhex(current_v3_payload().decode('ascii')))
        envelope.gps.fix_valid = True
        envelope.gps.fix_mode = 2
        envelope.gps.sats_total = 4
        envelope.gps.latitude = envelope.gps.longitude = 0.0
        with urlopen(Request(self.base_url + '/ingest',
                             data=envelope.SerializeToString().hex().encode('ascii'), method='POST')) as response:
            self.assertEqual('accepted', json.load(response)['status'])
        with urlopen(Request(self.base_url + '/ingest', data=current_v3_payload(1), method='POST')) as response:
            self.assertEqual('accepted', json.load(response)['status'])
        with urlopen(self.base_url + '/devices/trip-v3/track?boot_id=77&trip_number=0') as response:
            items = json.load(response)['items']
        self.assertTrue(items[0]['fix_valid'])
        self.assertEqual(0.0, items[0]['latitude'])
        self.assertEqual(0.0, items[0]['longitude'])
        self.assertFalse(items[1]['fix_valid'])
        self.assertIsNone(items[1]['latitude'])

    def test_trip_api_groups_missing_zero_and_interleaved_boots(self):
        for boot, sequence in ((77, 5), (78, 9), (77, 0), (78, 0), (77, 6)):
            envelope = pb.TelemetryEnvelope.FromString(bytes.fromhex(current_v3_payload(sequence).decode("ascii")))
            envelope.boot_id = boot
            request = Request(self.base_url + "/ingest", data=envelope.SerializeToString().hex().encode("ascii"), method="POST")
            with urlopen(request) as response:
                result = json.load(response)
            self.assertEqual("accepted", result["status"])
            self.assertEqual(0 if boot == 77 else 1, result["trip_number"])
        with urlopen(self.base_url + "/devices/trip-v3/trips") as response:
            trips = json.load(response)["items"]
        self.assertEqual({("77", 0, 3), ("78", 1, 2)}, {
            (item["boot_id"], item["trip_number"], item["message_count"]) for item in trips})
        with urlopen(self.base_url + "/devices/trip-v3/messages?boot_id=77&trip_number=0") as response:
            items = json.load(response)["items"]
        self.assertEqual([0, 5, 6], [item["sequence_number"] for item in items])

    def test_live_endpoint_tracks_online_state_latest_publish_and_new_trip(self):
        for boot, sequence_number, uptime_ms in ((77, 5, 2500), (77, 6, 3000), (78, 9, 4500)):
            envelope = pb.TelemetryEnvelope.FromString(bytes.fromhex(
                current_v3_payload(sequence_number, uptime_ms).decode("ascii")))
            envelope.boot_id = boot
            request = Request(
                self.base_url + "/ingest",
                data=envelope.SerializeToString().hex().encode("ascii"), method="POST")
            with urlopen(request) as response:
                self.assertEqual("accepted", json.load(response)["status"])

        with urlopen(self.base_url + "/devices/trip-v3/live") as response:
            live = json.load(response)
        self.assertTrue(live["online"])
        self.assertEqual(1, live["trip_number"])
        self.assertEqual(9, live["sequence_number"])
        self.assertEqual(3, live["publish"]["schema_version"])
        self.assertEqual(20, len(live["publish"]["raw_frames"]))

        stale = self.storage.get_live_snapshot(
            "trip-v3", live["last_seen_ms"] + 2001)
        self.assertFalse(stale["online"])
        with self.assertRaises(HTTPError) as caught:
            urlopen(self.base_url + "/devices/unknown/live")
        self.assertEqual(404, caught.exception.code)

    def test_invalid_payload_returns_structured_error(self):
        request = Request(self.base_url + "/ingest", data=b"ZZ", method="POST")
        with self.assertRaises(HTTPError) as caught:
            urlopen(request)
        self.assertEqual(400, caught.exception.code)
        self.assertEqual("invalid_hex", json.load(caught.exception)["error"])

    def test_invalid_query_is_bounded(self):
        with self.assertRaises(HTTPError) as caught:
            urlopen(self.base_url + "/devices?limit=1001")
        self.assertEqual(400, caught.exception.code)
        self.assertEqual("invalid_query", json.load(caught.exception)["error"])
        with self.assertRaises(HTTPError) as caught:
            urlopen(self.base_url + "/devices/x/measurements?from_ms=20&to_ms=10")
        self.assertEqual(400, caught.exception.code)


if __name__ == "__main__":
    unittest.main()

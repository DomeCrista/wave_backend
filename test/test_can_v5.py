"""Offline migration tests; run inside an isolated copy of wave_car_complete."""
from pathlib import Path
import copy
import os
import tempfile
import unittest
from backend.generated import telemetry_pb2 as pb
from backend.ingest.decoder import decode_hex_envelope
from backend.core.errors import IngestionError
from backend.ingest.mqtt_adapter import MqttIngestionAdapter
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage, STORAGE_SCHEMA_VERSION
from backend.ingest.can_v5 import decoder_frames

class CanV5Test(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name)/"can.sqlite3"
        self.storage = TelemetryStorage(self.path)
        self.service = IngestionService(self.storage)
        self.adapter = MqttIngestionAdapter(self.service,"wavecar/v1/devices/+/telemetry")
        self.topic = "wavecar/v1/devices/test-device/telemetry"

    def tearDown(self):
        self.storage.close(); self.temp.cleanup()

    def part(self, index=0, count=11, snapshot=1, sequence=None, boot=77):
        e = pb.TelemetryEnvelopeV5(schema_version=5,device_id="test-device",boot_id=boot,
              uptime_ms=2000, snapshot_uptime_ms=1000,snapshot_id=snapshot,
              part_index=index,part_count=max(1,(count+9)//10),snapshot_frame_count=count,
              sequence_number=index+1 if sequence is None else sequence)
        e.can_health.frames_received = count
        e.store_health.capacity=2304; e.store_health.stored_ids=count
        for i in range(index*10,min(count,(index+1)*10)):
            e.raw_frames.add(can_id=i//2,extended=bool(i%2),rtr=i%3==0,
                             dlc=i%9,data=b"" if i%3==0 else bytes([i])*(i%9),last_seen_uptime_ms=900+i)
        return e

    def ingest(self,e):
        return self.adapter.on_message(self.topic,e.SerializeToString())

    def test_loss_duplicate_out_of_order_unknown_ids(self):
        self.assertEqual("accepted",self.ingest(self.part(1))["status"])
        state=self.storage.get_can_snapshot("test-device",77,1)
        self.assertFalse(state["complete"]); self.assertEqual([0],state["missing_parts"])
        duplicate=self.part(1,sequence=99)
        self.assertEqual("duplicate",self.ingest(duplicate)["status"])
        self.ingest(self.part(0))
        state=self.storage.get_can_snapshot("test-device",77,1)
        self.assertTrue(state["complete"]); self.assertEqual(11,len(state["raw_frames"]))
        self.assertEqual(2,self.storage.count("messages"))
        self.assertEqual(0,self.storage.count("dbc_measurements"))
        record=self.storage.get_trip_message("test-device","77",0,2)
        self.assertEqual(5,record["raw_frames"][0]["can_id"])
        self.assertEqual(1,record["raw_frames"][0]["dlc"])
        self.assertTrue(record["can_snapshot"]["complete"])

    def test_restart_reconnect_and_trip_identity(self):
        first=self.ingest(self.part(0))
        self.storage.close(); self.storage=TelemetryStorage(self.path)
        self.service=IngestionService(self.storage)
        self.adapter=MqttIngestionAdapter(self.service,"wavecar/v1/devices/+/telemetry")
        self.assertEqual("duplicate",self.ingest(self.part(0))["status"])
        self.assertEqual(first["trip_number"],self.ingest(self.part(1))["trip_number"])
        self.assertTrue(self.storage.get_can_snapshot("test-device",77,1)["complete"])
        next_boot=self.ingest(self.part(0,boot=78))
        self.assertNotEqual(first["trip_number"],next_boot["trip_number"])
        self.assertFalse(self.storage.get_can_snapshot("test-device",78,1)["complete"])

    def test_conflicting_duplicate_and_metadata(self):
        self.ingest(self.part())
        for field in ("payload","metadata"):
            e=self.part(sequence=12)
            if field=="payload": e.raw_frames[1].data=b"Z"
            else: e.snapshot_uptime_ms=1100
            with self.assertRaises(IngestionError): self.ingest(e)
        self.assertEqual(1,self.storage.count("messages"))

    def test_duplicate_key_across_parts_rejected(self):
        self.ingest(self.part())
        second=self.part(1); second.raw_frames[0].can_id=0
        with self.assertRaises(IngestionError): self.ingest(second)
        self.assertFalse(self.storage.get_can_snapshot("test-device",77,1)["complete"])

    def test_dlc_and_flag_validation(self):
        for extended in (False,True):
            for dlc in range(9):
                e=self.part(count=1); f=e.raw_frames[0]
                f.extended=extended; f.rtr=False; f.dlc=dlc; f.data=bytes(dlc)
                decoded,_=decode_hex_envelope(e.SerializeToString().hex())
                self.assertEqual(dlc,decoded.raw_frames[0].dlc)
                f.rtr=True; f.data=b""
                decode_hex_envelope(e.SerializeToString().hex())
        for kind in ("id","dlc","rtr_payload","future_sample","future_snapshot","part_count","part_index","missing_frame","zero_snapshot"):
            e=self.part(count=1); f=e.raw_frames[0]
            if kind=="id": f.can_id=0x800
            elif kind=="dlc": f.dlc=9
            elif kind=="rtr_payload": f.data=b"Z"
            elif kind=="future_sample": f.last_seen_uptime_ms=1001
            elif kind=="future_snapshot": e.snapshot_uptime_ms=2001
            elif kind=="part_count": e.part_count=2
            elif kind=="part_index": e.part_index=1
            elif kind=="missing_frame": e.ClearField("raw_frames")
            elif kind=="zero_snapshot": e.snapshot_id=0
            with self.subTest(kind=kind), self.assertRaises(IngestionError): self.ingest(e)

    def test_empty_snapshot_and_independent_snapshots(self):
        self.ingest(self.part(count=0)); self.assertTrue(self.storage.get_can_snapshot("test-device",77,1)["complete"])
        self.ingest(self.part(snapshot=2,sequence=2)); self.ingest(self.part(1,snapshot=3,sequence=3))
        self.assertFalse(self.storage.get_can_snapshot("test-device",77,2)["complete"])
        self.assertFalse(self.storage.get_can_snapshot("test-device",77,3)["complete"])

    def test_extended_dbc_lookup_rtr_and_freshness(self):
        e=self.part(count=2); f=e.raw_frames[0]; f.can_id=0x208; f.rtr=False; f.dlc=8; f.data=bytes(8)
        e.raw_frames[1].CopyFrom(f); e.raw_frames[1].extended=True
        decoder=self.service.dbc_decoder
        decoder.extended_messages[0x208]=copy.deepcopy(decoder.messages[0x208])
        result=decoder.decode(decoder_frames(e))
        self.assertTrue(any(x.can_id==0x208 for x in result.measurements))
        self.assertTrue(any(x.can_id==0x80000208 for x in result.measurements))
        self.assertTrue(all(x.age_ms==1100 for x in result.measurements))
        for f in e.raw_frames: f.rtr=True; f.data=b""
        self.assertEqual((),decoder.decode(decoder_frames(e)).measurements)

    def test_live_projection_keeps_signals_across_parts_and_ages_them(self):
        first=self.part(); f=first.raw_frames[0]
        f.can_id=0x208; f.rtr=False; f.dlc=8; f.data=bytes(8)
        second=self.part(1); f=second.raw_frames[0]
        f.can_id=0x30d; f.rtr=False; f.dlc=8; f.data=bytes(8)
        second.uptime_ms=4000
        self.ingest(first); self.ingest(second)
        live=self.storage.get_live_snapshot("test-device",4000)["publish"]
        self.assertEqual(11,len(live["can_latest_frames"]))
        self.assertTrue({0x208,0x30d} <= {x["can_id"] for x in live["dbc_measurements"]})
        rpm=[x for x in live["dbc_measurements"] if x["can_id"]==0x208]
        self.assertTrue(rpm); self.assertTrue(all(x["age_ms"]==3100 for x in rpm))
        self.assertTrue(all(x["quality"]==pb.QUALITY_STALE for x in rpm))

    def test_incremental_live_projection_matches_full_recompute(self):
        from backend.ingest.can_v5 import live_projection
        for snapshot, (can_id, uptime, last_seen) in enumerate([(0x208, 2000, 900), (0x30d, 3000, 2500), (0x208, 4000, 3900)], 1):
            e = self.part(0, count=3, snapshot=snapshot, sequence=snapshot)
            f = e.raw_frames[0]; f.can_id = can_id; f.rtr = False; f.dlc = 8; f.data = bytes(range(8)); f.last_seen_uptime_ms = last_seen
            e.uptime_ms = uptime; e.snapshot_uptime_ms = uptime - 100
            self.ingest(e)
            live = self.storage.get_live_snapshot("test-device", uptime)
            with self.storage._lock:
                full = live_projection(self.storage.connection, "test-device", "77", live["trip_number"], uptime)
            ordered = lambda v: {k: sorted(v[k], key=repr) for k in ("can_latest_frames", "measurements", "dbc_measurements")}
            for key in ("can_latest_frames", "measurements", "dbc_measurements"):
                self.assertEqual(ordered(full)[key], ordered(live["publish"])[key], key)
        self.assertEqual(4000 - 3900, [x for x in live["publish"]["dbc_measurements"] if x["can_id"] == 0x208][0]["age_ms"])

    def test_schema4_database_migration_preserves_rows(self):
        self.ingest(self.part())
        self.storage.connection.execute("PRAGMA user_version=4")
        self.storage.connection.commit(); self.storage.close()
        self.storage=TelemetryStorage(self.path)
        self.assertEqual(1,self.storage.count("messages"))
        self.assertEqual(STORAGE_SCHEMA_VERSION,self.storage.connection.execute("PRAGMA user_version").fetchone()[0])
        self.assertIsNotNone(self.storage.migration_backup_path)

    def test_trip_deletion_cascades_and_reingest_allocates_new_trip(self):
        e=self.part(); self.ingest(e)
        self.assertEqual(1,self.storage.delete_trip("test-device","77",0))
        self.assertIsNone(self.storage.get_can_snapshot("test-device",77,1))
        result=self.ingest(e)
        self.assertEqual(1,result["trip_number"])
        self.assertEqual(1,self.storage.get_can_snapshot("test-device",77,1)["trip_number"])
        self.assertEqual([],self.storage.connection.execute("PRAGMA foreign_key_check").fetchall())

    def test_mqtt_worker_handles_v5_without_log_errors(self):
        from backend.core.config import MqttConfiguration
        from backend.ingest.mqtt import MqttSubscriber
        from test_backend_mqtt import FakeClient
        client=FakeClient()
        subscriber=MqttSubscriber(MqttConfiguration("example",1883,self.adapter.expected_topic,"test"),
                                  self.adapter,lambda _:client,log_mode="full",log_sink=lambda _:None)
        subscriber.start(network=False)
        try:
            subscriber._on_connect(client,None,None,0,None)
            message=type("Message",(),dict(topic=self.topic,payload=self.part().SerializeToString()))()
            subscriber._on_message(client,None,message); subscriber._queue.join(); subscriber._logs.join()
            self.assertEqual(1,subscriber.accepted); self.assertEqual(0,subscriber.log_errors)
        finally: self.assertTrue(subscriber.stop())

    def test_nanopb_firmware_bytes(self):
        folder=os.environ.get("WAVECAR_FIRMWARE_FIXTURE_DIR")
        if not folder: self.skipTest("Run CAN host tests and set WAVECAR_FIRMWARE_FIXTURE_DIR")
        wire=(Path(folder)/"can_v5_full72.pb").read_bytes()
        e=pb.TelemetryEnvelopeV5.FromString(wire)
        self.assertEqual(1,e.part_count); self.assertEqual(72,len(e.raw_frames))
        self.adapter.on_message(self.topic,wire)
        state=self.storage.get_can_snapshot(e.device_id,e.boot_id,e.snapshot_id)
        self.assertTrue(state["complete"]); self.assertEqual(72,len(state["raw_frames"]))
        record=self.storage.get_trip_message(e.device_id,str(e.boot_id),0,e.sequence_number)
        self.assertTrue(record["gps"]["fix_valid"]); self.assertTrue(record["gps"]["speed_valid"])
        self.assertTrue(record["mobile_network"]["present"]); self.assertEqual(500,record["gps"]["age_ms"])

    def test_dynamic_byte_partitions_reassemble_out_of_order(self):
        folder=os.environ.get("WAVECAR_FIRMWARE_FIXTURE_DIR")
        if not folder: self.skipTest("Missing firmware fixture directory")
        first=(Path(folder)/"can_v5_dynamic_part0.pb").read_bytes()
        header=pb.TelemetryEnvelopeV5.FromString(first)
        self.assertGreater(header.part_count,1)
        for index in reversed(range(header.part_count)):
            wire=(Path(folder)/f"can_v5_dynamic_part{index}.pb").read_bytes()
            self.adapter.on_message(self.topic,wire)
            self.assertEqual("duplicate",self.adapter.on_message(self.topic,wire)["status"])
        state=self.storage.get_can_snapshot(header.device_id,header.boot_id,header.snapshot_id)
        self.assertTrue(state["complete"]); self.assertEqual(200,len(state["raw_frames"]))

    def test_nonuniform_parts_and_wrong_total(self):
        first=self.part(); first.snapshot_frame_count=11; first.store_health.stored_ids=11
        # Move 3 samples into the other part: valid byte-based partition lengths 7 and 4.
        second=self.part(1); second.raw_frames.extend(first.raw_frames[-3:]); del first.raw_frames[-3:]
        self.ingest(first); self.ingest(second)
        self.assertTrue(self.storage.get_can_snapshot("test-device",77,1)["complete"])
        bad=self.part(snapshot=2,sequence=11); self.ingest(bad)
        last=self.part(1,snapshot=2,sequence=12); last.ClearField("raw_frames")
        with self.assertRaises(IngestionError): self.ingest(last)

    def test_binary_consumer_bound(self):
        self.assertEqual(4096,self.adapter.payload_limit(self.topic))
        with self.assertRaises(IngestionError): self.adapter.on_message(self.topic,bytes(4097))

if __name__=="__main__": unittest.main()

import unittest
from backend.generated import telemetry_pb2 as pb
from backend.live.live_fuel import LiveFuel
from backend.core.storage import TelemetryStorage


def sample(t, *, air=64, rpm=1000, torque=50, pedal=20, speed=36, temperature=44):
    e = pb.TelemetryEnvelopeV5(schema_version=5, device_id='fuel-test', boot_id=1,
        sequence_number=t//1000, uptime_ms=t, snapshot_uptime_ms=t, snapshot_id=t, part_count=1)
    frames = [(0x208, int(rpm*8).to_bytes(2,'big')+bytes([torque,pedal,0,0,0,0])),
              (0x38d, int(speed*100).to_bytes(2,'big')+int(t//10).to_bytes(2,'big')+bytes(4)),
              (0x3ce, bytes([0,0,0,0,50,temperature,0,0]))]
    if air is not None:
        frames.append((0x468, bytes([0,0,air,0,0,0])))
    for can_id,data in frames:
        e.raw_frames.add(can_id=can_id,dlc=len(data),data=data,last_seen_uptime_ms=t)
    e.snapshot_frame_count=len(e.raw_frames)
    return e


class LiveFuelTest(unittest.TestCase):
    def test_incremental_formula_and_temperature_ignored(self):
        f=LiveFuel()
        for seq,t in enumerate((1000,2000,3000)):
            f.add(sample(t,temperature=44+seq*20).SerializeToString(),seq)
        r=f.result()
        self.assertAlmostEqual(r['liters'],.7136*2/3600)
        self.assertEqual(r['observed_seconds'],2)
        self.assertAlmostEqual(r['l_per_100km'],r['liters']/.02*100)
        self.assertFalse(r['temperature_correction'])

    def test_gap_missing_air_and_cutoff(self):
        f=LiveFuel()
        for seq,t in enumerate((1000,2000,6000,7000)):
            f.add(sample(t).SerializeToString(),seq)
        self.assertEqual(f.result()['observed_seconds'],2)
        f=LiveFuel()
        f.add(sample(1000,air=None).SerializeToString(),0)
        f.add(sample(2000,air=None).SerializeToString(),1)
        self.assertIsNone(f.result()['liters'])
        for seq,t in enumerate((3000,4000),2):
            f.add(sample(t,air=None,torque=44,pedal=0).SerializeToString(),seq)
        self.assertEqual(f.result()['liters'],0)
        self.assertEqual(f.result()['rate_lh'],0)

    def test_multipart_same_instant_is_integrated_once(self):
        f=LiveFuel()
        for seq,t in enumerate((1000,1000,2000,2000,3000,3000)):
            e=sample(t)
            # Exercise split frames with the same acquisition timestamp.
            frames=list(e.raw_frames);del e.raw_frames[:]
            e.raw_frames.extend(frames[:1] if seq%2==0 else frames[1:])
            f.add(e.SerializeToString(),seq)
        self.assertAlmostEqual(f.result()['liters'],.7136*2/3600)
        self.assertEqual(f.result()['observed_seconds'],2)

    def test_sequence_gap_stale_frames_and_engine_off(self):
        f=LiveFuel()
        f.add(sample(1000).SerializeToString(),0)
        f.add(sample(2000).SerializeToString(),2)
        self.assertIsNone(f.result()['liters'])
        e=sample(4000)
        for frame in e.raw_frames:
            frame.last_seen_uptime_ms=1000
        f.add(e.SerializeToString(),3)
        self.assertIsNone(f.result()['rate_lh'])
        for seq,t in enumerate((5000,6000),4):
            f.add(sample(t,rpm=0,air=None).SerializeToString(),seq)
        self.assertEqual(f.result()['liters'],0)

    def test_live_api_repoll_reload_late_insert_and_boot_isolation(self):
        s=TelemetryStorage(':memory:')
        try:
            def insert(t,boot=1):
                e=sample(t);e.boot_id=boot
                s.ingest(e,e.SerializeToString(),t,semantic_measurements=[],
                         dbc_measurements=[],decoder_dbc_sha256='f'*64)
            def fuel():
                return s.get_live_snapshot('fuel-test',3000)['current_trip']['fuel_estimate']
            insert(1000);insert(3000)
            original=fuel()
            self.assertEqual(original,fuel())
            insert(2000)
            self.assertAlmostEqual(fuel()['liters'],.7136*2/3600)
            updated=fuel()
            s._current_trip.cache.clear()
            self.assertEqual(fuel()['liters'],updated['liters'])
            insert(4000,boot=2)
            self.assertIsNone(fuel()['liters'])
        finally:
            s.close()


if __name__=='__main__':
    unittest.main()

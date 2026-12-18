import unittest
import test_trip_history_replay as fixtures
from backend.trips.trip_overview import calculate, fuel_rate
from backend.ingest.decoder import parse_wire_envelope
DEVICE=fixtures.DEVICE


class FuelModelTests(unittest.TestCase):
    def test_warm_formula_cutoff_and_missing_inputs(self):
        self.assertAlmostEqual(fuel_rate(1000,50,20,64,30),.7136)
        self.assertEqual(fuel_rate(0,None,None,None,None),0)
        self.assertEqual(fuel_rate(1000,44,0,None,30),0)
        self.assertIsNone(fuel_rate(1000,44,0,64,None))
        self.assertIsNone(fuel_rate(1000,50,20,None,30))
        self.assertIsNone(fuel_rate(None,50,20,64,30))
        self.assertAlmostEqual(fuel_rate(300,40,0,64,0),.22)


class OverviewTests(unittest.TestCase):
    setUp=fixtures.TripHistoryTests.setUp
    tearDown=fixtures.TripHistoryTests.tearDown

    def raw(self, transform):
        c=self.storage.connection
        for row in c.execute('SELECT id,raw_payload FROM messages').fetchall():
            e=parse_wire_envelope(row['raw_payload']);transform(e)
            c.execute('UPDATE messages SET raw_payload=? WHERE id=?',(e.SerializeToString(),row['id']))
        c.commit()

    def add_air(self,e):
        e.raw_frames.add(can_id=0x468,dlc=6,data=bytes([0,0,64,0,0,0]),last_seen_uptime_ms=e.uptime_ms)

    def test_means_route_events_missing_air(self):
        r=calculate(self.h,DEVICE,self.trip)
        self.assertAlmostEqual(r['speed_mean_kmh'],30)
        self.assertAlmostEqual(r['rpm_mean'],1000)
        self.assertAlmostEqual(r['speed_max_kmh'],30);self.assertAlmostEqual(r['rpm_max'],1000)
        self.assertEqual(r['speed_observed_seconds'],20)
        self.assertEqual(r['events_total'],self.h.detail(DEVICE,self.trip)['statistics']['events'])
        self.assertIsNone(r['fuel']['liters']);self.assertIsNone(r['fuel']['l_per_100km'])
        self.assertEqual(r['route']['points'],21);self.assertEqual(len(r['route']['paths']),1)
        self.assertAlmostEqual(r['route']['paths'][0][0][0],9.1,places=5)
        self.assertAlmostEqual(r['route']['paths'][0][0][1],45.1,places=5)
        self.assertAlmostEqual(r['route']['paths'][0][-1][0],9.102,places=5)
        self.assertAlmostEqual(r['route']['paths'][0][-1][1],45.102,places=5)

    def test_fuel_integrates_and_uses_same_observed_distance(self):
        self.raw(self.add_air);r=calculate(self.h,DEVICE,self.trip)
        fuel=r['fuel'];expected=.7136*20/3600
        self.assertAlmostEqual(fuel['liters'],expected)
        self.assertAlmostEqual(fuel['distance_km'],.2)
        self.assertAlmostEqual(fuel['l_per_100km'],expected/.2*100)
        self.assertAlmostEqual(fuel['peak_l_per_100km'],expected/.2*100)   # viaggio più corto di una finestra
        self.assertEqual(fuel['coverage_percent'],100)
        self.assertFalse(fuel['temperature_correction'])
        self.assertEqual(fuel['calibration'],'user_supplied_not_physically_validated')

    def test_gaps_do_not_add_fuel_or_connect_route(self):
        self.raw(self.add_air);c=self.storage.connection
        c.execute('DELETE FROM driving_trip_observations WHERE CAST(acquired_us AS INTEGER)>6000000 AND CAST(acquired_us AS INTEGER)<16000000')
        c.commit();r=calculate(self.h,DEVICE,self.trip)
        self.assertEqual(r['fuel']['observed_seconds'],10)
        self.assertAlmostEqual(r['fuel']['liters'],.7136*10/3600)
        self.assertEqual(len(r['route']['paths']),2)
        self.assertEqual(r['fuel']['coverage_percent'],50)

    def test_temperature_ignored_and_distance_required_for_ratio(self):
        self.raw(self.add_air);baseline=calculate(self.h,DEVICE,self.trip)['fuel']['liters']
        def temperature(e):
            e.raw_frames.add(can_id=0x3ce,dlc=8,data=bytes([0,0,0,0,50,44,0,0]),last_seen_uptime_ms=e.uptime_ms)
        self.raw(temperature)
        self.assertEqual(calculate(self.h,DEVICE,self.trip)['fuel']['liters'],baseline)
        def no_wheels(e):
            frames=[f for f in e.raw_frames if f.can_id!=0x38d];e.ClearField('raw_frames');e.raw_frames.extend(frames)
            for f in e.raw_frames:
                if f.can_id==0x208:f.data=bytes.fromhex('1f40321400000000')
        self.raw(no_wheels);result=calculate(self.h,DEVICE,self.trip)
        self.assertIsNotNone(result['fuel']['liters']);self.assertIsNone(result['fuel']['l_per_100km'])
        self.assertIsNone(result['speed_mean_kmh'])

    def test_stale_can_zero_distance_and_no_gps(self):
        def change(e):
            self.add_air(e)
            for f in e.raw_frames:
                if f.can_id==0x38d:f.data=bytes(8)
                if f.can_id==0x208:f.data=bytes.fromhex('1770321400000000')
        self.raw(change)
        c=self.storage.connection;c.execute('UPDATE driving_trip_observations SET latitude=NULL,longitude=NULL,gps_acquired_us=NULL');c.commit()
        r=calculate(self.h,DEVICE,self.trip)
        self.assertGreater(r['fuel']['liters'],0);self.assertIsNone(r['fuel']['l_per_100km'])
        self.assertEqual(r['speed_mean_kmh'],0);self.assertEqual(r['rpm_mean'],750)
        self.assertEqual(r['route']['paths'],[])
        def stale(e):
            for f in e.raw_frames:f.last_seen_uptime_ms=max(0,e.uptime_ms-3000)
        self.raw(stale);r=calculate(self.h,DEVICE,self.trip)
        self.assertLess(r['fuel']['observed_seconds'],20)

    def test_multipart_same_acquisition_not_double_counted(self):
        self.raw(self.add_air);before=calculate(self.h,DEVICE,self.trip);c=self.storage.connection
        rows=c.execute('SELECT message_id,acquired_us FROM driving_trip_observations ORDER BY message_id').fetchall()
        c.execute('UPDATE driving_trip_observations SET acquired_us=? WHERE message_id=?',(rows[0]['acquired_us'],rows[1]['message_id']))
        c.commit();r=calculate(self.h,DEVICE,self.trip)
        self.assertEqual(r['speed_observed_seconds'],before['speed_observed_seconds'])
        self.assertAlmostEqual(r['fuel']['liters'],before['fuel']['liters'])

    def test_eco_idle_engine_stop_and_ambient_temperature(self):
        n=[-1]
        def scene(e):
            n[0]+=1;i=n[0]
            for f in e.raw_frames:
                if f.can_id==0x208:f.data=bytes.fromhex('0000000000000000' if 5<=i<10 else '1f40320000000000')
                if f.can_id==0x38d and i<10:f.data=bytes.fromhex('0000')+f.data[2:]
            e.raw_frames.add(can_id=0x5b2,dlc=8,data=bytes([0,0,120,0,0,0,0,0]),last_seen_uptime_ms=e.uptime_ms)
        self.raw(scene);r=calculate(self.h,DEVICE,self.trip);eco=r['eco']
        self.assertAlmostEqual(eco['idle_s'],5);self.assertAlmostEqual(eco['stop_s'],5);self.assertEqual(eco['stops'],1)
        self.assertGreater(eco['moving_s'],0);self.assertEqual(eco['fast_s'],0)
        self.assertEqual(r['ambient_c'],{'mean':20.0,'min':20.0,'max':20.0})

    def test_without_ambient_frames_there_is_no_temperature(self):
        self.assertIsNone(calculate(self.h,DEVICE,self.trip)['ambient_c'])


if __name__=='__main__':unittest.main()

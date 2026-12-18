import json
import sqlite3
import unittest
from pathlib import Path
from backend.core.storage import TelemetryStorage
from backend.driving.driving_storage import EventReassemblyService
from backend.driving.driving_events_v2 import feed,changes,GROUPS
from backend.driving.driving_score_v2 import evaluate,build_episodes,health_intervals
from backend.driving.driving_contract import pb,validate
from google.protobuf import descriptor_pb2, descriptor_pool, message_factory

ROOT=Path(__file__).resolve().parents[1]
PACKETS=[bytes.fromhex(v) for v in json.loads((ROOT/'test/data/driving_v1_packets.json').read_text())['packets_hex']]

class DrivingV2Tests(unittest.TestCase):
    def setUp(self):
        self.s=TelemetryStorage(':memory:');self.r=EventReassemblyService(self.s)
    def tearDown(self):self.s.close()
    def send(self,i,t=1000):return self.r.ingest(PACKETS[i],received_at_ms=t)
    def test_partial_identity_updates_stable_order_and_reconnect(self):
        self.send(1);first=feed(self.s,'drive-test',{},1)
        self.assertIsNone(first['items'][0]['event']);pk=first['items'][0]['id']
        self.send(3,2000);self.send(0,3000);self.send(2,4000)
        page=feed(self.s,'drive-test',{},10)
        self.assertEqual(page['items'][1]['id'],pk)
        self.assertEqual(page['items'][1]['first_received_at_ms'],1000)
        self.assertEqual(page['items'][1]['last_received_at_ms'],4000)
        updated=changes(self.s,'drive-test',{},first['watermark'])
        self.assertEqual({x['id'] for x in updated['items']},{x['id'] for x in page['items']})
        watermark=updated['after'];self.send(2,5000)
        self.assertEqual(changes(self.s,'drive-test',{},watermark)['items'],[])
    def test_keyset_ties_new_arrivals_scope_and_filters(self):
        for i in (0,3,6):self.send(i)
        first=feed(self.s,'drive-test',{},2)
        self.send(9)
        second=feed(self.s,'drive-test',{},2,first['next_cursor'])
        self.assertEqual(len(second['items']),1)
        self.assertFalse({p['id'] for p in first['items']}&{p['id'] for p in second['items']})
        with self.assertRaises(ValueError):feed(self.s,'other',{},2,first['next_cursor'])
        self.assertEqual(len(feed(self.s,'drive-test',{'group':'braking'},10)['items']),2)
        self.assertEqual(feed(self.s,'drive-test',{'q':'does-not-exist'},10)['items'],[])
    def test_gap_filter_before_limit_boot_104_105(self):
        c=self.s.connection
        for boot,n in [('999',120),('12104334312170991635',44),('5619955864677232731',43)]:
            c.executemany('INSERT INTO driving_sequence_gaps VALUES(?,?,?,?)',
                [('drive-test',boot,str(i*2).zfill(20),str(i*2).zfill(20)) for i in range(n)])
        for boot,n in [('12104334312170991635',44),('5619955864677232731',43)]:
            result=self.r.health('drive-test',boot,gap_limit=None)
            self.assertEqual(len(result['sequence_gaps']),n);self.assertFalse(result['sequence_gaps_truncated'])
    def test_expiry_keeps_orphans_and_late_summary(self):
        self.send(1);self.r.cleanup(10**15);self.send(0);self.send(2)
        self.assertTrue(feed(self.s,'drive-test',{})['items'][0]['transport_complete'])
    def test_schema_v1_field_and_enum_compatibility(self):
        legacy=descriptor_pb2.FileDescriptorProto.FromString((ROOT/'test/data/driving_v1_descriptor.bin').read_bytes())
        current=descriptor_pb2.FileDescriptorProto.FromString(pb.DESCRIPTOR.serialized_pb)
        for message in legacy.message_type:
            now=next(m for m in current.message_type if m.name==message.name)
            for f in message.field:
                self.assertEqual(f,next(x for x in now.field if x.number==f.number))
        self.assertEqual(list(legacy.enum_type),list(current.enum_type))
        pool=descriptor_pool.DescriptorPool()
        # Load dependencies including nanopb descriptor into an independent v1 pool.
        def load(d):
            for dep in d.dependencies:load(dep)
            try:pool.AddSerializedFile(d.serialized_pb)
            except TypeError:pass
        for dep in pb.DESCRIPTOR.dependencies:load(dep)
        pool.AddSerializedFile(legacy.SerializeToString())
        old=message_factory.GetMessageClass(pool.FindMessageTypeByName('driving.DrivingEventBatch'))
        for raw in PACKETS:self.assertEqual(old.FromString(raw).event_id,validate(raw).event_id)
    def test_episode_identity_and_no_artificial_score(self):
        for i in (0,3):self.send(i)
        items=self.r.list('drive-test')
        items[0]['event']['start_us']=items[1]['event']['start_us'];items[0]['event']['end_us']=items[1]['event']['end_us']
        eps=build_episodes(items);self.assertEqual(len(eps),1);self.assertEqual(len(eps[0]['members']),2)
        other=json.loads(json.dumps(items[0]));other['identity']['device_id']='other';items.append(other)
        self.assertEqual(len(build_episodes(items)),2)
        score=evaluate(items,eps,{'driving_seconds':1000},{})
        self.assertIsNone(score['overall']);self.assertTrue(all(d['score'] is None for d in score['dimensions'].values()))
        self.assertEqual(score,evaluate(items,eps,{'driving_seconds':1000},{}))
    def test_taxonomy_partition(self):
        types=[t for _,values in GROUPS.values() for t in values]
        self.assertEqual(sorted(types),list(range(1,24)))
    def test_health_intervals_recover_after_historical_counter_increase(self):
        for i,count in enumerate((1,1,2,2)):
            b=pb.DrivingEventBatch(schema_version=1,device_id='drive-test',boot_id=99,
                acquisition_session=1,detector_version=2,signal_profile='psa-d281a178-openleo-v1',
                chunk_count=1,batch_sequence=i+1)
            b.health.acquisition_session=1;b.health.interval_start_us=i*1000000
            b.health.observed_at_us=(i+1)*1000000;b.health.controller_overflow_observations=count
            self.r.ingest(b.SerializeToString())
        intervals=health_intervals(self.s.connection,'drive-test',{'99'})
        self.assertEqual([x['status'] for x in intervals],['unknown','observed_no_counter_increase','degraded','observed_no_counter_increase'])
        self.assertTrue(all('unknown' in x['detector_coverage'] for x in intervals))
    def test_v2_runs_never_overwrite_legacy_score(self):
        from backend.driving.driving_service import DrivingAnalyticsService
        c=self.s.connection
        c.execute("INSERT INTO physical_trips VALUES(1,'drive-test','PARTIAL','partial',NULL,1,1000)")
        c.execute("INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin) VALUES(1,'drive-test','99','0','2000000','manual')")
        c.commit();a=DrivingAnalyticsService(self.s,self.r)
        try:
            original=json.dumps(a.calculate('drive-test',1))
            c.execute('INSERT INTO driving_analytics VALUES(?,?,?,?,?)',(1,a.engine.config.version,1,1000,original));c.commit()
            a.calculate('drive-test',1)
            self.assertEqual(c.execute('SELECT result FROM driving_analytics').fetchone()[0],original)
            self.assertEqual(c.execute('SELECT COUNT(*) FROM driving_v2_runs').fetchone()[0],2)
        finally:a.close()
    def test_prune_runs_keeps_only_the_latest_per_trip(self):
        from backend.driving.driving_events_v2 import prune_runs, RUNS_KEPT
        c=self.s.connection
        for trip in (1,2):c.execute("INSERT INTO physical_trips VALUES(?,'drive-test','PARTIAL','partial',NULL,1,1000)",(trip,))
        for i in range(5):
            for trip in (1,2):c.execute("INSERT INTO driving_v2_runs(trip_id,boundary_version,calculated_at_ms,input_sha256,result) VALUES(?,?,?,?,?)",(trip,1,i,'h','{"n":%d}'%i))
        self.assertEqual(prune_runs(c,1),5-RUNS_KEPT)
        self.assertEqual(c.execute('SELECT COUNT(*) FROM driving_v2_runs WHERE trip_id=2').fetchone()[0],5)
        self.assertEqual(prune_runs(c),5-RUNS_KEPT)
        self.assertEqual([r[0] for r in c.execute('SELECT result FROM driving_v2_runs WHERE trip_id=1 ORDER BY id DESC')],['{"n":4}','{"n":3}'])
        self.assertEqual(prune_runs(c),0)
    def test_current_production_cpp_detector_codec_peak_and_thresholds(self):
        raw=bytes.fromhex((ROOT/'test/data/driving_v2_codec.hex').read_text())
        self.r.ingest(raw);item=feed(self.s,'drive-test',{})['items'][0]
        self.assertEqual(item['detector_version'],2)
        self.assertEqual(item['metric']['unit'],'m/s²')
        self.assertEqual(item['metric']['peak_us'],'1260000')
        self.assertAlmostEqual(item['metric']['threshold_entry'],3.5)
        self.assertAlmostEqual(item['event']['peak_values'][0]['value'],-4.8,places=5)
        self.assertEqual(item['identity']['boot_id'],str(2**64-1))

if __name__=='__main__':unittest.main()

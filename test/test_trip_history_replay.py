import csv
import hashlib
import io
import json
import sqlite3
import tempfile
import unittest
import threading
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from urllib.request import urlopen,Request
from urllib.error import HTTPError
from pathlib import Path
from backend.core.storage import TelemetryStorage
from backend.ingest.service import IngestionService
from backend.generated.telemetry_pb2 import TelemetryEnvelopeV5

ROOT=Path(__file__).resolve().parents[1]
DEVICE='drive-test';BOOT=str(2**64-1)

def seed(service,boot=int(BOOT),utc=True,base_ms=0):
    for i in range(21):
        t=(i+1)*1000
        b=TelemetryEnvelopeV5(schema_version=5,device_id=DEVICE,boot_id=boot,sequence_number=i,
            uptime_ms=t,snapshot_id=i+1,snapshot_uptime_ms=t,part_count=1,snapshot_frame_count=3)
        b.can_health.frames_received=3;b.store_health.capacity=2304;b.store_health.stored_ids=3
        b.utc_valid=utc;b.utc_timestamp_ms=1700000000000+base_ms+t if utc else 0
        for can_id,data in [(0x208,bytes.fromhex('1f40320000000000')),(0x30d,bytes.fromhex('0bb80bb80bb80bb8')),
                            (0x38d,bytes.fromhex('0bb8')+(i*100).to_bytes(2,'big')+bytes.fromhex('af000400'))]:
            b.raw_frames.add(can_id=can_id,dlc=8,data=data,last_seen_uptime_ms=t)
        b.gps.fix_valid=True;b.gps.latitude=45.1+i*.0001;b.gps.longitude=9.1+i*.0001
        b.gps.fix_mode=3;b.gps.fix_mode_valid=True
        service.ingest_hex(b.SerializeToString().hex())
    service.analytics.backfill(DEVICE)

class TripHistoryTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.storage=TelemetryStorage(Path(self.tmp.name)/'test.sqlite3')
        self.service=IngestionService(self.storage);seed(self.service)
        for raw in json.loads((ROOT/'test/data/driving_v1_packets.json').read_text())['packets_hex']:
            self.service.driving.ingest(bytes.fromhex(raw))
        self.service.analytics.sessionize(DEVICE)
        self.h=self.service.trip_history;self.r=self.service.trip_replay;self.trip=self.h.list({})['items'][0]['id']
    def tearDown(self):self.service.analytics.close();self.storage.close();self.tmp.cleanup()
    def detail(self,trip=None):return self.h.detail(DEVICE,self.trip if trip is None else trip)
    def preview(self,operation,**data):
        return self.h.preview(DEVICE,dict(operation=operation,trip_id=self.trip,expected_version=self.detail()['version'],**data))
    def apply(self,operation,**data):
        return self.h.apply(DEVICE,self.preview(operation,**data)['preview_token'])
    def acquired_digest(self):
        c=self.storage.connection
        return hashlib.sha256(b''.join(row[0] for row in c.execute('SELECT raw_payload FROM messages ORDER BY id'))+
            b''.join(row[0] for row in c.execute('SELECT payload FROM driving_packets ORDER BY id'))).hexdigest()
    def test_list_computes_the_costly_statistics_only_for_the_page_it_returns(self):
        """P1: with no filter on the statistics the list needs only each trip's clock, then the statistics of the 25 shown, without the v2 episodes."""
        real=self.h.snapshots

        def many(c,device):
            base=next(iter(real(c,device).values()))
            return {i:{**base,'id':base['id']+i} for i in range(3)}
        calls=[];original=self.h.stats

        def spy(c,device,segments,clock=None,episodes=True):
            calls.append((clock is not None,episodes));return original(c,device,segments,clock,episodes)
        with patch.object(self.h,'snapshots',many),patch.object(self.h,'stats',spy):
            page=self.h.list({},1)
            self.assertEqual((page['total'],len(page['items']),calls),(3,1,[(True,False)]))
            self.assertIsNone(page['items'][0]['statistics']['episodes'])          # the list never counts the deprecated v2 episodes
            self.assertIsNotNone(page['items'][0]['statistics']['clock'])
            calls.clear()
            self.assertEqual(self.h.list({'data_category':'with_can'},1)['total'],3)
            self.assertEqual(len(calls),3)                                          # a filter that reads them needs every trip
        self.assertIsNotNone(self.detail()['statistics']['episodes'])               # the detail of one trip keeps the count

    def test_rename_metadata_and_restore_fallback_without_payload_mutation(self):
        original=self.acquired_digest();self.apply('rename',name='Casa → Ufficio')
        self.assertEqual(self.detail()['display_name'],'Casa → Ufficio')
        self.apply('metadata',notes='Traffico\nPioggia');self.assertEqual(self.detail()['management']['notes'],'Traffico\nPioggia')
        self.apply('rename',name=' ');self.assertEqual(self.detail()['display_name'],f'Viaggio {self.trip}')
        self.assertEqual(original,self.acquired_digest())
        for name in ('x'*161,'x\x00y',5):
            with self.assertRaises(ValueError):self.preview('rename',name=name)
    def test_live_trip_name_is_used_until_the_physical_trip_gets_its_own(self):
        boot=self.detail()['segments'][0]['boot_id']
        number=self.storage.connection.execute('SELECT trip_number FROM messages WHERE device_id=? AND boot_id=? LIMIT 1',(DEVICE,boot)).fetchone()[0]
        self.storage.rename_trip(DEVICE,boot,number,'Percorso Notturno')
        self.assertEqual(self.detail()['display_name'],'Percorso Notturno')
        self.assertEqual(self.h.list({})['items'][0]['display_name'],'Percorso Notturno')
        self.assertEqual(self.h.list({'name':'notturno'})['total'],1)
        self.apply('rename',name='Casa → Ufficio');self.assertEqual(self.detail()['display_name'],'Casa → Ufficio')
    def test_archive_remove_restore_are_logical(self):
        original=self.acquired_digest();self.apply('archive');self.assertEqual(self.h.list({})['items'],[])
        self.assertEqual(len(self.h.list({'status':'archived'})['items']),1)
        self.apply('restore');self.assertEqual(len(self.h.list({})['items']),1)
        self.apply('remove');self.assertEqual(self.h.list({})['items'],[])
        self.assertEqual(original,self.acquired_digest());self.apply('restore')
    def test_can_category_is_independent_from_score_and_distance(self):
        stat=self.detail()['statistics']
        self.assertTrue(stat['has_can'])
        self.assertIsNone(stat['score_v2']['overall'])
        self.assertEqual(self.h.list({'data_category':'with_can'})['total'],1)
        self.assertEqual(self.h.list({'data_category':'incomplete'})['total'],0)
        # Retain GNSS, health counters and observations, remove CAN from fixture.
        from backend.ingest.decoder import parse_wire_envelope
        for r in self.storage.connection.execute('SELECT id,raw_payload FROM messages').fetchall():
            e=parse_wire_envelope(r['raw_payload']);e.ClearField('raw_frames')
            self.storage.connection.execute('UPDATE messages SET raw_payload=? WHERE id=?',(e.SerializeToString(),r['id']))
        self.storage.connection.commit()
        self.assertFalse(self.detail()['statistics']['has_can'])
        self.assertEqual(self.h.list({'data_category':'with_can'})['total'],0)
        self.assertEqual(self.h.list({'data_category':'incomplete'})['total'],1)
        self.assertEqual(self.h.list({'data_category':'all'})['total'],1)

    def test_favorite_ids_filter_before_pagination_and_scope(self):
        child=self.apply('split',boot_id=BOOT,at_us='11000000')['new_trip_ids'][0]
        filters={'favorite_ids':str(child),'data_category':'with_can'}
        page=self.h.list(filters,1)
        self.assertEqual([v['id'] for v in page['items']],[child])
        self.assertEqual(page['total'],1);self.assertIsNone(page['next_cursor'])
        self.assertEqual(self.h.list({'favorite_ids':'0'})['total'],0)
        for f in ({'favorite_ids':'x'},{'favorite_ids':'-1'},{'data_category':'invalid'}):
            with self.assertRaises(ValueError):self.h.list(f)
    def test_favorites_live_in_the_database_and_filter_the_list(self):
        self.assertEqual(self.h.favorites(),{'ids':[]})
        self.assertFalse(self.h.list({})['items'][0]['favorite'])
        done=self.h.set_favorites({'add':[self.trip,999999999,self.trip],'remove':[]})
        self.assertEqual(done,{'ids':[self.trip],'ignored':1})                    # an unknown id (old browser list) is ignored, a repeat is not an error
        self.assertTrue(self.h.list({})['items'][0]['favorite'])
        self.assertEqual(self.h.list({'favorites':'true'})['total'],1)
        self.assertEqual(self.h.list({'favorites':'false'})['total'],0)
        self.assertEqual(self.h.set_favorites({'add':[],'remove':[self.trip]}),{'ids':[],'ignored':0})
        self.assertEqual(self.h.list({'favorites':'true'})['total'],0)
        self.assertEqual(self.h.list({'favorites':'false'})['total'],1)
        for bad in ({'add':[True]},{'add':['1']},{'add':[0]},{'add':[2**63]},{'remove':[-1]},{'add':list(range(1,502))},{'add':5},[]):
            with self.assertRaises(ValueError):self.h.set_favorites(bad)
        with self.assertRaises(ValueError):self.h.list({'favorites':'maybe'})

    def test_a_database_made_before_the_favorites_table_opens_and_gets_it(self):
        """An existing database at the current schema version must be completed on start, not refused (the additive tables are created when missing)."""
        self.h.set_favorites({'add':[self.trip],'remove':[]})
        path=self.storage._path;self.service.analytics.close();self.storage.close()
        raw=sqlite3.connect(path);raw.execute('DROP TABLE trip_favorites');raw.commit();raw.close()
        self.storage=TelemetryStorage(path)                                       # raised 'invalid trip history schema: trip_favorites' before the fix
        self.service=IngestionService(self.storage)
        self.assertEqual(self.service.trip_history.favorites(),{'ids':[]})
        self.assertEqual(self.service.trip_history.set_favorites({'add':[self.trip],'remove':[]})['ids'],[self.trip])
    def test_favorites_routes_and_the_old_browser_filter_still_work(self):
        from backend.trips.trip_api import TripRoutes
        routes=TripRoutes(self.service)
        self.assertEqual(routes.get('/driving/trip-favorites',{}),(200,{'ids':[]}))
        self.assertEqual(routes.post('/driving/trip-favorites',{'add':[self.trip]}),(200,{'ids':[self.trip],'ignored':0}))
        self.assertEqual(routes.get('/driving/trip-favorites',{})[1]['ids'],[self.trip])
        status,page=routes.get('/driving/trips',{'favorites':['true']})
        self.assertEqual((status,page['total']),(200,1))
        self.assertEqual(self.h.list({'favorite_ids':str(self.trip)})['total'],1)  # the previous parameter keeps working
        with self.assertRaises(ValueError):routes.post('/driving/trip-favorites',{'add':'x'})
        reopened=TelemetryStorage(self.storage._path)                              # the stars survive a restart
        try:
            with reopened.reader() as c:self.assertEqual({r[0] for r in c.execute('SELECT trip_id FROM trip_favorites')},{self.trip})
        finally:reopened.close()
    def test_preview_concurrency_expiry_and_idempotence(self):
        first=self.preview('rename',name='First');other=self.preview('rename',name='Second')
        result=self.h.apply(DEVICE,first['preview_token'])
        self.assertEqual(self.h.apply(DEVICE,first['preview_token'])['operation_id'],result['operation_id'])
        with self.assertRaisesRegex(ValueError,'conflict'):self.h.apply(DEVICE,other['preview_token'])
        expired=self.preview('archive');self.storage.connection.execute('UPDATE physical_trip_previews SET expires_at_ms=0');self.storage.connection.commit()
        with self.assertRaisesRegex(ValueError,'expired'):self.h.apply(DEVICE,expired['preview_token'])
    def test_split_merge_undo_without_telemetry_duplicates(self):
        original=self.acquired_digest();before=self.detail();result=self.apply('split',boot_id=BOOT,at_us='11000000')
        child=result['new_trip_ids'][0]
        self.assertEqual(self.detail()['segments'][0]['end_us'],'10999999')
        self.assertEqual(self.detail(child)['segments'][0]['start_us'],'11000000')
        self.assertEqual(self.acquired_digest(),original)
        merged=self.apply('merge',source_trip_id=child,source_expected_version=self.detail(child)['version'])
        self.assertEqual(len(self.h.list({})['items']),1)
        preview=self.h.preview(DEVICE,{'operation':'undo','operation_id':merged['operation_id']})
        self.h.apply(DEVICE,preview['preview_token']);self.assertEqual(len(self.h.list({})['items']),2)
        self.assertEqual(self.acquired_digest(),original)
    def test_manual_create_transfers_existing_data_only(self):
        segments=[{'boot_id':BOOT,'start_us':'4000000','end_us':'6000000'}]
        with self.assertRaisesRegex(ValueError,'assigned'):self.h.preview(DEVICE,{'operation':'create','segments':segments})
        preview=self.h.preview(DEVICE,{'operation':'create','segments':segments,'transfer_from_trip_ids':[self.trip],'name':'Manuale'})
        self.assertEqual(len(preview['impact']),2)
        result=self.h.apply(DEVICE,preview['preview_token']);self.assertEqual(self.detail(result['new_trip_ids'][0])['name'],'Manuale')
        with self.assertRaisesRegex(ValueError,'no recorded'):self.preview('boundaries',segments=[{'boot_id':BOOT,'start_us':'100000000','end_us':'101000000'}])
    def test_boundaries_preview_invalidation_and_feed_association_updates(self):
        old=self.service.analytics.calculate(DEVICE,self.trip);watermark=self.storage.connection.execute('SELECT MAX(id) FROM driving_event_changes').fetchone()[0]
        p=self.preview('boundaries',segments=[{'boot_id':BOOT,'start_us':'5000000','end_us':'15000000'}])
        self.assertGreater(p['impact'][0]['before']['events'],p['impact'][0]['after']['events'])
        self.assertEqual(len(self.detail()['segments']),1)
        self.h.apply(DEVICE,p['preview_token']);self.assertTrue(self.service.analytics.result(DEVICE,self.trip)['stale'])
        self.assertGreater(self.storage.connection.execute('SELECT MAX(id) FROM driving_event_changes').fetchone()[0],watermark)
        self.assertGreater(self.storage.connection.execute('SELECT COUNT(*) FROM driving_v2_runs').fetchone()[0],0)
        self.assertEqual(len(self.r.events(DEVICE,self.trip)['items']),0)
    def test_cross_boot_requires_reliable_clock(self):
        seed(self.service,boot=99,utc=False)
        segments=[{'boot_id':BOOT,'start_us':'1000000','end_us':'2000000'},{'boot_id':'99','start_us':'1000000','end_us':'2000000'}]
        with self.assertRaisesRegex(ValueError,'UTC'):self.h.parse_segments(self.storage.connection,DEVICE,segments)
    def test_clock_accepts_five_second_spread_but_not_more(self):
        c=self.storage.connection;segments=self.detail()['segments']
        row=c.execute('SELECT message_id,utc_us FROM driving_trip_observations ORDER BY message_id DESC LIMIT 1').fetchone()
        for drift,expected in [(4999999,'utc'),(5000000,'utc'),(5000001,'boot_monotonic')]:
            c.execute('UPDATE driving_trip_observations SET utc_us=? WHERE message_id=?',(str(int(row['utc_us'])+drift),row['message_id']));c.commit()
            clock=self.h.clock(c,DEVICE,segments)
            self.assertEqual(clock['basis'],expected)
            self.assertEqual(clock['utc_start_us'] is not None,expected=='utc')
            self.assertEqual(clock['utc_end_us'] is not None,expected=='utc')
            self.assertEqual(clock['duration_ms'],20000)
    def test_cross_boot_with_stable_utc_keeps_real_gap(self):
        seed(self.service,boot=99,utc=True,base_ms=60000)
        self.service.analytics.sessionize(DEVICE)
        detail=self.detail();self.assertEqual(len(detail['segments']),2)
        page=self.r.samples(DEVICE,self.trip,0,detail['statistics']['duration_ms'],500)
        self.assertEqual({s['boot_id'] for s in page['items']},{BOOT,'99'})
        switch=next(s for s in page['items'] if s['boot_id']=='99')
        self.assertTrue(switch['gap_before']);self.assertGreater(switch['t_ms'],50000)
    def test_raw_inputs_reject_floats_controls_and_invalid_filters(self):
        with self.assertRaises(ValueError):self.preview('boundaries',segments=[{'boot_id':BOOT,'start_us':1.2,'end_us':'3000000'}])
        with self.assertRaises(ValueError):self.preview('metadata',notes='x\x00y')
        with self.assertRaises(ValueError):self.h.list({'with_events':'sometimes'})
        with self.assertRaises(ValueError):self.h.list({'from_utc_ms':'5','to_utc_ms':'1'})
    def test_list_filters_keyset_and_uint64_clocks(self):
        self.apply('split',boot_id=BOOT,at_us='11000000')
        page=self.h.list({'order':'old'},1);next_page=self.h.list({'order':'old'},1,page['next_cursor'])
        self.assertNotEqual(page['items'][0]['id'],next_page['items'][0]['id'])
        # Driving v2 is set aside (ADR-0089): "with events" means with v3 maneuvers.
        self.assertEqual(self.h.list({'with_events':'true'})['items'],[])
        first=self.h.list({'order':'old'},1)['items'][0];segment=first['segments'][0]
        projection={'type_name':'BRAKING','severity_name':'MEDIUM','quality':{'data_incomplete':False,'missed_samples':0},'trace':{'status':'complete'}}
        with self.storage._lock,self.storage.connection as c:
            c.execute('INSERT INTO maneuvers(device_id,boot_id,maneuver_id,start_us,start_key,end_key,primary_type,severity,quality_flags,config_hash,projection,updated_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
                (DEVICE,segment['boot_id'],'1',segment['start_us'],'%020d'%int(segment['start_us']),'%020d'%int(segment['start_us']),1,2,0,'1',json.dumps(projection),0))
        with_maneuvers=self.h.list({'with_events':'true'})['items']
        self.assertEqual([p['id'] for p in with_maneuvers],[first['id']])
        self.assertEqual(with_maneuvers[0]['statistics']['maneuvers']['by_type']['BRAKING']['MEDIUM'],1)
        self.assertEqual(len(self.h.list({'with_events':'false'})['items']),1)
        self.assertEqual(self.h.list({'name':'does not exist'})['items'],[])
        with self.assertRaises(ValueError):self.h.list({},1,page['next_cursor'])
    def test_replay_vehicle_values_only_on_request_decoded_from_the_stored_frames(self):
        detail=self.detail();duration=detail['statistics']['duration_ms']
        first=self.r.samples(DEVICE,self.trip,0,duration,500)['items'][5]
        self.assertNotIn('vehicle',first)
        with self.storage._lock:
            c=self.storage.connection
            snap=c.execute('SELECT snapshot,part FROM can_snapshot_parts_v5 WHERE message_id=?',(first['message_id'],)).fetchone()
            seen=c.execute('SELECT last_seen FROM can_snapshot_frames_v5 WHERE device=? AND boot=? AND snapshot=? LIMIT 1',(DEVICE,first['boot_id'],snap['snapshot'])).fetchone()[0]
            insert='INSERT INTO can_snapshot_frames_v5(device,boot,snapshot,part,extended,can_id,rtr,dlc,data,last_seen) VALUES (?,?,?,?,0,?,0,?,?,?)'
            # 0x412 DOORS_STATUS = DBC bits 51..55 (little endian): the driver door open is bit 3 of byte 7 (1-based). 0x42B left line: 1.28 m, type 2, valid.
            c.execute(insert,(DEVICE,first['boot_id'],snap['snapshot'],snap['part'],0x412,8,bytes.fromhex('0000000000000800'),seen))
            c.execute(insert,(DEVICE,first['boot_id'],snap['snapshot'],snap['part'],0x42B,8,self.left_line_frame(1.28,2),seen))
            c.execute(insert,(DEVICE,first['boot_id'],snap['snapshot'],snap['part'],0x555,8,bytes(8),seen))
            self.storage.connection.commit()
        row=next(s for s in self.r.samples(DEVICE,self.trip,0,duration,500,vehicle=True)['items'] if s['message_id']==first['message_id'])
        names={v['signal_name']:v for v in row['vehicle']}
        self.assertEqual(names['DOORS_STATUS']['value'],1);self.assertEqual(names['DOORS_STATUS']['quality'],1)
        self.assertAlmostEqual(names['DISTANCE_TO_LEFT_LINE']['value'],1.28,places=2)
        self.assertEqual((names['LEFT_LINE_TYPE']['value'],names['LEFT_LINE_VALIDITY_LKA']['value']),(2,1))
        self.assertEqual(names['DOORS_STATUS']['t_ms'],self.r.time_ms(self.r.context(self.storage.connection,DEVICE,self.trip)[1],row['boot_id'],seen*1000))
        self.assertTrue(all((v['can_id'],v['signal_name']) in __import__('backend.trips.trip_replay',fromlist=['x']).VEHICLE_SIGNALS for v in row['vehicle']))
        self.assertNotIn('vehicle',self.r.samples(DEVICE,self.trip,0,duration,500)['items'][5])
    def test_replay_vehicle_blocks_carry_the_fuel_rate_estimate_from_fresh_frames(self):
        from backend.trips.trip_overview import fuel_rate
        detail=self.detail();duration=detail['statistics']['duration_ms']
        first,second=self.r.samples(DEVICE,self.trip,0,duration,500)['items'][5:7]
        self.assertNotIn('fuel_rate_lh',first)
        engine=bytes([0x3E,0x80,120,30,0,0,0,0]);load=bytes([0,0,80,0,0,0]);wheels=bytes([0x13,0x88,0,0,0,0,0,0])   # 2000 giri, coppia 120, pedale 30, aria 80, 50 km/h
        with self.storage._lock:
            c=self.storage.connection
            for row,age_ms in ((first,0),(second,5000)):
                snap=c.execute('SELECT snapshot,part FROM can_snapshot_parts_v5 WHERE message_id=?',(row['message_id'],)).fetchone()
                seen=int(row['acquired_us'])//1000-age_ms
                c.execute('DELETE FROM can_snapshot_frames_v5 WHERE device=? AND boot=? AND snapshot=? AND can_id IN (520,909,1128)',(DEVICE,row['boot_id'],snap['snapshot']))
                for can_id,data in ((0x208,engine),(0x468,load),(0x38d,wheels)):
                    c.execute('INSERT INTO can_snapshot_frames_v5(device,boot,snapshot,part,extended,can_id,rtr,dlc,data,last_seen) VALUES (?,?,?,?,0,?,0,?,?,?)',(DEVICE,row['boot_id'],snap['snapshot'],snap['part'],can_id,len(data),data,seen))
            c.commit()
        items={s['message_id']:s for s in self.r.samples(DEVICE,self.trip,0,duration,500,vehicle=True)['items']}
        self.assertAlmostEqual(items[first['message_id']]['fuel_rate_lh'],fuel_rate(2000,120,30,80,50),places=3)
        self.assertIsNone(items[second['message_id']]['fuel_rate_lh'])   # frame più vecchi di 2 s: niente stima
    @staticmethod
    def left_line_frame(distance,kind):
        """0x42B as the car sends it: byte 6 = heading angle (high bits), type b3..b1, DAA valid b0; byte 7+8 b7..b6 the distance (0.016 m/bit); byte 8 b5 LKA valid."""
        raw=round(distance/.016)&0x3FF
        return bytes([0,0,0,0,0,(kind<<1)|1,raw>>2,((raw&3)<<6)|0x20])
    def test_replay_vehicle_values_of_messages_without_snapshot_come_from_the_stored_rows(self):
        duration=self.detail()['statistics']['duration_ms']
        first=self.r.samples(DEVICE,self.trip,0,duration,500)['items'][5]
        with self.storage._lock:
            c=self.storage.connection
            c.execute('DELETE FROM can_snapshot_frames_v5 WHERE can_id IN (773,1394)')
            insert='INSERT INTO dbc_measurements(message_id,can_id,signal_name,unit,value,quality,age_ms) VALUES (?,?,?,?,?,?,?)'
            c.execute(insert,(first['message_id'],1394,'REVERSE_STATUS','',1,1,250))
            c.execute(insert,(first['message_id'],773,'ANGLE','degrees',123.5,2,300))
            c.execute(insert,(first['message_id'],1394,'NOT_FOR_THE_MODEL','',1,1,0))
            c.execute(insert,(first['message_id'],1042,'DOORS_STATUS','',1,1,10**9))   # acquired before the trip began
            c.commit()
        row=next(s for s in self.r.samples(DEVICE,self.trip,0,duration,500,vehicle=True)['items'] if s['message_id']==first['message_id'])
        names={v['signal_name']:v for v in row['vehicle']}
        self.assertEqual((1,1),(names['REVERSE_STATUS']['value'],names['REVERSE_STATUS']['quality']))
        self.assertEqual(row['t_ms']-250,names['REVERSE_STATUS']['t_ms'])
        self.assertEqual((123.5,2),(names['ANGLE']['value'],names['ANGLE']['quality']))
        self.assertNotIn('NOT_FOR_THE_MODEL',names);self.assertNotIn('DOORS_STATUS',names)
    def test_replay_vehicle_snapshot_frame_wins_over_the_stored_row(self):
        duration=self.detail()['statistics']['duration_ms']
        first=self.r.samples(DEVICE,self.trip,0,duration,500)['items'][5]
        with self.storage._lock:
            c=self.storage.connection
            snap=c.execute('SELECT snapshot,part FROM can_snapshot_parts_v5 WHERE message_id=?',(first['message_id'],)).fetchone()
            seen=c.execute('SELECT last_seen FROM can_snapshot_frames_v5 WHERE device=? AND boot=? AND snapshot=? LIMIT 1',(DEVICE,first['boot_id'],snap['snapshot'])).fetchone()[0]
            c.execute('INSERT INTO can_snapshot_frames_v5(device,boot,snapshot,part,extended,can_id,rtr,dlc,data,last_seen) VALUES (?,?,?,?,0,?,0,?,?,?)',(DEVICE,first['boot_id'],snap['snapshot'],snap['part'],0x572,8,bytes.fromhex('9a80782001000000'),seen))
            c.execute('INSERT INTO dbc_measurements(message_id,can_id,signal_name,unit,value,quality,age_ms) VALUES (?,?,?,?,?,?,?)',(first['message_id'],1394,'REVERSE_STATUS','',0,1,0))
            c.commit()
        row=next(s for s in self.r.samples(DEVICE,self.trip,0,duration,500,vehicle=True)['items'] if s['message_id']==first['message_id'])
        reverse=[v for v in row['vehicle'] if v['signal_name']=='REVERSE_STATUS']
        self.assertEqual([1],[v['value'] for v in reverse])
    def test_replay_vehicle_signals_are_the_ones_the_page_reads(self):
        import re
        from backend.trips.trip_replay import VEHICLE_SIGNALS
        source=(ROOT/'backend/static/live-model.js').read_text(encoding='utf8')
        body=source[source.index('function vehicleSignals('):source.index('function currentTrip(')]
        read={(int(i),n) for i,n in re.findall(r"dbc\(r,(\d+),'(\w+)'\)",body)}
        read|={(int(i),n) for i,args in re.findall(r"lane\((\d+),((?:'\w+',?)+)\)",body) for n in re.findall(r"'(\w+)'",args)}
        read|={(int(i),n) for i,n in re.findall(r"lightOf\((\d+),'(\w+)'",body)}
        read|={(1394,n) for n in re.findall(r"belt\('(\w+)'\)",body)}
        read.add((781,'P263_VehV_VPsvValWhlFrtL'))
        self.assertEqual(read,set(VEHICLE_SIGNALS))
    def test_replay_pagination_event_order_and_evidence(self):
        page=self.r.samples(DEVICE,self.trip,0,20000,3);all_rows=list(page['items'])
        while page['next_cursor']:
            page=self.r.samples(DEVICE,self.trip,0,20000,3,page['next_cursor']);all_rows+=page['items']
        self.assertEqual(len(all_rows),21);self.assertEqual(len({p['message_id'] for p in all_rows}),21)
        self.assertTrue(all(p['boot_id']==BOOT for p in all_rows));self.assertTrue(all(p['signals'] for p in all_rows))
        events=self.r.events(DEVICE,self.trip)['items'];self.assertEqual(len(events),23)
        self.assertEqual(events,sorted(events,key=lambda e:(e['timeline']['start_ms'],e['id'])))
        values=self.r.evidence_signals(DEVICE,self.trip,0,20000)['items'];self.assertTrue(values)
        self.assertTrue(all(v['unit'] is not None for v in values))
    def test_exports_and_snapshot_semantics(self):
        for kind in ('metadata','events-json','events-csv','signals-csv','track-geojson','can-snapshot-csv','can-evidence-csv'):
            data=self.r.export(DEVICE,self.trip,kind,500)
            self.assertTrue(data['content']);self.assertTrue(data['filename'])
            if kind.endswith('-csv'):self.assertGreater(len(list(csv.reader(io.StringIO(data['content'])))),0)
            if kind.startswith('can-'):self.assertFalse(data['complete_bus_capture']);self.assertIn('D0',data['content'])
    def test_can_frames_pagination_filter_and_validation(self):
        for source in ('snapshot','evidence'):
            page=self.r.can_frames(DEVICE,self.trip,source,None,2);rows=list(page['items'])
            self.assertFalse(page['complete_bus_capture']);self.assertEqual(page['source'],source)
            while page['next_cursor']:
                page=self.r.can_frames(DEVICE,self.trip,source,None,2,page['next_cursor']);rows+=page['items']
            self.assertEqual(len(rows),page['total_matching']);self.assertEqual(len({(r['boot_id'],r['acquired_us'],r['can_id'],r['data_hex']) for r in rows}),len(rows))
            self.assertEqual([r['t_ms'] for r in rows],sorted(r['t_ms'] for r in rows))
            if rows:
                only=self.r.can_frames(DEVICE,self.trip,source,hex(rows[0]['can_id']),1000)['items']
                self.assertTrue(only and all(r['can_id']==rows[0]['can_id'] for r in only))
        for bad in (dict(source='x'),dict(can_id='zz'),dict(limit=0)):
            with self.assertRaises(ValueError):self.r.can_frames(DEVICE,self.trip,**{'source':'snapshot',**bad})
    def test_http_preview_conflict_and_legacy_edit_protection(self):
        from backend.web.api import make_handler
        base=make_handler(self.service, require_login=False)
        class Handler(base):
            def log_message(self,*args):pass
        server=ThreadingHTTPServer(('127.0.0.1',0),Handler);thread=threading.Thread(target=server.serve_forever);thread.start()
        url=f'http://127.0.0.1:{server.server_port}/driving/devices/{DEVICE}'
        def post(path,body):
            with urlopen(Request(url+path,data=json.dumps(body).encode(),headers={'Content-Type':'application/json'},method='POST')) as response:return json.load(response)
        try:
            origin=f'http://127.0.0.1:{server.server_port}'
            with urlopen(origin+'/trip') as response:
                page=response.read().decode('utf-8');self.assertIn('trip-detail-page',page);self.assertIn('Dettaglio viaggio',page)
            with urlopen(origin+'/trips') as response:
                self.assertNotIn('class="app wave trip-detail-page"',response.read().decode('utf-8'))
            with urlopen(url+f'/trips/{self.trip}/overview') as response:
                overview=json.load(response);self.assertEqual(overview['trip_id'],self.trip);self.assertEqual(overview['rpm_mean'],1000)
            body={'operation':'rename','trip_id':self.trip,'expected_version':self.detail()['version'],'name':'API'}
            first=post('/trip-operations/preview',body);second=post('/trip-operations/preview',body)
            post('/trip-operations/apply',{'preview_token':first['preview_token']})
            with self.assertRaises(HTTPError) as error:post('/trip-operations/apply',{'preview_token':second['preview_token']})
            self.assertEqual(error.exception.code,409);error.exception.close()
            with self.assertRaises(HTTPError) as error:post(f'/trips/{self.trip}/boundaries',{'segments':self.detail()['segments']})
            self.assertEqual(error.exception.code,409);error.exception.close()
            with urlopen(url+f'/trips/{self.trip}/export?format=events-csv') as response:self.assertIn('event_id',json.load(response)['content'])
        finally:server.shutdown();server.server_close();thread.join()
    def test_malformed_cursors_are_validation_errors(self):
        from backend.trips.trip_history import encode_cursor,decode_cursor
        with self.assertRaises(ValueError):decode_cursor(encode_cursor([]))
        page=self.r.samples(DEVICE,self.trip,0,20000,2);token=decode_cursor(page['next_cursor'])
        for bad in (dict(token,watermark=2**64),dict(token,anchor=None)):
            with self.assertRaises(ValueError):self.r.samples(DEVICE,self.trip,0,20000,2,encode_cursor(bad))
    def test_unrelated_live_trip_does_not_invalidate_historic_preview(self):
        preview=self.preview('rename',name='Historic')
        seed(self.service,boot=99,utc=True,base_ms=600000);self.service.analytics.sessionize(DEVICE)
        self.h.apply(DEVICE,preview['preview_token']);self.assertEqual(self.detail()['name'],'Historic')
        preview=self.preview('rename',name='Changed')
        self.storage.connection.execute('UPDATE driving_trip_observations SET speed=speed+1 WHERE boot_id=?',(BOOT,));self.storage.connection.commit()
        with self.assertRaisesRegex(ValueError,'conflict'):self.h.apply(DEVICE,preview['preview_token'])

if __name__=='__main__':unittest.main()

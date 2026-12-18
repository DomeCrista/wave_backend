import json
import tempfile
import unittest
from pathlib import Path

import test_trip_history_replay as fixtures
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from backend.trips.trip_api import TripRoutes
from backend.trips.trip_boot_merge import build_plan

DEVICE, BOOT = fixtures.DEVICE, fixtures.BOOT


def trip(trip_id, boots, created, state='COMPLETED', status='active', merged=None, span=(0, 10_000_000)):
    return {'id': trip_id, 'state': state, 'created_at_ms': created, 'name': None, 'merged_into': merged, 'management': {'status': status},
            'segments': [{'boot_id': b, 'start_us': str(span[0] + i * 1_000_000_000), 'end_us': str(span[1] + i * 1_000_000_000)}
                         for i, b in enumerate(boots)]}


def at(trip_dict, start, end):
    for s in trip_dict['segments']:
        s['start_us'], s['end_us'] = str(start), str(end)
    return trip_dict


class PlanTest(unittest.TestCase):
    def test_trips_sharing_a_boot_are_chained_in_time_order(self):
        trips = {'1': at(trip(1, ['A'], 100), 0, 10_000_000), '2': at(trip(2, ['A'], 200), 20_000_000, 30_000_000),
                 '3': at(trip(3, ['A'], 300), 40_000_000, 50_000_000), '4': trip(4, ['B'], 400)}
        plan = build_plan(trips)
        self.assertEqual(len(plan['groups']), 1)
        group = plan['groups'][0]
        self.assertEqual((group['target_id'], group['source_ids']), (1, [2, 3]))
        self.assertEqual([t['gap_before_s'] for t in group['trips']], [None, 10.0, 10.0])
        self.assertEqual(group['longest_gap_s'], 10.0)

    def test_a_long_stop_breaks_the_chain_when_a_limit_is_given(self):
        trips = {'1': at(trip(1, ['A'], 100), 0, 10_000_000), '2': at(trip(2, ['A'], 200), 70_000_000, 80_000_000),
                 '3': at(trip(3, ['A'], 300), 3_600_000_000, 3_610_000_000)}
        self.assertEqual(build_plan(trips)['groups'][0]['source_ids'], [2, 3])
        limited = build_plan(trips, max_gap_minutes=5)['groups']
        self.assertEqual([(g['target_id'], g['source_ids']) for g in limited], [(1, [2])])   # 60 s apart yes, 59 min no
        self.assertEqual(build_plan(trips, max_gap_minutes=0)['groups'], [])
        with self.assertRaises(ValueError):
            build_plan(trips, max_gap_minutes=-1)

    def test_only_finished_active_unmerged_trips_with_data(self):
        trips = {'1': trip(1, ['A'], 100), '2': trip(2, ['A'], 200, state='IN_PROGRESS'), '3': trip(3, ['A'], 300, status='archived'),
                 '4': trip(4, ['A'], 400, status='removed'), '5': trip(5, ['A'], 500, merged=1), '6': trip(6, ['A'], 600)}
        trips['6']['segments'] = []
        self.assertEqual(build_plan(trips)['groups'], [])
        trips['7'] = at(trip(7, ['A'], 700), 20_000_000, 30_000_000)
        self.assertEqual(build_plan(trips)['groups'][0]['trips'][1]['trip_id'], 7)

    def test_different_boots_are_never_merged(self):
        self.assertEqual(build_plan({'1': trip(1, ['A'], 1), '2': trip(2, ['B'], 2)})['groups'], [])


class BootMergeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.tmp.name) / 'test.sqlite3')
        self.service = IngestionService(self.storage)
        fixtures.seed(self.service)
        for raw in json.loads((fixtures.ROOT / 'test/data/driving_v1_packets.json').read_text())['packets_hex']:
            self.service.driving.ingest(bytes.fromhex(raw))
        self.service.analytics.sessionize(DEVICE)
        self.h = self.service.trip_history
        self.trip = self.h.list({})['items'][0]['id']
        # one outing cut in two inside the same boot, as a 15-minute stop or an ignition-off does
        result = self.h.apply(DEVICE, self.h.preview(DEVICE, {'operation': 'split', 'trip_id': self.trip, 'boot_id': BOOT, 'at_us': '11000000',
                                                              'expected_version': self.h.detail(DEVICE, self.trip)['version']})['preview_token'])
        self.child = result['new_trip_ids'][0]
        with self.storage._lock, self.storage.connection as c:   # the fixture leaves the trips open: a trip in progress is never merged
            c.execute("UPDATE physical_trips SET state='COMPLETED'")

    def tearDown(self):
        self.service.analytics.close()
        self.storage.close()
        self.tmp.cleanup()

    def digest(self):
        import hashlib
        return hashlib.sha256(b''.join(r[0] for r in self.storage.connection.execute('SELECT raw_payload FROM messages ORDER BY id'))).hexdigest()

    def test_plan_then_apply_merges_and_can_be_undone(self):
        raw = self.digest()
        plan = self.service.boot_merge.plan(DEVICE)
        self.assertEqual(len(plan['groups']), 1)
        self.assertEqual(plan['groups'][0]['target_id'], self.trip)
        self.assertEqual(plan['groups'][0]['source_ids'], [self.child])
        self.assertLess(plan['groups'][0]['longest_gap_s'], 1)
        self.assertEqual(self.service.boot_merge.apply(DEVICE, [999])['groups_merged'], 0)   # not a target of the plan
        self.assertEqual(len(self.h.list({})['items']), 2)
        result = self.service.boot_merge.apply(DEVICE, [self.trip])
        self.assertEqual((result['groups_merged'], result['trips_merged'], result['errors']), (1, 1, []))
        self.assertEqual(len(self.h.list({})['items']), 1)
        self.assertEqual(self.service.boot_merge.plan(DEVICE)['groups'], [])   # nothing left to merge
        self.assertEqual(self.digest(), raw)                                   # only logical ownership changed
        operation = result['groups'][0]['merged'][0]['operation_id']
        undo = self.h.preview(DEVICE, {'operation': 'undo', 'operation_id': operation})
        self.h.apply(DEVICE, undo['preview_token'])
        self.assertEqual(len(self.h.list({})['items']), 2)
        self.assertEqual(len(self.service.boot_merge.plan(DEVICE)['groups']), 1)

    def test_routes(self):
        routes = TripRoutes(self.service)
        status, body = routes.get(f'/driving/devices/{DEVICE}/boot-merge', {'max_gap_minutes': ['10']})
        self.assertEqual((status, len(body['groups'])), (200, 1))
        with self.assertRaises(ValueError):
            routes.get(f'/driving/devices/{DEVICE}/boot-merge', {'max_gap_minutes': ['-5']})
        for bad in ({'target_ids': 'x'}, {'target_ids': [True]}, {'max_gap_minutes': 'x'}, []):
            with self.assertRaises(ValueError):
                routes.post(f'/driving/devices/{DEVICE}/boot-merge', bad)
        status, body = routes.post(f'/driving/devices/{DEVICE}/boot-merge', {'target_ids': [self.trip]})
        self.assertEqual((status, body['trips_merged']), (200, 1))


if __name__ == '__main__':
    unittest.main()

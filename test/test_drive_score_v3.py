"""Drive Score v3 (ADR-0092): static model on maneuver projections plus the user style rating."""
import json
import unittest
from pathlib import Path
from backend.driving.driving_score_v3 import evaluate, maneuver_points, MODEL_VERSION, MODEL_VERSION_11
from backend.driving.driving_v3_storage import ManeuverService
from backend.core.storage import TelemetryStorage
from backend.trips.trip_history import TripHistoryService

FIXTURE = json.loads((Path(__file__).resolve().parents[1] / 'test/data/driving_v3_packets.json').read_text())
PACKETS = [bytes.fromhex(h) for h in FIXTURE['packets_hex']]
DEVICE, BOOT = FIXTURE['device_id'], FIXTURE['boot_id']


def comp(kind, severity, peak=4.0, entry=2.0):
    return {'type': kind, 'severity': severity, 'peak': peak, 'entry_threshold': entry}


def item(*components, incomplete=False):
    return {'components': list(components), 'quality': {'data_incomplete': incomplete}}


class ScoreModelTests(unittest.TestCase):
    def test_no_maneuvers_on_a_covered_trip_is_a_perfect_score(self):
        r = evaluate([], 50.0, 3600000, True)
        self.assertEqual((r['score'], r['status'], r['model']), (100.0, 'provisional', MODEL_VERSION))

    def test_more_and_harsher_maneuvers_lower_the_score(self):
        calm = evaluate([item(comp(1, 1))], 50.0, 3600000, True)['score']
        busy = evaluate([item(comp(1, 1))] * 5, 50.0, 3600000, True)['score']
        harsh = evaluate([item(comp(1, 3))] * 5, 50.0, 3600000, True)['score']
        self.assertGreater(calm, busy)
        self.assertGreater(busy, harsh)

    def test_same_events_over_longer_distance_score_better(self):
        events = [item(comp(2, 2))] * 4
        self.assertGreater(evaluate(events, 200.0, 7200000, True)['score'], evaluate(events, 20.0, 1800000, True)['score'])

    def test_secondary_components_count_partially_and_by_category(self):
        points = maneuver_points(item(comp(1, 3), comp(4, 3)))
        self.assertGreater(points['braking'], points['smoothness'])
        self.assertAlmostEqual(points['smoothness'], maneuver_points(item(comp(4, 3)))['smoothness'] * 0.25)

    def test_intensity_is_capped(self):
        self.assertEqual(maneuver_points(item(comp(3, 2, peak=20.0))), maneuver_points(item(comp(3, 2, peak=4.0))))

    def test_incomplete_data_is_excluded_and_lowers_confidence(self):
        r = evaluate([item(comp(1, 3), incomplete=True), item(comp(1, 3), incomplete=True), item(comp(1, 1))], 50.0, 3600000, True)
        self.assertEqual((r['maneuvers_counted'], r['maneuvers_excluded_data_incomplete'], r['confidence']), (1, 2, 'low'))

    def test_not_evaluable_cases_never_give_a_number(self):
        for args, reason in (((None, 60000, True), 'trip_too_short'), ((50.0, 3600000, False), 'no_maneuver_stream'),
                             ((1.0, 120000, True), 'trip_too_short')):
            r = evaluate([], *args)
            self.assertEqual((r['score'], r['reason'], r['label']), (None, reason, 'Non valutabile'))

    def test_duration_fallback_when_distance_missing(self):
        r = evaluate([item(comp(1, 2))], None, 1800000, True)
        self.assertEqual(r['exposure']['basis'], 'duration')
        self.assertIsNotNone(r['score'])


class StyleRatingTests(unittest.TestCase):
    def setUp(self):
        self.storage = TelemetryStorage(':memory:')
        self.maneuvers = ManeuverService(self.storage)
        for raw in PACKETS:
            self.maneuvers.ingest(raw, 'wavecar/v1/devices/%s/driving/maneuvers' % DEVICE, 1000)
        start = int(FIXTURE['expected']['start_us'])
        c = self.storage.connection
        with self.storage._lock, c:
            for trip in (1, 2):
                c.execute("INSERT INTO physical_trips(id,device_id,state,capture_status,created_at_ms) VALUES(?,?,?,?,0)",
                          (trip, DEVICE, 'closed', 'complete'))
                c.execute("INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin) VALUES(?,?,?,?,?,?)",
                          (trip, DEVICE, BOOT, str(start - 10 ** 7 + (trip - 1) * 10 ** 9), str(start + 10 ** 7 + (trip - 1) * 10 ** 9), 'test'))
        self.history = TripHistoryService(self.storage, None, None)

    def tearDown(self):
        self.storage.close()

    def test_rating_roundtrip_and_clear(self):
        self.assertIsNone(self.history.style(self.storage.connection, DEVICE, 1)['style'])
        self.assertEqual(self.history.set_style(DEVICE, 1, {'style': 'sporty', 'note': ' giro  test '})['style'], 'sporty')
        self.assertEqual(self.history.style(self.storage.connection, DEVICE, 1)['note'], 'giro  test')
        self.assertEqual(self.history.set_style(DEVICE, 1, {'style': 'calm'})['style'], 'calm')
        self.assertIsNone(self.history.set_style(DEVICE, 1, {'style': None})['style'])

    def test_invalid_ratings_are_rejected(self):
        for device, trip, data in ((DEVICE, 1, {'style': 'aggressive'}), (DEVICE, 1, {}), (DEVICE, 1, 'x'),
                                   (DEVICE, 1, {'style': 'calm', 'note': 'x' * 501}), (DEVICE, 99, {'style': 'calm'}),
                                   ('other', 1, {'style': 'calm'})):
            with self.assertRaises(ValueError):
                self.history.set_style(device, trip, data)

    def test_detail_carries_style_and_drive_score(self):
        self.history.set_style(DEVICE, 1, {'style': 'normal'})
        d = self.history.detail(DEVICE, 1)
        self.assertEqual(d['driving_style']['style'], 'normal')
        score = d['statistics']['drive_score']
        self.assertEqual(score['model'], MODEL_VERSION_11)  # production runs model 1.1.0 (WI-133)
        self.assertEqual(score['status'], 'insufficient_data')  # no observed distance/duration in this fixture
        self.assertEqual(d['statistics']['maneuvers']['total'], 1)
        self.assertEqual(self.history.detail(DEVICE, 2)['statistics']['maneuvers']['total'], 0)

    def test_calibration_lists_only_rated_trips(self):
        self.history.set_style(DEVICE, 2, {'style': 'calm'})
        r = self.history.score_calibration(DEVICE)
        self.assertEqual([i['trip_id'] for i in r['items']], [2])
        self.assertEqual(r['by_style']['calm']['trips'], 1)
        self.assertEqual(r['by_style']['sporty']['trips'], 0)


if __name__ == '__main__':
    unittest.main()

"""Limiti di velocità appresi dai viaggi precedenti (WI-176, ADR-0161): indice, prossimo cambio, servizio per la Live."""
import unittest

from backend.trips import learned_limits as ll

M = 1 / 111_195          # gradi di latitudine per metro
BASE = (41.1, 12.87)


def change(lat_m, kmh, heading=0, lon_m=0., from_kmh=90):
    """Cambio di limite a `lat_m` metri a nord (e `lon_m` a est) di BASE."""
    return {'kind': 'change', 'lat': BASE[0] + lat_m * M, 'lon': BASE[1] + lon_m * M / .7536, 'limit_kmh': kmh,
            'heading_deg': heading, 'from_kmh': from_kmh}


def digest(trip_id, *points):
    return {'trip_id': trip_id, 'start_ms': trip_id * 1000, 'signal_points': {'speed_limit': list(points)}}


class Digests:
    def __init__(self, items):
        self.items, self.calls = items, 0

    def digests(self, device):
        self.calls += 1
        return self.items


class IndexTests(unittest.TestCase):
    def test_two_trips_agree(self):
        index = ll.build([digest(1, change(400, 50)), digest(2, change(410, 50, heading=8))])
        self.assertEqual(len(index.items), 1)
        item = index.items[0]
        self.assertEqual((item['kmh'], item['trips'], item['confidence']), (50, 2, 1.0))
        self.assertAlmostEqual(item['heading'], 4, delta=1)

    def test_one_trip_is_not_enough(self):
        self.assertEqual(ll.build([digest(1, change(400, 50)), digest(1, change(402, 50))]).items, [])

    def test_opposite_direction_is_another_sign(self):
        index = ll.build([digest(1, change(400, 50)), digest(2, change(405, 50, heading=180))])
        self.assertEqual(index.items, [])

    def test_disagreement_keeps_the_majority(self):
        index = ll.build([digest(i, change(400, 50)) for i in (1, 2, 3)] + [digest(4, change(405, 70))])
        self.assertEqual([(i['kmh'], i['trips'], i['confidence']) for i in index.items], [(50, 3, .75)])
        tie = ll.build([digest(1, change(400, 50)), digest(2, change(402, 50)), digest(3, change(404, 70)), digest(4, change(406, 70))])
        self.assertEqual(tie.items, [])

    def test_low_limits_and_bad_points_are_ignored(self):
        bad = [change(400, 20), {'kind': 'change', 'lat': 'x', 'lon': 1}, {'lat': BASE[0], 'lon': BASE[1], 'limit_kmh': 50, 'band': '10_40'}]
        self.assertEqual(ll.build([digest(1, *bad), digest(2, *bad)]).items, [])
        self.assertEqual(ll.build([{'trip_id': 1}, {'trip_id': 2, 'signal_points': None}]).items, [])

    def test_points_are_bounded(self):
        many = [digest(i, *(change(k * 50, 50) for k in range(100))) for i in range(10)]
        self.assertEqual(len(ll.change_points(many, limit=250)), 250)


class NextChangeTests(unittest.TestCase):
    def setUp(self):
        self.index = ll.build([digest(t, change(400, 50), change(900, 70, from_kmh=50), change(-300, 30)) for t in (1, 2, 3)])

    def test_the_first_change_ahead(self):
        out = ll.next_change(self.index, *BASE, heading=0, current_kmh=90)
        self.assertEqual(out, {'kmh': 50, 'distance_m': 400, 'trips': 3, 'confidence': 1.0, 'source': 'learned'})

    def test_same_limit_as_now_is_skipped(self):
        self.assertEqual(ll.next_change(self.index, *BASE, heading=0, current_kmh=50)['kmh'], 70)

    def test_behind_or_wrong_direction(self):
        self.assertIsNone(ll.next_change(self.index, BASE[0] + 1000 * M, BASE[1], heading=0))     # tutti dietro
        self.assertIsNone(ll.next_change(self.index, *BASE, heading=180))                           # i cartelli valgono verso nord
        self.assertIsNone(ll.next_change(self.index, *BASE, heading=90))

    def test_parallel_road_is_not_ahead(self):
        far = ll.build([digest(t, change(300, 50, lon_m=200)) for t in (1, 2)])
        self.assertIsNone(ll.next_change(far, *BASE, heading=0))

    def test_beyond_one_kilometre(self):
        far = ll.build([digest(t, change(1300, 50)) for t in (1, 2)])
        self.assertIsNone(ll.next_change(far, *BASE, heading=0))
        self.assertIsNone(ll.next_change(None, *BASE, heading=0))

    def test_distance_is_rounded(self):
        out = ll.next_change(self.index, BASE[0] + 280 * M, BASE[1], heading=0)
        self.assertEqual(out['distance_m'], 120)


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.source = Digests([digest(t, change(400, 50)) for t in (1, 2)])
        self.now = [0.]
        self.svc = ll.LearnedLimits(self.source, clock=lambda: self.now[0], background=False)

    def publish(self, speed=60, fix=True, course=2):
        return {'gps': {'latitude': BASE[0], 'longitude': BASE[1], 'course_deg': course, 'speed_kmh': speed, 'fix_valid': fix, 'stale': False}}

    def test_for_snapshot(self):
        out = self.svc.for_snapshot('d', self.publish(), {'speed_limit': {'kmh': 90, 'state': 'limit'}})
        self.assertEqual((out['kmh'], out['distance_m'], out['trips']), (50, 400, 2))
        self.assertIsNone(self.svc.for_snapshot('d', self.publish(), {'speed_limit': {'kmh': 50, 'state': 'limit'}}))

    def test_needs_a_moving_valid_fix(self):
        self.assertIsNone(self.svc.for_snapshot('d', self.publish(speed=3), {}))
        self.assertIsNone(self.svc.for_snapshot('d', self.publish(fix=False), {}))
        self.assertIsNone(self.svc.for_snapshot('d', {}, {}))
        self.assertIsNone(self.svc.for_snapshot('d', {'gps': {'latitude': 'x'}}, {}))

    def test_index_is_cached_and_refreshed(self):
        for _ in range(5):
            self.svc.for_snapshot('d', self.publish(), {})
        self.assertEqual(self.source.calls, 1)
        self.now[0] = ll.REFRESH_S + 1
        self.svc.for_snapshot('d', self.publish(), {})
        self.assertEqual(self.source.calls, 2)

    def test_query_cache_is_bounded(self):
        for k in range(ll.QUERY_CACHE + 50):
            self.svc.next_limit('d', BASE[0] - k * 40 * M, BASE[1], 0)
        self.assertLessEqual(len(self.svc._cache), ll.QUERY_CACHE)

    def test_broken_digests_do_not_break_the_live(self):
        class Broken:
            def digests(self, device):
                raise RuntimeError('db')
        svc = ll.LearnedLimits(Broken(), background=False)
        with self.assertLogs('backend.trips.learned_limits', 'ERROR'):
            self.assertIsNone(svc.for_snapshot('d', self.publish(), {}))

    def test_background_build_never_blocks(self):
        svc = ll.LearnedLimits(self.source)
        self.assertIsNone(svc.next_limit('d', *BASE, 0))     # indice non ancora pronto: nessuna attesa
        for thread in __import__('threading').enumerate():
            if thread.name == 'learned-limits':
                thread.join(5)
        self.assertEqual(svc.next_limit('d', *BASE, 0)['kmh'], 50)


if __name__ == '__main__':
    unittest.main()

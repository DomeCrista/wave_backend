"""Framework degli accumulatori dei segnali del viaggio (WI-163, ADR-0149): contratto dei moduli, errori isolati, privacy."""
import json
import unittest

from backend.trips import signals as trip_signals
from backend.trips import trip_digest


class _Boom:
    NAME, VERSION, CAN_IDS = 'boom', 'boom-1', ()

    class Accumulator:
        def new_scope(self):
            pass

        def add(self, sample):
            raise RuntimeError('bad frame')

        def result(self):
            return {'never': True}


class _Count:
    NAME, VERSION, CAN_IDS = 'count', 'count-1', (0x123,)

    class Accumulator:
        def __init__(self):
            self.n, self.scopes = 0, 0

        def new_scope(self):
            self.scopes += 1

        def add(self, sample):
            self.n += 1

        def result(self):
            return {'samples': self.n, 'scopes': self.scopes,
                    'points': [{'lat': 41.1, 'lon': 12.8, 'kind': 'x'}]}


def sample(t=0):
    return trip_signals.Sample(t, lambda can_id, length: None, {}, 50.0, 2000.0, 1.0, 1000.0, (41.1, 12.8), [])


class ModuleContractTest(unittest.TestCase):
    def test_every_module_follows_the_contract(self):
        names = set()
        for module in trip_signals.MODULES:
            self.assertIsInstance(module.NAME, str)
            self.assertNotIn(module.NAME, names)
            names.add(module.NAME)
            self.assertTrue(module.VERSION.startswith(module.NAME))
            self.assertTrue(all(isinstance(i, int) and 0 <= i <= 0x7FF for i in module.CAN_IDS))
            acc = module.Accumulator()
            acc.new_scope()
            acc.add(sample(1_000_000))
            acc.add(sample(2_000_000))
            result = acc.result()
            self.assertTrue(result is None or isinstance(result, dict))
            json.dumps(result)

    def test_can_ids_are_the_union_of_the_modules(self):
        self.assertEqual(trip_signals.CAN_IDS, frozenset(i for m in trip_signals.MODULES for i in m.CAN_IDS))


class ScanTest(unittest.TestCase):
    def test_a_failing_accumulator_is_switched_off_and_the_others_continue(self):
        scan = trip_signals.Scan((_Boom, _Count))
        with self.assertLogs('backend.trips.signals', 'ERROR'):
            scan.new_scope()
            scan.add(sample())
            scan.add(sample())
        out = scan.result()
        self.assertEqual(out['boom'], {'status': 'error'})
        self.assertEqual(out['count']['samples'], 2)
        self.assertEqual(out['count']['scopes'], 1)

    def test_none_results_are_left_out(self):
        self.assertEqual(trip_signals.Scan(trip_signals.MODULES).result(),
                         {k: v for k, v in trip_signals.Scan(trip_signals.MODULES).result().items() if v is not None})


class PrivacyTest(unittest.TestCase):
    def test_points_move_to_the_private_part(self):
        scan = trip_signals.Scan((_Count,))
        scan.add(sample())
        public, points = trip_signals.split_private(scan.result())
        self.assertNotIn('points', public['count'])
        self.assertEqual(points['count'][0]['lat'], 41.1)
        self.assertFalse(trip_signals.has_position(public))

    def test_series_stay_in_the_overview_only(self):
        public, points = trip_signals.split_private({'elev': {'gain_m': 12, 'series': [[0, 10], [1, 22]]}})
        self.assertEqual(public['elev'], {'gain_m': 12})
        self.assertEqual(points, {})

    def test_a_position_outside_points_never_reaches_the_public_digest(self):
        with self.assertLogs('backend.trips.signals', 'ERROR'):
            public, _ = trip_signals.split_private({'leak': {'cells': [{'lat': 41.1, 'lon': 12.8, 'dbm': -80}]}})
        self.assertEqual(public['leak'], {'status': 'error'})

    def test_public_digest_has_no_positions_and_no_versions(self):
        overview = {'signals': {'count': {'samples': 2, 'points': [{'lat': 41.1, 'lon': 12.8}]},
                                'other': {'status': 'measured', 'minutes': 3}}}
        digest = trip_digest.build_digest('dev', 7, 1_700_000_000_000, {'distance_km': 5, 'duration_ms': 600000},
                                          overview, {}, [], None, now=1)
        self.assertEqual(digest['signal_points']['count'][0]['lon'], 12.8)
        public = trip_digest.public_digest(digest)
        self.assertNotIn('signal_points', public)
        self.assertNotIn('signal_versions', public)
        self.assertEqual(public['signals']['other']['minutes'], 3)
        self.assertFalse(trip_signals.has_position(public['signals']))

    def test_speed_limit_never_reaches_gemini_until_verified(self):
        overview = {'signals': {'speed_limit': {'status': 'measured', 'over_percent': 12}, 'grip': {'events_total': 1}}}
        digest = trip_digest.build_digest('dev', 7, 1_700_000_000_000, {'distance_km': 5, 'duration_ms': 600000},
                                          overview, {}, [], None, now=1)
        self.assertIn('speed_limit', digest['signals'])
        self.assertEqual(set(trip_digest.public_digest(digest)['signals']), {'grip'})

    def test_stored_digest_is_current_only_with_the_same_accumulator_versions(self):
        digest = trip_digest.build_digest('dev', 7, 1_700_000_000_000, {'distance_km': 5, 'duration_ms': 600000},
                                          None, {}, [], None, now=1)
        stored = {'digest': json.dumps(digest)}
        self.assertTrue(trip_digest._signals_current(stored))
        digest['signal_versions'] = {**digest['signal_versions'], 'climate': 'climate-999'}
        self.assertFalse(trip_digest._signals_current({'digest': json.dumps(digest)}))


if __name__ == '__main__':
    unittest.main()

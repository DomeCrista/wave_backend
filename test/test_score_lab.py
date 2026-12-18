import unittest

import test_trip_history_replay as fixtures
from backend.driving.driving_score_v3 import evaluate, maneuver_points
from backend.assistant.insight_api import InsightRoutes
from backend.driving.driving_score_v3 import SECONDARY_SHARE, exposure_seconds, mean_acceleration
from backend.driving.score_lab import MODEL_11, SCENARIOS, analyse, collect, quantiles, speed_over_seconds, sweep, type_report

NAMES = {1: 'BRAKING', 2: 'ACCELERATION', 3: 'STEERING', 4: 'JERK'}
SEV = {1: 'LOW', 2: 'MEDIUM', 3: 'HIGH'}


def item(kind, severity, peak=None, entry=None, peaks=None, duration_ms=60):
    entry = entry or {1: 4.0, 2: 3.0, 3: 4.0, 4: 12.0}[kind]
    return {'type_name': NAMES[kind], 'severity_name': SEV[severity], 'duration_ms': duration_ms, 'peaks': peaks or {},
            'quality': {'data_incomplete': False},
            'components': [{'type': kind, 'severity': severity, 'peak': peak or entry * 1.3, 'entry_threshold': entry}]}


def calm_trip_that_scores_zero():
    """The real trip 17 shape: 18.7 km, rated calm by the driver, 55 JERK + 19 STEERING + 1 BRAKING."""
    items = [item(4, 1) for _ in range(30)] + [item(4, 2) for _ in range(15)] + [item(4, 3) for _ in range(10)]
    items += [item(3, 1) for _ in range(12)] + [item(3, 2) for _ in range(7)] + [item(1, 1)]
    return {'trip_id': 17, 'style': 'calm', 'distance_km': 18.7, 'duration_ms': 20.9 * 60000, 'items': items}


class ParamsTest(unittest.TestCase):
    def test_defaults_are_unchanged_and_overrides_work(self):
        trip = calm_trip_that_scores_zero()
        base = evaluate(trip['items'], 18.7, 1_254_000, True)
        self.assertEqual(base, evaluate(trip['items'], 18.7, 1_254_000, True, {}))
        self.assertLess(base['score'], 1.0)  # saturated, as on the real data
        relaxed = evaluate(trip['items'], 18.7, 1_254_000, True, {'min_severity': {3: 2, 4: 3}, 'rate_scale': 120.0})
        self.assertGreater(relaxed['score'], base['score'] + 5)  # better, yet 10 HIGH jerks still weigh a lot
        self.assertEqual(maneuver_points(item(4, 1), {'min_severity': {4: 2}}), {})
        self.assertGreater(maneuver_points(item(4, 3), {'min_severity': {4: 2}})['smoothness'], 0)


def accel(duration_ms, v0, v1, peak=7.09):
    it = item(2, 3, peak=peak, entry=2.5, duration_ms=duration_ms, peaks={'speed_start_kmh': v0, 'speed_end_kmh': v1})
    return it


class MeanAccelerationTest(unittest.TestCase):
    """The user could not recall a 7.1 m/s2 peak in a trip rated calm: judge accelerations by their mean (WI-133)."""

    def test_mean_is_speed_change_over_duration(self):
        self.assertAlmostEqual(mean_acceleration(accel(5560, 10.0, 59.7)), (59.7 - 10.0) / 3.6 / 5.56)
        self.assertIsNone(mean_acceleration(item(2, 3)))                       # no speeds
        self.assertIsNone(mean_acceleration(accel(0, 10.0, 59.7)))             # no duration
        self.assertEqual(mean_acceleration(accel(2000, 60.0, 40.0)), 0.0)      # slowing down is not an acceleration

    def test_a_spiky_peak_no_longer_makes_a_calm_pull_away_severe(self):
        spike = accel(5560, 10.0, 59.7)   # the real trip-15 event: peak 7.09, mean ~2.5 m/s2
        by_peak = maneuver_points(spike, {**MODEL_11, 'acceleration_by_mean': None})['acceleration']
        by_mean = maneuver_points(spike, MODEL_11)['acceleration']
        self.assertAlmostEqual(by_peak, 0.7 * 7.0 * 1.5)
        self.assertAlmostEqual(by_mean, 0.7 * 1.0)                              # LOW: between 2.0 and 2.8
        self.assertEqual(maneuver_points(accel(8000, 0.0, 30.0), MODEL_11), {})   # 1.0 m/s2: gentle, not counted
        hard = maneuver_points(accel(3000, 0.0, 50.0), MODEL_11)['acceleration']  # 4.6 m/s2 mean: HIGH
        self.assertAlmostEqual(hard, 0.7 * 7.0)

    def test_acceleration_inside_another_maneuver_counts_as_mild_at_most(self):
        # a merged detection: the steering maneuver also holds an acceleration component whose firmware peak says MEDIUM
        merged = item(3, 1, peaks={'max_lat_accel': 3.2})
        merged['components'].append({'type': 2, 'severity': 2, 'peak': 3.6, 'entry_threshold': 2.5})
        production = maneuver_points(merged, MODEL_11)
        self.assertAlmostEqual(production['steering'], 0.8 * 1.0)                       # strongest component, in full
        self.assertAlmostEqual(production['acceleration'], 0.7 * 1.0 * SECONDARY_SHARE)  # MILD, a quarter as a secondary
        by_peak = maneuver_points(merged, {**MODEL_11, 'acceleration_by_mean': None})
        # by the firmware peak it would be the strongest component and count in full, ahead of the steering one
        self.assertAlmostEqual(by_peak['acceleration'], 0.7 * 3.0 * (0.5 + 0.5 * 3.6 / 2.5))


class ExposureTest(unittest.TestCase):
    def test_seconds_above_each_speed_ignoring_gaps_and_boot_changes(self):
        rows = [{'boot_id': 'a', 'acquired_us': str(t * 1_000_000), 'speed': v}
                for t, v in ((0, 100.0), (1, 120.0), (2, 135.0), (3, 155.0), (10, 160.0))]
        rows.append({'boot_id': 'b', 'acquired_us': str(11 * 1_000_000), 'speed': 170.0})
        rows.append({'boot_id': 'b', 'acquired_us': str(12 * 1_000_000), 'speed': None})
        over = exposure_seconds(rows, (110.0, 130.0, 150.0))
        # an interval takes the speed at its start: 100 (0-1) none, 120 (1-2) >110, 135 (2-3) >110 and >130,
        # 155 (3-10) skipped as a 7 s gap, 160 (10-11) skipped as a boot change, 170 (11-12) >110 >130 >150
        self.assertEqual(over, {110.0: 3.0, 130.0: 2.0, 150.0: 1.0})


class FilterTest(unittest.TestCase):
    def test_vibration_jerk_and_gentle_turns_are_filtered_only_on_request(self):
        vibration = item(4, 2, peaks={'max_decel': 0.4, 'max_accel': 0.2})   # jerk on the sensor, the speed never changed
        real = item(4, 2, peaks={'max_decel': 2.0, 'max_accel': 0.1})
        self.assertGreater(maneuver_points(vibration)['smoothness'], 0)      # default: unchanged
        self.assertEqual(maneuver_points(vibration, {'jerk_min_motion': 1.5}), {})
        self.assertGreater(maneuver_points(real, {'jerk_min_motion': 1.5})['smoothness'], 0)
        city_turn, hard_turn = item(3, 3, peaks={'max_lat_accel': 2.0}), item(3, 3, peaks={'max_lat_accel': 5.5})
        self.assertEqual(maneuver_points(city_turn, {'steering_min_lat_accel': 4.0}), {})
        self.assertGreater(maneuver_points(hard_turn, {'steering_min_lat_accel': 4.0})['steering'], 0)
        self.assertEqual(maneuver_points(item(4, 3, peak=25.0), {'min_peak': {4: 30.0}}), {})
        self.assertGreater(maneuver_points(item(4, 3, peak=35.0), {'min_peak': {4: 30.0}})['smoothness'], 0)

    def test_zero_weight_removes_a_type_from_the_score(self):
        trip = calm_trip_that_scores_zero()
        weighed = evaluate(trip['items'], 18.7, 1_254_000, True, {'type_weight': {1: 1.0, 2: 0.7, 3: 0.0, 4: 0.0}})
        self.assertGreater(weighed['score'], 85)  # only the single LOW braking is left


def steering(lateral, severity=3):
    c = item(3, severity, peaks={'max_lat_accel': lateral})
    return c


class Model11Test(unittest.TestCase):
    def test_steering_severity_follows_lateral_acceleration_not_jerk(self):
        params = {'steering_by_lateral': {'low': 3.0, 'medium': 4.0, 'high': 5.0}}
        self.assertEqual(maneuver_points(steering(2.5), params), {})            # ordinary urban turn: not a maneuver
        low, medium, high = (maneuver_points(steering(v), params)['steering'] for v in (3.2, 4.5, 5.5))
        self.assertAlmostEqual(low, 0.8 * 1.0)
        self.assertAlmostEqual(medium, 0.8 * 3.0)
        self.assertAlmostEqual(high, 0.8 * 7.0)
        self.assertGreater(maneuver_points(steering(2.5))['steering'], 0)       # default model unchanged

    def test_speed_above_motorway_limits_costs_points_only_when_enabled(self):
        items = [item(1, 1)]
        base = evaluate(items, 20.0, 1_200_000, True, MODEL_11)
        fast = evaluate(items, 20.0, 1_200_000, True, MODEL_11, {110.0: 600.0, 130.0: 300.0, 150.0: 60.0})
        self.assertNotIn('speed', base['categories'])
        self.assertLess(fast['score'], base['score'])
        # cumulative per minute: 10 min x 0.5 + 5 min x 2 + 1 min x 4 = 19 points over 20 km
        self.assertAlmostEqual(fast['category_rates']['speed'], 19.0 / 0.2)
        self.assertEqual(evaluate(items, 20.0, 1_200_000, True, None, {130.0: 300.0})['score'],
                         evaluate(items, 20.0, 1_200_000, True)['score'])    # production model ignores speed

    def test_candidate_separates_the_calm_trip_from_the_sporty_one(self):
        calm = [steering(2.4) for _ in range(6)] + [steering(3.3)]
        sporty = [steering(2.4) for _ in range(6)] + [steering(4.6), steering(4.8), steering(5.6), steering(3.4), steering(3.6)]
        calm_score = evaluate(calm, 20.0, 1_300_000, True, MODEL_11, {130.0: 0.0, 150.0: 0.0})['score']
        sporty_score = evaluate(sporty, 20.0, 1_300_000, True, MODEL_11, {130.0: 240.0, 150.0: 0.0})['score']
        self.assertGreater(calm_score, 80)
        self.assertGreater(calm_score - sporty_score, 25)

    def test_jerk_does_not_count_in_the_candidate_model(self):
        jerks = [item(4, 3) for _ in range(60)]
        self.assertGreater(evaluate(jerks, 20.0, 1_200_000, True, MODEL_11)['score'], 99)


class LabTest(unittest.TestCase):
    def test_speed_exposure_and_scenario_categories_are_reported(self):
        trip = dict(calm_trip_that_scores_zero(), speed_seconds={90.0: 600.0, 110.0: 300.0, 130.0: 120.0, 150.0: 0.0})
        report = analyse([trip])
        self.assertEqual(report['trips'][0]['speed_minutes_over_kmh'], {'90': 10.0, '110': 5.0, '130': 2.0, '150': 0.0})
        production = next(s for s in report['what_if'] if s['name'] == 'MODELLO 1.1.0 (produzione)')
        self.assertIn('speed', production['categories']['17'])
        self.assertGreater(production['scores']['17'], next(s for s in report['what_if'] if s['name'] == 'modello 1.0 (precedente)')['scores']['17'])

    def test_sweep_shows_how_many_detections_survive_a_stricter_threshold(self):
        trip = calm_trip_that_scores_zero()   # every JERK/STEERING component peaks at 1.3 x its entry threshold
        result = sweep(trip['items'], 18.7)
        jerk = {row['min_peak']: row['per_100km'] for row in result['JERK']}
        self.assertAlmostEqual(jerk[12], 294.1, places=1)
        self.assertEqual(jerk[18], 0.0)
        for rows in result.values():
            values = [row['per_100km'] for row in rows]
            self.assertEqual(values, sorted(values, reverse=True))
        self.assertEqual(sweep([], None)['JERK'][0]['per_100km'], None)

    def test_type_report_has_lateral_acceleration_and_component_durations(self):
        steer = item(3, 3, peaks={'max_lat_accel': 3.3, 'steering_amplitude_deg': 90.0})
        steer['components'][0]['duration_ms'] = 400
        report = type_report([steer], 1.0)['STEERING']
        self.assertEqual(report['max_lat_accel']['p50'], 3.3)
        self.assertEqual(report['component_duration_ms']['p50'], 400)
        self.assertEqual(report['steering_amplitude_deg']['max'], 90.0)

    def test_quantiles(self):
        self.assertIsNone(quantiles([]))
        self.assertIsNone(quantiles([None]))
        self.assertEqual(quantiles([5])['p50'], 5)
        q = quantiles(range(1, 101))
        self.assertEqual((q['n'], q['p50'], q['max']), (100, 51, 100))

    def test_type_report_counts_rates_and_severity(self):
        trip = calm_trip_that_scores_zero()
        report = type_report(trip['items'], 18.7)
        self.assertEqual(report['JERK']['maneuvers'], 55)
        self.assertAlmostEqual(report['JERK']['per_100km'], 294.1, places=1)
        self.assertEqual(report['JERK']['severity'], {'LOW': 30, 'MEDIUM': 15, 'HIGH': 10})
        self.assertEqual(report['STEERING']['maneuvers'], 19)
        self.assertEqual(report['ACCELERATION']['maneuvers'], 0)
        self.assertIsNone(report['ACCELERATION']['component_peak'])
        self.assertAlmostEqual(report['JERK']['peak_over_entry']['p50'], 1.3, places=2)
        self.assertEqual(type_report([], None)['JERK']['per_100km'], None)

    def test_analyse_shows_why_the_score_saturates_and_what_would_fix_it(self):
        gentle = {'trip_id': 18, 'style': 'calm', 'distance_km': 20.0, 'duration_ms': 1_500_000,
                  'items': [item(4, 1) for _ in range(2)] + [item(3, 1)]}
        result = analyse([calm_trip_that_scores_zero(), gentle])
        first = result['trips'][0]
        self.assertEqual((first['trip_id'], first['style'], first['maneuvers']), (17, 'calm', 75))
        self.assertEqual(result['model'], 'maneuver-score-1.1.0')
        self.assertEqual([s['name'] for s in result['what_if']][:2], ['modello 1.0 (precedente)', 'MODELLO 1.1.0 (produzione)'])
        old = next(s for s in result['what_if'] if s['name'] == 'modello 1.0 (precedente)')['scores']
        production = next(s for s in result['what_if'] if s['name'] == 'MODELLO 1.1.0 (produzione)')['scores']
        self.assertLess(old['17'], 1.0)                     # the 1.0.0 model saturates on vibration-like jerk
        self.assertEqual(production['17'], first['score'])  # the lab's per-trip score is the production score
        self.assertGreater(production['17'], 90)
        self.assertGreaterEqual(production['18'], old['18'])
        self.assertEqual(result['all_trips']['JERK']['maneuvers'], 57)
        self.assertEqual(analyse([])['trips'], [])


class RoutesTest(unittest.TestCase):
    def test_route_validates_and_delegates(self):
        class Digests:
            def known_device(self, device):
                return device != 'ghost'

            def completed_trip_ids(self, device):
                return [1, 2]

        class Service:
            digests = Digests()
            trip_history = None

        routes = InsightRoutes(Service())
        self.assertEqual(routes.get('/api/insights/devices/ghost/score-lab', {}), (404, {'error': 'unknown_device'}))
        for bad in ('x', '1,,a', ','.join(str(i) for i in range(1, 30)), '0'):
            with self.assertRaises(ValueError):
                routes.get('/api/insights/devices/dev/score-lab', {'trips': [bad]})


class RealServicesTest(unittest.TestCase):
    setUp = fixtures.TripHistoryTests.setUp
    tearDown = fixtures.TripHistoryTests.tearDown

    def test_collect_and_analyse_on_the_repository_fixture(self):
        trips = collect(self.service.trip_history, fixtures.DEVICE, [self.trip])
        self.assertEqual(trips[0]['trip_id'], self.trip)
        self.assertEqual(trips[0]['items'], [])  # the fixture has v1 events only, no v3 maneuvers
        report = analyse(trips)
        self.assertEqual(report['trips'][0]['maneuvers'], 0)
        self.assertEqual(len(report['what_if']), len(SCENARIOS))
        self.assertEqual(trips[0]['speed_seconds'], {t: 0.0 for t in (90.0, 110.0, 130.0, 150.0)})  # the fixture drives at 30 km/h


if __name__ == '__main__':
    unittest.main()

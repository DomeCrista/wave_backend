import unittest

from backend.driving.coaching import MIN_BASELINE, build_coaching, build_overview, goal_text, public_coaching
from test_trip_digest import make_digest, ms


def trip(i, braking=1, accel=1, steering=1, km=20.0, minutes=30.0, eco=None):
    d = make_digest(i, ms(2026, 9, 1, 7, 30) + i * 86_400_000, km=km, minutes=minutes)
    d['maneuvers'] = {'total': braking + accel + steering,
                      'by_type': {'BRAKING': round(braking * km / 100), 'ACCELERATION': round(accel * km / 100),
                                  'STEERING': round(steering * km / 100), 'JERK': 0},
                      'per_100km': None}
    d['eco'] = eco if eco is not None else {'idle_min': 1.0, 'over_130_min': 0.0, 'coasting_percent': 20}
    return d


def history(n=8, **kw):
    return [trip(i, **kw) for i in range(1, n + 1)]


class CoachingTest(unittest.TestCase):
    def test_a_trip_worse_than_usual_gets_a_focus_and_a_goal(self):
        past = history(braking=5)                                  # 5 hard brakings per 100 km, usual
        now = trip(20, braking=15)                                 # 15 today
        coaching = build_coaching(now, past)
        self.assertEqual(coaching['status'], 'ok')
        self.assertEqual(coaching['baseline_trips'], 8)
        focus = coaching['focus'][0]
        self.assertEqual((focus['area'], focus['value'], focus['usual'], focus['percent']), ('braking', 15.0, 5.0, 200))
        self.assertEqual(coaching['goal'], {'area': 'braking', 'text': 'Frenate decise: restare sotto 5 ogni 100 km'})
        self.assertEqual(coaching['strengths'], [])

    def test_a_better_trip_is_a_strength_and_has_no_goal(self):
        coaching = build_coaching(trip(20, braking=1), history(braking=6))
        self.assertEqual([e['area'] for e in coaching['strengths']], ['braking'])
        self.assertEqual((coaching['focus'], coaching['goal']), ([], None))

    def test_small_differences_are_noise(self):
        coaching = build_coaching(trip(20, braking=6), history(braking=5))   # +20 %: under the margin
        self.assertEqual((coaching['focus'], coaching['strengths']), ([], []))
        tiny = build_coaching(trip(20, braking=1.8, accel=1, steering=1), history(braking=1.0))   # +80 % but under 1.5 per 100 km
        self.assertEqual(tiny['focus'], [])

    def test_the_two_worst_habits_are_ranked(self):
        coaching = build_coaching(trip(20, braking=12, accel=20, steering=6), history(braking=5, accel=5, steering=5))
        self.assertEqual([e['area'] for e in coaching['focus']], ['acceleration', 'braking'])   # 300 % then 140 %; steering is only +20 %

    def test_idle_fast_and_coasting(self):
        usual = {'idle_min': 1.0, 'over_130_min': 0.0, 'coasting_percent': 30}
        bad = {'idle_min': 9.0, 'over_130_min': 6.0, 'coasting_percent': 8}
        coaching = build_coaching(trip(20, eco=bad), history(eco=usual))
        self.assertEqual({e['area'] for e in coaching['focus']}, {'fast', 'idle'})   # the two worst; coasting would be third
        fast = next(e for e in coaching['focus'] if e['area'] == 'fast')
        self.assertEqual((fast['value'], fast['usual']), (30.0, 0.0))               # minutes per 100 km
        low_coast = build_coaching(trip(20, eco={**usual, 'coasting_percent': 8}), history(eco=usual))
        self.assertEqual(low_coast['focus'][0]['area'], 'coasting')
        self.assertEqual(low_coast['goal']['text'], 'Rilascio con iniezione tagliata: restare almeno a 30 % del tempo in marcia')

    def test_not_enough_history_or_a_short_trip_says_so(self):
        self.assertEqual(build_coaching(trip(20, braking=15), history(n=MIN_BASELINE - 1))['status'], 'few_trips')
        self.assertEqual(build_coaching(trip(20, braking=15, km=1.0), history())['status'], 'too_short')
        self.assertEqual(build_coaching(trip(20), [])['focus'], [])

    def test_only_earlier_trips_count_and_never_the_trip_itself(self):
        past = history(braking=5)
        now = trip(20, braking=15)
        later = trip(30, braking=80)
        coaching = build_coaching(now, [*past, now, later])
        self.assertEqual(coaching['baseline_trips'], 8)
        self.assertEqual(coaching['focus'][0]['usual'], 5.0)

    def test_the_usual_is_the_last_ten_trips(self):
        old = [trip(i, braking=50) for i in range(1, 6)]
        recent = [trip(i, braking=5) for i in range(6, 16)]
        self.assertEqual(build_coaching(trip(20, braking=5), old + recent)['baseline_trips'], 10)
        self.assertEqual(build_coaching(trip(20, braking=15), old + recent)['focus'][0]['usual'], 5.0)

    def test_trend_needs_six_trips_and_reads_the_last_three(self):
        worsening = [trip(i, braking=4) for i in range(1, 6)] + [trip(i, braking=9) for i in range(6, 9)]
        coaching = build_coaching(trip(20, braking=14), worsening)
        self.assertEqual(coaching['focus'][0]['trend'], 'in peggioramento')
        self.assertIsNone(build_coaching(trip(20, braking=15), history(n=4, braking=5))['focus'][0]['trend'])

    def test_missing_data_is_skipped_not_zero(self):
        bare = trip(20)
        bare['maneuvers'] = {'total': None, 'by_type': {}}
        bare['eco'] = None
        self.assertEqual(build_coaching(bare, history())['focus'], [])

    def test_the_model_gets_italian_keys_and_no_flags(self):
        public = public_coaching(build_coaching(trip(20, braking=15), history(braking=5)))
        self.assertEqual(public['stato'], 'ok')
        self.assertEqual(public['da_migliorare'][0], {'area': 'Frenate decise', 'questo_viaggio': 15.0, 'tuo_solito': 5.0,
                                                      'unita': 'ogni 100 km', 'differenza_percento': 200, 'andamento_recente': 'stabile'})
        self.assertNotIn('higher_is_better', str(public))
        self.assertEqual(public['obiettivo'], 'Frenate decise: restare sotto 5 ogni 100 km')
        self.assertIsNone(public_coaching(build_coaching(trip(20), []))['obiettivo'])

    def test_goal_text(self):
        self.assertEqual(goal_text({'label': 'Curve decise', 'usual': 2.5, 'unit': 'ogni 100 km', 'higher_is_better': False}),
                         'Curve decise: restare sotto 2,5 ogni 100 km')


class OverviewTest(unittest.TestCase):
    DAY = 86_400_000

    def trips(self):
        # 8 trips with 5 hard brakings per 100 km, then 3 with 15, then one calm again
        return [trip(i, braking=5) for i in range(1, 9)] + [trip(i, braking=15) for i in range(9, 12)] + [trip(12, braking=5)]

    def overview(self, first=5, last=12):
        items = self.trips()
        return build_overview(items, items[first - 1]['start_ms'], items[last - 1]['start_ms'] + 1)

    def test_kpis_of_a_period(self):
        ov = self.overview()
        self.assertEqual((ov['kpis']['trips'], ov['kpis']['judged']), (8, 8))
        self.assertEqual(ov['kpis']['in_line_percent'], 62)          # 5 of 8 trips without anything to correct
        self.assertEqual(ov['kpis']['streak'], 1)                    # only the last one
        self.assertEqual((ov['kpis']['worsening'], ov['kpis']['improving']), (1, 0))
        self.assertEqual(ov['kpis']['focus_area'], 'braking')
        self.assertEqual(ov['mood'], 'neutro')

    def test_each_trip_is_judged_against_the_trips_before_it(self):
        braking = next(h for h in self.overview()['habits'] if h['area'] == 'braking')
        self.assertEqual((braking['trips'], braking['worse_trips'], braking['better_trips']), (8, 3, 0))
        self.assertEqual([p['status'] for p in braking['series']], ['ok'] * 4 + ['worse'] * 3 + ['ok'])
        self.assertEqual(braking['series'][4]['usual'], 5.0)       # the usual of the moment, not of the period
        self.assertEqual((braking['trend'], braking['usual'], braking['tip'][:8]), ('in peggioramento', 5.0, 'Anticipa'))

    def test_goal_and_lists(self):
        ov = self.overview()
        self.assertEqual(ov['goal'], {'area': 'braking', 'text': 'Frenate decise: tornare al tuo solito (5 ogni 100 km)'})
        self.assertEqual((ov['to_work_on'], ov['strengths']), (['braking'], []))
        self.assertEqual([t['trip_id'] for t in ov['trips']][:2], [12, 11])          # newest first
        self.assertEqual(ov['trips'][1]['worse'], ['braking'])
        self.assertEqual([row[1:] for row in ov['timeline']][-5:], [[0, 0, 1], [1, 0, 1], [1, 0, 1], [1, 0, 1], [0, 0, 1]])   # oldest first, for the charts

    def test_periods_without_history_or_without_trips(self):
        early = self.overview(first=1, last=3)                 # nothing earlier to compare with
        self.assertEqual((early['kpis']['trips'], early['kpis']['judged'], early['kpis']['in_line_percent']), (3, 0, None))
        self.assertEqual((early['habits'], early['goal'], early['mood']), ([], None, 'neutro'))
        none = build_overview(self.trips(), 0, 1)
        self.assertEqual((none['kpis']['trips'], none['trips']), (0, []))
        self.assertEqual(build_overview([], 0, 10 ** 15)['kpis']['trips'], 0)

    def test_short_trips_do_not_count_and_a_calm_period_is_happy(self):
        items = self.trips()[:8] + [trip(20, braking=1, km=1.0)] + [trip(i, braking=5) for i in range(21, 25)]
        ov = build_overview(items, 0, 10 ** 15)
        self.assertEqual(ov['kpis']['trips'], 12)                   # the 1 km trip is out
        self.assertEqual((ov['kpis']['in_line_percent'], ov['kpis']['streak'], ov['mood']), (100, 9, 'contento'))

    def test_two_habits_far_from_usual_make_the_coach_worried(self):
        items = [trip(i, braking=5, accel=5) for i in range(1, 9)] + [trip(i, braking=15, accel=15) for i in range(9, 15)]
        ov = build_overview(items, items[8]['start_ms'], 10 ** 15)
        self.assertEqual((ov['mood'], sorted(ov['to_work_on'])), ('preoccupato', ['acceleration', 'braking']))


if __name__ == '__main__':
    unittest.main()

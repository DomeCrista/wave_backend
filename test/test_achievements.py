import unittest

from backend.assistant.ai_insights import telegram_block as ai_block
from backend.assistant.gemini import assistant_header, model_label
from backend.assistant.weekly_summary import week_block
from backend.core.storage import TelemetryStorage
from backend.trips.achievements import (PROGRESS, STANDARD, AchievementService, catalogue, clean_conditions, condition_progress, describe, evaluate,
                                        evaluated, medals_line, rule_matches, summarize, telegram_block)
from backend.trips.achievements_api import AchievementRoutes
from backend.trips.trip_digest import SCHEMA as DIGEST_SCHEMA
from test_system_events import NOW, FakeAssistant, Fixture

HOUR = 3_600_000


def digest(trip_id, km=10.0, start=None, **parts):
    base = {'trip_id': trip_id, 'start_ms': start if start is not None else trip_id * HOUR, 'distance_km': km, 'duration_min': 20.0,
            'when': {'weekday': 2, 'hour': 12, 'part': 'pranzo'}, 'fuel': {'l_per_100km': 6.5, 'reference_l_per_100km': 6.4},
            'maneuvers': {'total': 3, 'per_100km': 30.0}, 'score': {'value': 70, 'model': 'maneuver-score-1.1.0'},
            'eco': {'idle_min': 2.0, 'stop_start_min': 1.0, 'coasting_percent': 10, 'over_130_min': 0.0},
            'speed_mix': {'urban': 0.5, 'extra': 0.3, 'fast': 0.2}, 'user_style': None}
    for key, value in parts.items():
        base[key] = {**base[key], **value} if isinstance(value, dict) and isinstance(base.get(key), dict) else value
    return base


class EvaluationTest(unittest.TestCase):
    def test_standard_trophies_of_one_trip(self):
        won = evaluate([digest(1, km=320, maneuvers={'total': 0, 'per_100km': 0.0}, when={'weekday': 5, 'hour': 4})], [])[1]
        for code in ('distanza_50', 'distanza_150', 'distanza_300', 'velluto', 'mano_leggera', 'weekend', 'nottambulo', 'primo_viaggio'):
            self.assertIn(code, won)
        self.assertNotIn('alba', won)

    def test_a_missing_value_never_counts_as_zero(self):
        bare = {'trip_id': 1, 'start_ms': 0, 'distance_km': 15}
        won = evaluate([bare], [])[1]
        self.assertEqual(won, ['primo_viaggio'])   # no maneuvers, brakes or eco: no «Guida di velluto», no «Niente minimo»

    def test_history_uses_only_earlier_trips_and_order_by_start(self):
        trips = [digest(i, km=10 + i) for i in range(1, 7)]   # each one longer than the ones before
        won = evaluate(list(reversed(trips)), [])
        self.assertNotIn('record_distanza', won.get(4, []))    # the first four never set a record
        self.assertIn('record_distanza', won[5])
        self.assertIn('record_distanza', won[6])
        later = evaluate(trips + [digest(7, km=100)], [])
        self.assertEqual(later[5], won[5])                     # a new trip never takes a trophy away from an old one

    def test_milestones_of_trips_and_kilometres(self):
        trips = [digest(i, km=120) for i in range(1, 11)]
        won = evaluate(trips, [])
        self.assertIn('primo_viaggio', won[1])
        self.assertIn('viaggi_10', won[10])
        self.assertIn('km_1000', won[9])                       # 8 × 120 = 960, the ninth crosses 1000
        self.assertEqual(sum('km_1000' in codes for codes in won.values()), 1)

    def test_fuel_record_and_better_than_usual(self):
        trips = [digest(i, km=20, fuel={'l_per_100km': 7.0}) for i in range(1, 5)] + [digest(5, km=20, fuel={'l_per_100km': 5.0, 'reference_l_per_100km': 6.5})]
        won = evaluate(trips, [])
        self.assertIn('record_consumo', won[5])
        self.assertIn('sorso_leggero', won[5])
        self.assertIn('meglio_del_solito', won[5])


class ProgressTest(unittest.TestCase):
    def board(self, trips, rules=()):
        return {i['code']: i['progress'] for i in summarize(evaluated(trips, list(rules)), 'dev')['items']}

    def test_every_standard_trophy_can_measure_its_progress(self):
        self.assertEqual({code for code, *_ in STANDARD}, set(PROGRESS))

    def test_won_is_full_open_is_the_best_trip_and_never_full(self):
        p = self.board([digest(1, km=20), digest(2, km=40, start=10 * HOUR), digest(3, km=55, start=20 * HOUR)])
        self.assertEqual(p['distanza_50'], 1.0)                 # won
        self.assertAlmostEqual(p['distanza_150'], 55 / 150, places=3)   # the longest trip, not the last one
        self.assertAlmostEqual(p['km_1000'], 115 / 1000, places=3)      # milestones grow with the total
        self.assertAlmostEqual(p['viaggi_10'], 0.3, places=3)
        self.assertEqual(p['velluto'], 0.25)                    # 3 maneuvers: the farthest condition wins (1/(1+3))
        self.assertEqual(p['nottambulo'], 0.0)                  # yes-or-no trophies: empty until won
        self.assertIsNone(p['gelo'])                            # no temperature: nothing to measure, no bar
        tie = self.board([digest(i, km=20, start=i * HOUR) for i in range(1, 7)])
        self.assertEqual(tie['record_distanza'], 0.99)          # equal to the record is close, not won

    def test_custom_rules_use_the_farthest_condition(self):
        rule = {'id': 7, 'name': 'Lunga e lenta', 'tier': 'oro', 'note': '', 'enabled': True,
                'conditions': [{'metric': 'distance_km', 'op': 'gte', 'value': 100}, {'metric': 'speed_mean_kmh', 'op': 'lte', 'value': 40}]}
        p = self.board([digest(1, km=50, speed_mean_kmh=80)], [rule])
        self.assertAlmostEqual(p['custom:7'], 0.5, places=3)
        self.assertEqual(condition_progress([{'metric': 'hour', 'op': 'eq', 'value': 12}], digest(1)), 1.0)


class CustomRuleTest(unittest.TestCase):
    def test_conditions_are_checked(self):
        for bad in ([], [{'metric': 'nope', 'op': 'gte', 'value': 1}], [{'metric': 'distance_km', 'op': 'gt', 'value': 1}],
                    [{'metric': 'distance_km', 'op': 'gte', 'value': True}], [{'metric': 'hour', 'op': 'gte', 'value': 30}],
                    [{'metric': 'hour', 'op': 'gte', 'value': 3, 'x': 1}], [{'metric': 'hour', 'op': 'gte', 'value': 1}] * 5):
            with self.assertRaises(ValueError):
                clean_conditions(bad)

    def test_rules_match_with_and_and_describe_themselves(self):
        conditions = clean_conditions([{'metric': 'distance_km', 'op': 'gte', 'value': 20}, {'metric': 'hour', 'op': 'lte', 'value': 8}])
        self.assertTrue(rule_matches(conditions, digest(1, km=25, when={'hour': 7})))
        self.assertFalse(rule_matches(conditions, digest(1, km=25, when={'hour': 9})))
        self.assertFalse(rule_matches(conditions, {'distance_km': 25}))   # missing hour: not met
        self.assertEqual(describe(conditions), 'Distanza ≥ 20 km e ora di partenza ≤ 8 h')
        self.assertEqual(describe([{'metric': 'weekday', 'op': 'eq', 'value': 7}]), 'di domenica')

    def test_custom_rules_join_the_evaluation(self):
        rules = [{'id': 4, 'name': 'Pendolare', 'note': '', 'tier': 'oro', 'enabled': True,
                  'conditions': [{'metric': 'distance_km', 'op': 'gte', 'value': 12}]},
                 {'id': 5, 'name': 'Spenta', 'note': '', 'tier': 'oro', 'enabled': False,
                  'conditions': [{'metric': 'distance_km', 'op': 'gte', 'value': 1}]}]
        won = evaluate([digest(1, km=11), digest(2, km=13)], rules)
        self.assertNotIn('custom:4', won.get(1, []))
        self.assertIn('custom:4', won[2])
        self.assertFalse(any('custom:5' in c for c in won.values()))
        self.assertEqual([i['code'] for i in catalogue(rules) if i['kind'] == 'custom'], ['custom:4'])


class FakeDigests:
    def __init__(self, items):
        self.items, self.built = items, []

    def digests(self, device):
        return list(self.items)

    def completed_trip_ids(self, device):
        return [d['trip_id'] for d in self.items]

    def digest(self, device, trip_id):
        self.built.append(trip_id)
        return next(d for d in self.items if d['trip_id'] == trip_id)

    def known_device(self, device):
        return device == 'dev'

    def ensure(self, device, limit):
        return 2


class ServiceTest(unittest.TestCase):
    def setUp(self):
        self.storage = TelemetryStorage(':memory:')
        self.storage.connection.executescript(DIGEST_SCHEMA)
        self.digests = FakeDigests([digest(1, km=60), digest(2, km=8)])
        self.service = AchievementService(self.storage, self.digests)

    def tearDown(self):
        self.storage.close()

    def test_rules_are_validated_saved_and_retroactive(self):
        with self.assertRaises(ValueError):
            self.service.create({'name': 'x', 'tier': 'oro', 'conditions': [{'metric': 'distance_km', 'op': 'gte', 'value': 5}]})
        with self.assertRaises(ValueError):
            self.service.create({'name': 'Corto', 'tier': 'platino', 'conditions': [{'metric': 'distance_km', 'op': 'gte', 'value': 5}]})
        rule = self.service.create({'name': '  Giro   breve ', 'tier': 'bronzo', 'conditions': [{'metric': 'distance_km', 'op': 'lte', 'value': 10}]})
        self.assertEqual(rule['name'], 'Giro breve')
        self.assertEqual(rule['description'], 'Distanza ≤ 10 km')
        self.assertEqual([i['code'] for i in self.service.for_trip('dev', 2)], [f'custom:{rule["id"]}'])   # a past trip gets it at once
        self.service.update(rule['id'], {'enabled': False})
        self.assertEqual(self.service.for_trip('dev', 2), [])
        self.assertTrue(self.service.delete(rule['id']))
        self.assertFalse(self.service.delete(rule['id']))
        self.assertIsNone(self.service.update(rule['id'], {'name': 'Altro'}))

    def test_overview_counts_and_trip_list(self):
        view = self.service.overview('dev', missing=3)
        item = next(i for i in view['items'] if i['code'] == 'distanza_50')
        self.assertEqual((item['count'], item['first_trip_id'], item['last_trip_id']), (1, 1, 1))
        self.assertIn('distanza_50', view['by_trip']['1'])
        self.assertEqual(view['digests_missing'], 3)
        self.assertEqual(view['totals']['trips'], 2)
        self.assertEqual(self.service.for_trip('dev', 1)[0]['tier'], 'bronzo')

    def test_the_evaluation_is_cached_until_something_changes(self):
        calls = []
        original = self.digests.digests
        self.digests.digests = lambda device: calls.append(1) or original(device)
        self.service.overview('dev')
        self.service.for_trip('dev', 1)
        self.assertEqual(len(calls), 1)
        self.service.create({'name': 'Nuova', 'tier': 'oro', 'conditions': [{'metric': 'distance_km', 'op': 'gte', 'value': 1}]})
        self.service.for_trip('dev', 1)
        self.assertEqual(len(calls), 2)

    def test_routes(self):
        service = type('S', (), {'achievements': self.service, 'digests': self.digests,
                                 'costs': type('C', (), {'default_device': staticmethod(lambda: 'dev')})()})()
        routes = AchievementRoutes(service)
        status, body = routes.get('/api/achievements', {})
        self.assertEqual((status, body['device_id'], body['digests_missing']), (200, 'dev', 2))
        self.assertTrue(body['metrics'])
        self.assertEqual(routes.get('/api/achievements/devices/other', {})[0], 404)
        status, body = routes.get('/api/achievements/devices/dev/trips/1', {})
        self.assertEqual(body['items'][0]['code'], 'distanza_50')
        status, body = routes.post('/api/achievements/rules', {'name': 'Mia', 'tier': 'oro', 'conditions': [{'metric': 'hour', 'op': 'eq', 'value': 12}]})
        self.assertEqual(status, 201)
        rid = body['rule']['id']
        self.assertEqual(routes.patch(f'/api/achievements/rules/{rid}', {'tier': 'argento'})[1]['rule']['tier'], 'argento')
        self.assertEqual(routes.delete(f'/api/achievements/rules/{rid}')[0], 200)
        self.assertEqual(routes.delete(f'/api/achievements/rules/{rid}')[0], 404)


class TextTest(unittest.TestCase):
    def test_telegram_lines(self):
        items = [{'name': 'Fuori porta', 'description': 'Un viaggio di almeno 50 km', 'tier': 'bronzo'},
                 {'name': 'Maratona', 'description': 'Un viaggio di almeno 300 km', 'tier': 'oro'}]
        block = telegram_block(items)
        self.assertEqual(block.splitlines()[1], '\U0001F947 Maratona — Un viaggio di almeno 300 km')   # the most precious first
        self.assertEqual(medals_line(items), '\U0001F3C6 \U0001F947 Maratona · \U0001F949 Fuori porta')
        self.assertIn('e altre 2', telegram_block(items * 4))
        self.assertEqual(telegram_block([]), '')

    def test_model_names_match_the_site(self):
        self.assertEqual(model_label('gemini-3.1-flash-lite'), 'Gemini 3.1 Flash Lite')
        self.assertEqual(model_label('gemma-4-26b-a4b-it'), 'Gemma 4 26B A4B IT')
        self.assertEqual(assistant_header(''), '\U0001F916 Assistente')
        output = {'summary': 'Bene.', 'predictions': [], 'tip': 'Piano.'}
        self.assertTrue(ai_block(output, 'gemini-3.8-flash').startswith('\U0001F916 Assistente · Gemini 3.8 Flash\nBene.'))
        self.assertTrue(week_block({'summary': 'S.', 'highlights': ['h'], 'tip': 't'}, 'gemini-4-hydrogen').startswith(
            '\U0001F916 Assistente · Gemini 4 Hydrogen\n'))


class FakeTrophies:
    def __init__(self, items):
        self.items, self.calls = items, []

    def for_new_trip(self, device, trip_id):
        self.calls.append(trip_id)
        return self.items


class TelegramTrophiesTest(Fixture):
    ITEMS = [{'name': 'Maratona', 'description': 'Un viaggio di almeno 300 km', 'tier': 'oro'}]

    def setUp(self):
        super().setUp()
        self.trophies = FakeTrophies(self.ITEMS)
        self.events.achievements = self.trophies
        self.events._spawn = lambda function, *args: function(*args)
        self.events.ai_settle_s = 0
        self.old = self.add_trip('COMPLETED', created=NOW - 100)
        self.events.poll_trips(NOW - 10)   # baseline: the old trip is history

    def finish(self):
        trip = self.add_trip('IN_PROGRESS')
        self.events.poll_trips(NOW + 1000)
        self.set_state(trip, 'COMPLETED')
        self.events.poll_trips(NOW + 2000)
        return trip

    def report(self):
        return next(t for t in self.sent() if 'concluso' in t)

    def test_trophies_reach_telegram_without_the_assistant(self):
        trip = self.finish()
        self.assertEqual(self.trophies.calls, [trip])                    # never the old trip: retroactive only on the site
        self.assertIn('\U0001F3C6 Coppe del viaggio\n\U0001F947 Maratona', self.report())

    def test_trophies_come_before_the_assistant_and_its_model(self):
        ai = FakeAssistant()
        ai.result = {**ai.result, 'model': 'gemini-3.8-flash'}
        self.events.ai = ai
        self.finish()
        report = self.report()
        self.assertLess(report.index('Coppe del viaggio'), report.index('Assistente · Gemini 3.8 Flash'))

    def test_the_switches(self):
        self.events.update_setting('trip_achievements', {'telegram': False})
        self.finish()
        self.assertNotIn('Coppe', self.report())
        item = next(s for s in self.events.list_settings()['items'] if s['kind'] == 'trip_achievements')
        self.assertEqual(item['switches'], ['enabled', 'telegram'])
        self.events.update_setting('trip_achievements', {'enabled': False, 'telegram': True})
        self.trophies.calls.clear()
        self.add_trip('COMPLETED')
        self.events.poll_trips(NOW + 5000)
        self.assertEqual(self.trophies.calls, [])

    def test_a_failure_never_hurts_the_report(self):
        def boom(device, trip_id):
            raise RuntimeError('boom')
        self.trophies.for_new_trip = boom
        self.finish()
        self.assertIn('Distanza', self.report())


if __name__ == '__main__':
    unittest.main()

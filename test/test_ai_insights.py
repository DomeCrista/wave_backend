import io
import json
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import backend.assistant.ai_insights as ai_module
from backend.assistant.ai_insights import (AiInsights, OUTPUT_SCHEMA, PROMPT_VERSION, SYSTEM_PROMPT, clean_output, payload_numbers,
                                 polish_numbers, telegram_block, ungrounded)
from backend.web.api import make_handler
from test_gemini import FakeSdk, api_error
from backend.assistant.gemini import GeminiClient, GeminiConfig, GeminiError
from backend.assistant.insight_api import InsightRoutes
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from test_trip_digest import make_digest, ms, build_profile, build_forecasts

KEY = 'AIza-SECRET-KEY'
NOW = ms(2026, 11, 12, 12)


def answer(**changes):
    value = {'summary': 'Viaggio tranquillo: il consumo resta nella tua media.',
             'driving': {'tone': 'calma', 'comment': 'Guida regolare, poche sterzate decise.'},
             'predictions': [{'topic': 'consumo', 'text': 'Domani mattina prevedo circa 6 L/100 km (stima).', 'confidence': 'media'}],
             'tip': 'Se parti presto, scalda il motore con calma.'}
    value.update(changes)
    return value


class FakeDigests:
    """What the service needs from TripDigestService, built from the real digest builder."""

    def __init__(self):
        self.digest_ = make_digest(5, ms(2026, 11, 16, 7), km=20, l100=6.0, score=78.0)
        trips = [make_digest(i, ms(2026, 11, d, 6, 30), km=20, l100=6.0) for i, d in enumerate((3, 4, 5, 6, 9), 1)]
        self.profile = build_profile(trips)
        self.fuel = {'litres': 30.0, 'percent': 68.0, 'range_km': 480, 'as_of_ms': 123456789}

    def known_device(self, device):
        return device != 'ghost'

    def digest(self, device, trip_id):
        return self.digest_

    def digests(self, device):
        return [self.digest_]

    def insight(self, device, **_):
        return {'profile': self.profile, 'forecasts': build_forecasts(self.profile, self.fuel, NOW),
                'fuel_level': self.fuel, 'digests_missing': 0}


class FakeClient:
    def __init__(self, *results):
        self.results, self.calls = list(results), []

    def generate(self, model, system, user, schema, thinking=''):
        self.calls.append({'model': model, 'thinking': thinking, 'system': system, 'user': user, 'schema': schema})
        result = self.results.pop(0) if self.results else answer()
        if isinstance(result, Exception):
            raise result
        return result


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        IngestionService(self.storage)
        self.digests = FakeDigests()
        self.now, self.sleeps = NOW, []   # the fake sleep moves the clock, like real waiting would   # the fake sleep moves the clock, like real waiting would
        self.models = ('gemini-3.5-flash', 'gemini-3.1-flash-lite')

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def _sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += int(seconds * 1000)

    def make(self, *results, config=None):
        self.client = FakeClient(*results)
        self.ai = AiInsights(self.storage, config or GeminiConfig(KEY, self.models), self.digests, client=self.client,
                             sleep=self._sleep, clock=lambda: self.now)
        return self.ai


class GenerationTest(Base):
    def test_success_is_stored_and_the_same_data_never_costs_a_second_call(self):
        ai = self.make()
        first = ai.trip_report('dev', 5)
        self.assertEqual((first['model'], first['cached'], first['output']['driving']['tone']), (self.models[0], False, 'calma'))
        second = ai.trip_report('dev', 5)
        self.assertTrue(second['cached'])
        self.assertEqual(len(self.client.calls), 1)
        self.assertEqual(ai.cached('trip_report', 'trip:5')['output'], first['output'])
        self.digests.profile = build_profile(self.digests.profile and [make_digest(9, ms(2026, 11, 9, 6, 30), km=21, l100=6.1)])
        self.assertFalse(ai.trip_report('dev', 5)['cached'])   # different data: a new text

    def test_what_is_sent_has_no_ids_coordinates_or_exact_times(self):
        self.make().trip_report('dev', 5)
        call = self.client.calls[0]
        sent = call['user']
        for private in ('dev-secret', 'device_id', 'trip_id', 'start_ms', 'built_at_ms', 'as_of_ms', 'latitude', 'longitude', KEY):
            self.assertNotIn(private, sent)
        payload = json.loads(sent.split('\n', 1)[1])
        self.assertEqual(sorted(payload), ['carburante_auto', 'coaching', 'note_dati', 'previsioni', 'profilo', 'viaggio'])
        self.assertRegex(payload['note_dati']['etichetta_viaggio'], r'^viaggio di \w+ \w+, \d+ km$')
        self.assertEqual(payload['carburante_auto'], {'litres': 30.0, 'percent': 68.0, 'range_km': 480})
        self.assertTrue(payload['note_dati']['punteggio_affidabile'])
        self.assertIs(call['schema'], OUTPUT_SCHEMA)
        self.assertEqual(call['thinking'], 'medium')
        self.assertIn('PREVEDERE', call['system'])

    def test_an_unreliable_score_is_flagged_for_the_model(self):
        self.digests.digest_ = make_digest(5, ms(2026, 11, 16, 7), score=0.0)
        self.digests.profile = build_profile([self.digests.digest_, make_digest(6, ms(2026, 11, 17, 7), score=0.0)])
        self.make().trip_report('dev', 5)
        self.assertFalse(json.loads(self.client.calls[0]['user'].split('\n', 1)[1])['note_dati']['punteggio_affidabile'])
        self.assertIn('punteggio_affidabile è false', SYSTEM_PROMPT)

    def test_disabled_without_a_key(self):
        ai = self.make(config=GeminiConfig('', self.models))
        self.assertFalse(ai.enabled)
        self.assertIsNone(ai.trip_report('dev', 5))
        self.assertEqual(self.client.calls, [])
        self.assertFalse(ai.status()['enabled'])


class FallbackTest(Base):
    def test_a_made_up_number_rejects_the_answer_and_the_next_model_gets_a_turn(self):
        invented = answer(summary='Hai risparmiato 1999 litri e percorso 4312 km.')   # two figures that are nowhere in the data
        ai = self.make(invented)
        result = ai.trip_report('dev', 5)
        self.assertEqual(result['model'], self.models[1])
        self.assertEqual([c['model'] for c in self.client.calls], list(self.models))
        self.assertEqual(ai.last_error[:len(self.models[0])], self.models[0])
        self.assertIn('numbers not in the data', ai.last_error)

    def test_transient_error_moves_to_the_next_model_at_once(self):
        ai = self.make(GeminiError('retry', 'HTTP 504'))
        result = ai.trip_report('dev', 5)
        self.assertEqual(result['model'], self.models[1])
        self.assertEqual([c['model'] for c in self.client.calls], list(self.models[:2]))
        self.assertFalse([s for s in self.sleeps if s in (2, 6)])

    def test_every_model_is_tried_however_long_the_failures_take(self):
        ai = self.make(*[GeminiError('retry', 'HTTP 504')] * (len(self.models) - 1))
        ai._sleep = lambda seconds: setattr(self, 'now', self.now + 600_000)   # no total time limit
        result = ai.trip_report('dev', 5)
        self.assertEqual(result['model'], self.models[-1])

    def test_one_attempt_per_model_then_it_gives_up(self):
        ai = self.make(*[GeminiError('retry', 'HTTP 503')] * len(self.models))
        self.assertIsNone(ai.trip_report('dev', 5))
        self.assertEqual([c['model'] for c in self.client.calls], list(self.models))   # max attempts = number of models

    def test_quota_exhausts_the_model_for_today_and_gone_disables_it(self):
        ai = self.make(GeminiError('quota', 'HTTP 429'))
        self.assertEqual(ai.trip_report('dev', 5)['model'], self.models[1])
        usage = {m['model']: m for m in ai.status()['models']}
        self.assertTrue(usage[self.models[0]]['exhausted'])
        self.digests.digest_ = make_digest(6, ms(2026, 11, 17, 7))
        ai.trip_report('dev', 6)
        self.assertEqual(self.client.calls[-1]['model'], self.models[1])        # the exhausted model is not asked again today
        self.now += 24 * 3600_000 + 1000                                          # next Pacific day: the quota is back
        self.digests.digest_ = make_digest(7, ms(2026, 11, 18, 7))               # new data: not served from the cache
        ai2 = self.make(GeminiError('gone', 'HTTP 404'))
        ai2.trip_report('dev', 7)
        self.assertEqual({m['model']: m for m in ai2.status()['models']}[self.models[0]]['disabled'], 'HTTP 404')

    def test_a_per_minute_limit_waits_once_and_never_burns_the_day(self):
        ai = self.make(GeminiError('minute', 'HTTP 429', 22))
        result = ai.trip_report('dev', 5)
        self.assertEqual((result['model'], len(self.client.calls)), (self.models[0], 2))   # waited, then the same model answered
        self.assertEqual(self.sleeps, [22])
        self.assertFalse({m['model']: m for m in ai.status()['models']}[self.models[0]]['exhausted'])

    def test_a_second_per_minute_limit_moves_on_without_exhausting_the_model(self):
        ai = self.make(*[GeminiError('minute', 'HTTP 429')] * 2)
        self.assertEqual(ai.trip_report('dev', 5)['model'], self.models[1])
        self.assertFalse({m['model']: m for m in ai.status()['models']}[self.models[0]]['exhausted'])

    def test_a_per_minute_limit_waits_once_and_never_burns_the_day(self):
        ai = self.make(GeminiError('minute', 'HTTP 429', 22))
        result = ai.trip_report('dev', 5)
        self.assertEqual((result['model'], len(self.client.calls)), (self.models[0], 2))   # waited, then the same model answered
        self.assertEqual(self.sleeps, [22])
        self.assertFalse({m['model']: m for m in ai.status()['models']}[self.models[0]]['exhausted'])

    def test_a_second_per_minute_limit_moves_on_without_exhausting_the_model(self):
        ai = self.make(*[GeminiError('minute', 'HTTP 429')] * 2)
        self.assertEqual(ai.trip_report('dev', 5)['model'], self.models[1])
        self.assertFalse({m['model']: m for m in ai.status()['models']}[self.models[0]]['exhausted'])

    def test_a_rejected_key_stops_the_whole_chain(self):
        ai = self.make(GeminiError('auth', 'HTTP 403'))
        self.assertIsNone(ai.trip_report('dev', 5))
        self.assertEqual(len(self.client.calls), 1)
        self.assertNotIn(KEY, json.dumps(ai.status()))

    def test_a_parameter_the_model_refuses_is_dropped_and_remembered(self):
        ai = self.make(GeminiError('thinking', 'HTTP 400 thinking level'))
        self.assertEqual(ai.trip_report('dev', 5)['model'], self.models[0])
        self.assertEqual([c['thinking'] for c in self.client.calls], ['medium', ''])
        self.digests.digest_ = make_digest(6, ms(2026, 11, 17, 7))
        self.now += 60_000
        ai.trip_report('dev', 6)
        self.assertEqual(self.client.calls[-1]['thinking'], '')

    def test_everything_failing_returns_none_and_keeps_the_reason(self):
        ai = self.make(*[GeminiError('quota', 'HTTP 429')] * 2)
        self.assertIsNone(ai.trip_report('dev', 5))
        self.assertIn('HTTP 429', ai.status()['last_error'])
        self.assertTrue(all(m['exhausted'] for m in ai.status()['models']))
        self.assertIsNone(ai.cached('trip_report', 'trip:5'))                   # failures are never cached

    def test_the_budget_caps_calls_across_requests(self):
        config = GeminiConfig(KEY, ('only',), limits=(('only', 100, 5),))      # 5 a day, 4 usable
        ai = self.make(config=config)
        for trip in range(1, 6):
            self.digests.digest_ = make_digest(trip, ms(2026, 11, 16, 7), km=20 + trip)
            ai.trip_report('dev', trip)
            self.now += 5_000
        self.assertEqual(len(self.client.calls), 4)
        self.assertIn('budget', ai.last_error)


class ChecksTest(unittest.TestCase):
    PAYLOAD = {'consumo': 6.0, 'km': 480, 'testo': 'previsto per 25 km'}

    def test_numbers_must_exist_in_the_data(self):
        numbers = payload_numbers(self.PAYLOAD)
        self.assertEqual(numbers, {6.0, 480.0, 25.0})
        self.assertEqual(ungrounded(['circa 6,1 L/100 km su 25 km e 2 soste'], numbers), [])         # within 6 %, small integers free
        self.assertEqual(ungrounded(['ne farai 900 e spenderai 45 euro'], numbers), ['900', '45'])
        self.assertEqual(payload_numbers({'ok': True, 'x': [1, {'y': 2.5}]}), {1.0, 2.5})            # booleans are not numbers

    def test_clean_output_enforces_the_shape(self):
        payload = {'a': 6}
        self.assertEqual(clean_output(answer(), payload)['driving']['tone'], 'calma')
        long_text = 'parola ' * 90                                                                      # 630 chars: over 1.3x the limit
        with self.assertRaises(ValueError):
            clean_output(answer(summary=long_text), payload)
        trimmed = clean_output(answer(summary='parola ' * 65), payload)['summary']                        # 455 chars: trimmed, not rejected
        self.assertLessEqual(len(trimmed), 421)
        self.assertTrue(trimmed.endswith('…'))
        bad_cases = (answer(driving={'tone': 'aggressiva', 'comment': 'x'}), answer(predictions='no'),
                     answer(predictions=[answer()['predictions'][0]] * 4),
                     answer(predictions=[{'topic': 'meteo', 'text': 'x', 'confidence': 'alta'}]),
                     answer(predictions=[{'topic': 'consumo', 'text': 'x', 'confidence': 'certa'}]),
                     answer(tip='  '), answer(summary='Guarda https://example.org'), answer(tip='Sei a 41.123456, 12.8'),
                     answer(summary=5), {})
        for bad in bad_cases:
            with self.assertRaises(ValueError, msg=str(bad)[:60]):
                clean_output(bad, payload)


class CoachingTextTest(unittest.TestCase):
    COACHING = {'focus': 'Frenate più decise del solito: 3 ogni 100 km contro 1.', 'steps': ['Anticipa i rallentamenti sollevando il piede.'],
                'goal': 'Frenate decise: restare sotto 1 ogni 100 km'}
    PAYLOAD = {'a': 6, 'coaching': {'da_migliorare': [{'questo_viaggio': 3.0, 'tuo_solito': 1.0, 'unita': 'ogni 100 km'}]}}

    def test_a_valid_coaching_is_kept_and_checked(self):
        out = clean_output(answer(coaching=self.COACHING), self.PAYLOAD)
        self.assertEqual(out['coaching']['steps'], ['Anticipa i rallentamenti sollevando il piede.'])
        self.assertEqual(clean_output(answer(), self.PAYLOAD).get('coaching'), None)      # comments written before the coach stay valid

    def test_a_bad_coaching_is_refused(self):
        for bad in ({**self.COACHING, 'steps': []}, {**self.COACHING, 'steps': ['a', 'b', 'c']}, {**self.COACHING, 'steps': 'x'},
                    {**self.COACHING, 'focus': ' '}, {**self.COACHING, 'goal': 'vedi https://x.org'},
                    {**self.COACHING, 'goal': 'scendi a 40 frenate e 55 curve'}, 'no'):
            with self.assertRaises((ValueError, AttributeError), msg=str(bad)[:50]):
                clean_output(answer(coaching=bad), self.PAYLOAD)

    def test_the_telegram_block_carries_the_goal(self):
        out = clean_output(answer(coaching=self.COACHING), self.PAYLOAD)
        self.assertTrue(telegram_block(out).splitlines()[-1].startswith('\U0001F3AF Frenate decise'))
        self.assertNotIn('\U0001F3AF', telegram_block(clean_output(answer(), self.PAYLOAD)))

    def test_schema_and_prompt_ask_for_it(self):
        self.assertIn('coaching', OUTPUT_SCHEMA['required'])
        self.assertIn('coaching.da_migliorare', SYSTEM_PROMPT)
        self.assertGreaterEqual(PROMPT_VERSION, 7)


class DashboardTest(Base):
    def add_trip(self, trip_id, device='dev'):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                "INSERT INTO physical_trips(id,device_id,state,capture_status,created_at_ms) VALUES(?,?,'COMPLETED','observed',1)", (trip_id, device))

    def test_force_writes_a_new_text_without_touching_the_cache_rules(self):
        ai = self.make(answer(), answer(summary='Un altro commento, scritto di nuovo.'))
        first = ai.trip_report('dev', 5)
        self.assertEqual(ai.trip_report('dev', 5)['cached'], True)
        self.now += 20_000
        forced = ai.trip_report('dev', 5, force=True)
        self.assertFalse(forced['cached'])
        self.assertEqual(forced['output']['summary'], 'Un altro commento, scritto di nuovo.')
        self.assertNotEqual(first['output']['summary'], forced['output']['summary'])
        self.assertEqual(ai.cached('trip_report', 'trip:5')['output']['summary'], 'Un altro commento, scritto di nuovo.')  # newest wins
        self.assertEqual(len(self.client.calls), 2)

    def test_status_gives_the_dashboard_everything(self):
        self.add_trip(5)
        ai = self.make()
        ai.trip_report('dev', 5)
        status = ai.status()
        flash = {m['model']: m for m in status['models']}[self.models[0]]
        self.assertEqual((flash['calls_today'], flash['daily_cap'], flash['remaining_today'], flash['daily_limit']), (1, 16, 15, 20))
        self.assertGreater(status['resets_at_ms'], self.now)
        self.assertLessEqual(status['resets_at_ms'] - self.now, 24 * 3600_000)
        self.assertEqual(status['history'][0]['calls'], 1)
        self.assertEqual(status['stored_insights'], 1)
        recent = status['recent'][0]
        self.assertEqual((recent['trip_id'], recent['device_id'], recent['model'], recent['tone']), (5, 'dev', self.models[0], 'calma'))
        self.assertIn('Viaggio tranquillo', recent['summary'])

    def test_exhausted_and_disabled_models_have_nothing_remaining(self):
        ai = self.make(GeminiError('quota', 'x'), GeminiError('gone', 'y'))
        ai.trip_report('dev', 5)
        by_model = {m['model']: m for m in ai.status()['models']}
        self.assertEqual(by_model[self.models[0]]['remaining_today'], 0)
        self.assertTrue(by_model[self.models[0]]['exhausted'])
        self.assertEqual(by_model[self.models[1]]['remaining_today'], 0)
        self.assertEqual(by_model[self.models[1]]['disabled'], 'y')

    def test_the_telegram_block_is_short_and_honest_about_low_confidence(self):
        output = clean_output(answer(predictions=[{'topic': 'consumo', 'text': 'Consumo stabile (stima).', 'confidence': 'bassa'},
                                                  {'topic': 'stile', 'text': 'Stile in calo.', 'confidence': 'alta'}]), {'a': 1})
        block = telegram_block(output)
        lines = block.split('\n')
        self.assertEqual(lines[0], '\U0001F916 Assistente')
        self.assertEqual(lines[1], output['summary'])
        self.assertIn('\U0001F52E Consumo stabile (stima). (confidenza bassa)', lines)
        self.assertIn('\U0001F52E Stile in calo.', lines)
        self.assertEqual(lines[-1], f'\U0001F4A1 {output["tip"]}')
        self.assertLess(len(block), 900)


class StyleTest(Base):
    """The first real answer read like a spreadsheet: 93.0 %, 660.0 km, 55.4 points. Figures are rewritten like a person would."""

    def test_figures_are_written_the_italian_way(self):
        cases = {'Serbatoio al 93.0% e 660.0 km di autonomia.': 'Serbatoio al 93% e 660 km di autonomia.',
                 'Hai fatto 20.25 km a 5.44 l per 100km.': 'Hai fatto 20,2 km a 5,4 l per 100km.',
                 'Circa 6.5 L/100 km, poi 7.': 'Circa 6,5 L/100 km, poi 7.',
                 'Dopo 12.0.': 'Dopo 12.',                              # a sentence dot is not a decimal
                 'Versione 3.1.2 resta com\'è': 'Versione 3.1.2 resta com\'è',
                 'Già 5,5 con la virgola': 'Già 5,5 con la virgola'}
        for raw, expected in cases.items():
            self.assertEqual(polish_numbers(raw), expected)

    def test_the_stored_text_is_polished_and_coordinates_are_still_refused(self):
        raw = answer(summary='Serbatoio al 93.0% e 660.0 km di autonomia.', tip='Parti con 39.0 litri.')
        payload = {'a': [93, 660, 39]}
        cleaned = clean_output(raw, payload)
        self.assertEqual((cleaned['summary'], cleaned['tip']), ('Serbatoio al 93% e 660 km di autonomia.', 'Parti con 39 litri.'))
        with self.assertRaises(ValueError):                               # the polish must not hide a coordinate
            clean_output(answer(tip='Sei a 41.123456 di latitudine'), payload)

    def test_the_prompt_asks_for_a_trip_first_forward_looking_and_rounded_answer(self):
        for rule in ('come un amico', 'non chiamarlo mai «l\'ultimo viaggio»', 'etichetta_viaggio', 'CONSIGLIO', 'Il meteo lo conosci solo da meteo_arrivo',
                     'ARROTONDATE', 'km_to_reserve', 'car_range_km',
                     'Non citare punteggi numerici', 'punteggio_affidabile è false', 'Non contraddirti'):
            self.assertIn(rule, SYSTEM_PROMPT)

    def test_a_new_prompt_version_rewrites_the_cached_text(self):
        ai = self.make()
        ai.trip_report('dev', 5)
        ai.trip_report('dev', 5)
        self.assertEqual(len(self.client.calls), 1)
        original = ai_module.PROMPT_VERSION
        ai_module.PROMPT_VERSION = original + 1
        try:
            self.assertFalse(ai.trip_report('dev', 5)['cached'])
        finally:
            ai_module.PROMPT_VERSION = original
        self.assertEqual(len(self.client.calls), 2)


class ChoicesAndTestModeTest(Base):
    def test_the_chosen_model_goes_first_and_the_level_is_used(self):
        ai = self.make()
        ai.set_preferences(self.models[1], 'high')
        ai.trip_report('dev', 5)
        call = self.client.calls[0]
        self.assertEqual((call['model'], call['thinking']), (self.models[1], 'high'))
        self.assertEqual(ai.status()['preferences'], {'model': self.models[1], 'thinking': 'high'})
        self.assertEqual(ai.chain(), (self.models[1], self.models[0]))

    def test_off_means_no_reasoning_and_empty_means_the_default(self):
        ai = self.make()
        ai.set_preferences('', 'off')
        self.assertEqual(ai.level(), '')
        ai.set_preferences(None, '')
        self.assertEqual(ai.level(), 'medium')
        with self.assertRaises(ValueError):
            ai.set_preferences('gemini-nope', None)
        with self.assertRaises(ValueError):
            ai.set_preferences(None, 'extreme')

    def test_test_mode_reports_success_and_failure_and_changes_nothing(self):
        ai = self.make({'ok': True}, GeminiError('gone', 'HTTP 404'))
        good = ai.test_model(self.models[0], 'low')
        self.assertEqual((good['ok'], good['outcome'], good['thinking']), (True, 'ok', 'low'))
        bad = ai.test_model(self.models[1])
        self.assertEqual((bad['ok'], bad['outcome'], bad['detail']), (False, 'gone', 'HTTP 404'))
        self.assertEqual(ai.budget.usage(self.now)['models'][1]['disabled'], None)
        self.assertEqual(ai.preferences(), {'model': '', 'thinking': ''})
        self.assertEqual(ai.stats()['totals']['requests'], 2)
        with self.assertRaises(ValueError):
            ai.test_model('gemini-nope')

    def test_the_routes_save_choices_and_run_the_test(self):
        ai = self.make({'ok': True})

        class Service:
            pass

        service = Service()
        service.digests, service.ai = self.digests, ai
        routes = InsightRoutes(service)
        status, body = routes.post('/api/insights/ai/settings', {'model': self.models[0], 'thinking': 'off'})
        self.assertEqual((status, body['preferences']), (200, {'model': self.models[0], 'thinking': 'off'}))
        status, body = routes.post('/api/insights/ai/test', {'model': self.models[0]})
        self.assertEqual((status, body['result']['ok'], body['result']['thinking']), (200, True, None))
        with self.assertRaises(ValueError):
            routes.post('/api/insights/ai/test', {'model': 5})
        service.ai = self.make(config=GeminiConfig('', self.models))
        self.assertEqual(routes.post('/api/insights/ai/test', {'model': self.models[0]}), (409, {'error': 'ai_disabled'}))


class RoutesTest(Base):
    def setUp(self):
        super().setUp()
        self.ai = self.make()

        class Service:
            pass

        self.service = Service()
        self.service.digests, self.service.ai = self.digests, self.ai
        self.routes = InsightRoutes(self.service)

    def test_the_stats_route_takes_a_range_and_a_model(self):
        status, body = self.routes.get('/api/insights/ai/stats', {'range': ['7d'], 'model': [self.models[0]]})
        self.assertEqual((status, body['range'], body['model'], body['enabled']), (200, '7d', self.models[0], True))
        self.assertEqual(self.routes.get('/api/insights/ai/stats', {})[1]['range'], '24h')

    def test_cached_status_and_generation(self):
        path = '/api/insights/devices/dev/trips/5/ai'
        self.assertEqual(self.routes.get(path, {}), (404, {'error': 'no_insight'}))
        status, body = self.routes.post(path, {})
        self.assertEqual((status, body['insight']['cached']), (200, False))
        self.assertEqual(self.routes.get(path, {})[1]['insight']['output'], body['insight']['output'])
        self.assertTrue(self.routes.get('/api/insights/ai/status', {})[1]['enabled'])
        status, again = self.routes.post(path, {'force': True})                       # an explicit rewrite is a new call
        self.assertEqual((status, again['insight']['cached']), (200, False))
        self.assertEqual(len(self.client.calls), 2)
        self.assertEqual(self.routes.post(path, {})[1]['insight']['cached'], True)    # without force: from the cache
        self.assertEqual(self.routes.get('/api/insights/devices/ghost/trips/5/ai', {}), (404, {'error': 'unknown_device'}))
        self.assertEqual(self.routes.post('/api/insights/devices/ghost/trips/5/ai', {}), (404, {'error': 'unknown_device'}))
        self.assertEqual(self.routes.post('/api/insights/devices/dev/other', {})[0], 404)

    def test_the_coaching_route_needs_no_model(self):
        status, body = self.routes.get('/api/insights/devices/dev/trips/5/coaching', {})
        self.assertEqual((status, body['coaching']['status']), (200, 'few_trips'))     # one trip in the fake history: nothing to compare with
        self.assertEqual(self.client.calls, [])
        self.assertEqual(self.routes.get('/api/insights/devices/ghost/trips/5/coaching', {}), (404, {'error': 'unknown_device'}))

    def test_disabled_and_unavailable(self):
        self.service.ai = self.make(config=GeminiConfig('', self.models))
        self.assertEqual(self.routes.post('/api/insights/devices/dev/trips/5/ai', {}), (409, {'error': 'ai_disabled'}))
        self.service.ai = self.make(*[GeminiError('quota', 'x')] * 2)
        status, body = self.routes.post('/api/insights/devices/dev/trips/5/ai', {})
        self.assertEqual((status, body['error']), (503, 'ai_unavailable'))


class HttpTest(Base):
    def test_post_over_http(self):
        service = IngestionService(self.storage)
        service.digests, service.ai = self.digests, self.make()
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(service, require_login=False))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            url = f'http://127.0.0.1:{server.server_port}/api/insights/devices/dev/trips/5/ai'
            with urlopen(Request(url, data=b'{}', method='POST', headers={'Content-Type': 'application/json'})) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(json.loads(response.read())['insight']['output']['driving']['tone'], 'calma')
            with urlopen(url) as response:
                self.assertTrue(json.loads(response.read())['insight']['cached'])
            with self.assertRaises(HTTPError) as caught:
                urlopen(Request(url, data=b'not json', method='POST', headers={'Content-Type': 'application/json'}))
            self.assertEqual(caught.exception.code, 400)
        finally:
            server.shutdown()
            server.server_close()


class TitleTest(Base):
    def trip(self):
        with self.storage._lock, self.storage.connection:
            return self.storage.connection.execute(
                "INSERT INTO physical_trips(device_id,state,capture_status,created_at_ms) VALUES('dev','COMPLETED','observed',1)").lastrowid

    def stored(self, trip):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT title,source FROM trip_titles WHERE trip_id=?', (trip,)).fetchone()
        return tuple(row) if row else None

    def test_the_model_title_is_cleaned_and_saved_and_beats_the_automatic_one(self):
        trip = self.trip()
        self.digests.digest_ = make_digest(trip, ms(2026, 11, 13, 17), overview_extra={'route': {'paths': [[[12.87, 41.12], [12.89, 41.13]]]}})
        ai = self.make(answer(title='Giro serale per Moncalieri.'))
        ai.ensure_title('dev', trip)
        self.assertEqual(self.stored(trip), ('Giro pomeridiano di venerdì', 'auto'))
        ai.trip_report('dev', trip)
        self.assertEqual(self.stored(trip), ('Giro serale per Moncalieri', 'ai'))              # trailing dot gone, model beats auto
        ai.ensure_title('dev', trip)                                                           # never overwrites the model's title
        ai.save_title(trip, 'Altro', 'auto')
        self.assertEqual(self.stored(trip)[0], 'Giro serale per Moncalieri')
        self.assertEqual(ai.recent(1)[0]['title'], 'Giro serale per Moncalieri')

    def test_without_a_model_title_the_automatic_one_fills_in_and_rules_still_apply(self):
        payload = {'viaggio': {'when': {'weekday': 4, 'part': 'sera'}, 'route': None}}
        self.assertEqual(clean_output(answer(), payload)['title'], 'Viaggio serale di venerdì')
        self.assertEqual(clean_output(answer(title='  '), payload)['title'], 'Viaggio serale di venerdì')
        with self.assertRaises(ValueError):
            clean_output(answer(title='Verso 41.123456, 12.8'), payload)
        self.assertEqual(clean_output(answer(title='Uscita a Torino'), payload)['title'], 'Uscita a Torino')

    def test_a_trip_that_vanished_costs_nothing(self):
        ai = self.make(answer(title='Giro serale'))
        ai.trip_report('dev', 999)                                                              # no such physical trip: ignored
        self.assertIsNone(self.stored(999))


class JobTest(Base):
    """The page asks for the text and follows a job instead of holding one request open for up to 90 s (ADR-0112)."""

    def setUp(self):
        super().setUp()
        self.phases = []

    def _sleep(self, seconds):
        job = self.ai.job(5)
        self.phases.append((job['phase'], job['model'], job['wait_s']))
        super()._sleep(seconds)

    def wait_for(self, ai, trip=5):
        for _ in range(400):
            job = ai.job(trip)
            if job['state'] != 'running':
                return job
            threading.Event().wait(0.01)
        self.fail('job did not finish')

    def test_a_job_reports_its_phases_and_ends_with_the_saved_text(self):
        self.ai = self.make(GeminiError('minute', 'HTTP 429', 22))
        first = self.ai.start_job('dev', 5)
        self.assertEqual((first['state'], first['steps']), ('running', len(self.models)))
        job = self.wait_for(self.ai)
        self.assertEqual((job['state'], job['phase'], job['insight']['model']), ('done', 'done', self.models[0]))
        self.assertIn(('limit', self.models[0], 22), self.phases)               # the page could show «attendo 22 s»
        self.assertEqual(self.ai.cached('trip_report', 'trip:5')['output'], job['insight']['output'])   # saved: a reload loses nothing

    def test_a_failed_job_says_why_and_a_second_start_joins_a_running_one(self):
        self.ai = self.make(*[GeminiError('quota', 'HTTP 429 quota')] * 2)
        gate = threading.Event()
        original = self.ai.client.generate

        def slow(*args, **kwargs):
            gate.wait(2)
            return original(*args, **kwargs)
        self.ai.client.generate = slow
        self.ai.start_job('dev', 5)
        self.assertEqual(self.ai.start_job('dev', 5)['state'], 'running')      # same job, not a second generation
        gate.set()
        job = self.wait_for(self.ai)
        self.assertEqual(job['state'], 'failed')
        self.assertIn('429', job['error'])
        self.assertEqual(len(self.client.calls), 2)                               # one call per model, nothing more

    def test_a_timeout_goes_to_the_next_model_without_asking_the_slow_one_again(self):
        ai = self.make(GeminiError('timeout', 'no answer in 60 s'))
        self.assertEqual(ai.trip_report('dev', 5)['model'], self.models[1])
        self.assertEqual([c['model'] for c in self.client.calls], list(self.models))
        self.assertEqual(self.sleeps, [])

    def test_routes_start_a_background_job_and_tell_where_to_look(self):
        self.ai = self.make()

        class Service:
            pass
        service = Service()
        service.digests, service.ai = self.digests, self.ai
        routes = InsightRoutes(service)
        path = '/api/insights/devices/dev/trips/5/ai'
        self.assertEqual(routes.get(path + '/job', {}), (404, {'error': 'no_job'}))
        status, body = routes.post(path, {'background': True})
        self.assertEqual((status, body['job']['trip_id']), (202, 5))
        self.wait_for(self.ai)
        status, body = routes.get(path + '/job', {})
        self.assertEqual((status, body['job']['state']), (200, 'done'))


class CallLogTest(Base):
    """Every real call is logged for the dashboard; a call that fails and a call whose answer is rejected both count as errors."""

    def test_successes_and_failures_are_logged_per_model(self):
        ai = self.make(GeminiError('retry', 'HTTP 503'), GeminiError('quota', 'HTTP 429'))
        self.assertIsNone(ai.trip_report('dev', 5))   # one attempt per model: both failed
        stats = ai.stats('24h')
        self.assertEqual((stats['totals']['requests'], stats['totals']['ok'], stats['totals']['errors']), (2, 0, 2))
        self.assertEqual(stats['errors_by_kind'], {'retry': 1, 'quota': 1})
        self.assertEqual({m['model']: (m['requests'], m['ok']) for m in stats['by_model']}, {self.models[0]: (1, 0), self.models[1]: (1, 0)})

    def test_a_rejected_answer_is_an_error_with_its_own_kind_and_usage_is_kept(self):
        ai = self.make(answer(summary='Hai risparmiato 1999 litri e percorso 4312 km.'))
        self.client.last_usage = (80, 25)
        ai.trip_report('dev', 5)
        stats = ai.stats('24h')
        self.assertEqual(stats['errors_by_kind'], {'rejected': 1})
        self.assertEqual((stats['totals']['input_tokens'], stats['totals']['output_tokens']), (160, 50))
        self.assertIn('numbers not in the data', stats['recent_errors'][0]['detail'])

    def test_a_logging_failure_never_breaks_the_generation_and_the_filter_ignores_unknown_models(self):
        ai = self.make()
        ai.budget.record = lambda *a, **k: (_ for _ in ()).throw(RuntimeError('disk full'))
        self.assertEqual(ai.trip_report('dev', 5)['model'], self.models[0])
        self.assertEqual(ai.stats('24h', 'not-a-model')['model'], None)


class TimeoutKindTest(unittest.TestCase):
    def test_a_read_timeout_is_its_own_kind(self):
        class ReadTimeout(Exception):  # the SDK's HTTP layer names its timeouts like this
            pass
        for raised in (TimeoutError('The read operation timed out'), ReadTimeout('timed out')):
            with self.assertRaises(GeminiError) as caught:
                GeminiClient(GeminiConfig(KEY), FakeSdk(raised)).generate('m', 's', 'u', {})
            self.assertEqual(caught.exception.kind, 'timeout')
        with self.assertRaises(GeminiError) as caught:
            GeminiClient(GeminiConfig(KEY), FakeSdk(ConnectionError('connection refused'))).generate('m', 's', 'u', {})
        self.assertEqual(caught.exception.kind, 'retry')                          # other network errors are still retried


class QuotaKindTest(unittest.TestCase):
    """A 429 is the end of the day only when Google says so: a per-minute limit must not switch the model off until midnight."""

    def http_429(self, *quota_ids, delay=None):
        details = [{'violations': [{'quotaId': q} for q in quota_ids]}] + ([{'retryDelay': delay}] if delay else [])
        return GeminiClient(GeminiConfig(KEY), FakeSdk(api_error(429, 'quota', details)))

    def kind(self, client):
        with self.assertRaises(GeminiError) as caught:
            client.generate('m', 's', 'u', {})
        return caught.exception

    def test_per_minute_per_day_and_unclear(self):
        minute = self.kind(self.http_429('GenerateRequestsPerMinutePerProjectPerModel', delay='23s'))
        self.assertEqual((minute.kind, minute.retry_after), ('minute', 23))
        self.assertEqual(self.kind(self.http_429('GenerateRequestsPerDayPerProjectPerModel')).kind, 'quota')
        self.assertEqual(self.kind(self.http_429('PerMinute', 'PerDay')).kind, 'quota')
        self.assertEqual(self.kind(self.http_429()).kind, 'quota')          # nothing said: the safe, old meaning


class PayloadExtrasTest(Base):
    def test_weather_and_the_usual_route_reach_the_model_and_no_gps_means_no_request(self):
        calls = []

        class Weather:
            def forecast(self, lat, lon):
                calls.append((lat, lon))
                return {'adesso': {'temperatura_c': 9, 'cielo': 'pioggia', 'vento_kmh': 12}}
        self.digests.digest_ = make_digest(5, ms(2026, 11, 16, 7), overview_extra={'route': {'paths': [[[12.87, 41.12], [12.9, 41.13]]]}})
        self.client = FakeClient()
        ai = AiInsights(self.storage, GeminiConfig(KEY, self.models), self.digests, client=self.client, sleep=self._sleep,
                        clock=lambda: self.now, weather=Weather())
        ai.trip_report('dev', 5)
        payload = json.loads(self.client.calls[0]['user'].split('\n', 1)[1])
        self.assertEqual(calls, [(41.13, 12.9)])                              # the arrival: where the next trip starts
        self.assertEqual(payload['meteo_arrivo']['adesso']['cielo'], 'pioggia')
        self.assertEqual(payload['viaggio']['route'], {'start': [41.12, 12.87], 'end': [41.13, 12.9]})
        self.assertNotIn('percorso_abituale', payload)                        # the only trip is this one
        calls.clear()
        self.digests.digest_ = make_digest(6, ms(2026, 11, 16, 7))             # no GPS: no weather request at all
        ai.trip_report('dev', 6)
        self.assertEqual(calls, [])

    def test_the_trophies_of_this_trip_reach_the_model_and_the_prompt_explains_them(self):
        class Trophies:
            def for_trip(self, device, trip_id):
                return [{'code': 'distanza_50', 'name': 'Fuori porta', 'description': 'Un viaggio di almeno 50 km', 'tier': 'bronzo',
                         'group': 'Strada', 'kind': 'standard'}]
        ai = self.make()
        ai.achievements = Trophies()
        ai.trip_report('dev', 5)
        payload = json.loads(self.client.calls[0]['user'].split('\n', 1)[1])
        self.assertEqual(payload['coppe_del_viaggio'], [{'nome': 'Fuori porta', 'descrizione': 'Un viaggio di almeno 50 km', 'livello': 'bronzo'}])
        self.assertIn('coppe_del_viaggio', self.client.calls[0]['system'])
        ai.achievements = None
        self.assertNotIn('coppe_del_viaggio', ai.trip_payload('dev', 5))   # no trophies: the key is absent, the model says nothing


if __name__ == '__main__':
    unittest.main()

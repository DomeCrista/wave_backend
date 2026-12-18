import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from google.genai import errors, types

from backend.assistant.gemini import (BUDGET_SHARE, GeminiBudget, GeminiClient, GeminiConfig, GeminiError, KNOWN_LIMITS, next_pacific_midnight_ms,
                            pacific_day)
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage

KEY = 'AIza-SECRET-KEY'
SCHEMA = {'type': 'OBJECT', 'properties': {'a': {'type': 'STRING'}}}


def ms(year, month, day, hour=12, minute=0):
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)


def response(payload):
    return types.GenerateContentResponse.model_validate(payload)


def reply(value, finish='STOP', thought=None):
    parts = ([{'text': 'ragionamento interno', 'thought': True}] if thought else []) + [{'text': json.dumps(value)}]
    return response({'candidates': [{'content': {'parts': parts}, 'finishReason': finish}]})


def api_error(code, message='', details=None):
    body = {'error': {'code': code, 'message': message, **({'details': details} if details else {})}}
    return (errors.ServerError if code >= 500 else errors.ClientError)(code, body)


class FakeSdk:
    """Stands in for `genai.Client`: records every `models.generate_content` call and returns or raises the queued results."""

    def __init__(self, *results):
        self.results, self.calls, self.models = list(results), [], self

    def generate_content(self, model, contents, config):
        self.calls.append({'model': model, 'contents': contents, 'config': config})
        result = self.results.pop(0) if self.results else reply({'a': 'ok'})
        if isinstance(result, Exception):
            raise result
        return result


class FakeOpener:
    def __init__(self, *results):
        self.results, self.requests = list(results), []

    def __call__(self, request, timeout=None):
        self.requests.append((request, json.loads(request.data)))
        result = self.results.pop(0) if self.results else reply({'a': 'ok'})
        if isinstance(result, Exception):
            raise result
        return io.BytesIO(json.dumps(result).encode())


class ConfigTest(unittest.TestCase):
    def test_off_without_a_key_and_sane_defaults(self):
        config = GeminiConfig.from_environment({})
        self.assertFalse(config.enabled)
        self.assertEqual(config.models, ('gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.1-flash-lite'))
        self.assertEqual(config.thinking, 'medium')

    def test_environment_models_thinking_and_limits(self):
        env = {'WAVECAR_GEMINI_API_KEY': ' k ', 'WAVECAR_GEMINI_MODELS': 'a, b ,', 'WAVECAR_GEMINI_THINKING': 'HIGH',
               'WAVECAR_GEMINI_LIMITS': 'a:3:10,bad,b:x:y,c:0:5'}
        config = GeminiConfig.from_environment(env)
        self.assertTrue(config.enabled)
        self.assertEqual((config.api_key, config.models, config.thinking), ('k', ('a', 'b'), 'high'))
        self.assertEqual(config.limit('a'), (3, 10))                       # overridden
        self.assertEqual(config.limit('gemini-3.1-flash-lite'), (15, 500))  # known
        self.assertEqual(config.limit('unknown-model'), (5, 20))           # the strictest
        self.assertEqual(GeminiConfig.from_environment({'WAVECAR_GEMINI_API_KEY': 'k', 'WAVECAR_GEMINI_THINKING': 'turbo'}).thinking, 'medium')
        self.assertEqual(GeminiConfig.from_environment({'WAVECAR_GEMINI_API_KEY': 'k', 'WAVECAR_GEMINI_THINKING': ''}).thinking, '')


class PacificDayTest(unittest.TestCase):
    def test_quota_day_follows_pacific_time_with_daylight_saving(self):
        self.assertEqual(pacific_day(ms(2026, 11, 12, 7, 30)), '2026-11-11')   # 23:30 PST
        self.assertEqual(pacific_day(ms(2026, 11, 12, 8, 30)), '2026-11-12')   # 00:30 PST
        self.assertEqual(pacific_day(ms(2026, 7, 1, 6, 59)), '2026-06-30')     # 23:59 PDT
        self.assertEqual(pacific_day(ms(2026, 7, 1, 7, 0)), '2026-07-01')
        # daylight saving starts on the second Sunday of March (2026-03-08) and ends on the first of November (2026-11-01)
        self.assertEqual(pacific_day(ms(2026, 3, 7, 7, 30)), '2026-03-06')     # PST: 23:30 the day before
        self.assertEqual(pacific_day(ms(2026, 3, 9, 7, 30)), '2026-03-09')     # PDT: already 00:30
        self.assertEqual(pacific_day(ms(2026, 10, 31, 7, 30)), '2026-10-31')    # PDT: 00:30
        self.assertEqual(pacific_day(ms(2026, 11, 2, 7, 30)), '2026-11-01')     # PST again: 23:30 the day before


class NextResetTest(unittest.TestCase):
    def test_the_quota_resets_at_the_next_midnight_pacific_time(self):
        cases = {ms(2026, 11, 12, 12): ms(2026, 11, 13, 8),    # PST: midnight is 08:00 UTC
                 ms(2026, 11, 12, 7, 30): ms(2026, 11, 12, 8),  # still the 11th in California
                 ms(2026, 7, 1, 12): ms(2026, 7, 2, 7),         # PDT: midnight is 07:00 UTC
                 ms(2026, 3, 8, 12): ms(2026, 3, 9, 7),         # the day DST starts: the next midnight is already PDT
                 ms(2026, 11, 1, 12): ms(2026, 11, 2, 8)}       # the day DST ends: the next midnight is PST
        for now, expected in cases.items():
            reset = next_pacific_midnight_ms(now)
            self.assertEqual(reset, expected, datetime.fromtimestamp(now / 1000, timezone.utc).isoformat())
            self.assertNotEqual(pacific_day(reset), pacific_day(now))
            self.assertEqual(pacific_day(reset - 1), pacific_day(now))


class ClientTest(unittest.TestCase):
    def client(self, *results):
        self.sdk = FakeSdk(*results)
        return GeminiClient(GeminiConfig(KEY), self.sdk)

    def test_request_shape_and_thought_parts_are_ignored(self):
        client = self.client(reply({'a': 'ciao'}, thought=True))
        self.assertEqual(client.generate('gemini-3.5-flash', 'sistema', 'utente', SCHEMA, 'low'), {'a': 'ciao'})
        call = self.sdk.calls[0]
        self.assertEqual((call['model'], call['contents']), ('gemini-3.5-flash', 'utente'))
        config = call['config']
        self.assertEqual((config.system_instruction, config.response_mime_type), ('sistema', 'application/json'))
        self.assertEqual(config.response_schema, SCHEMA)
        self.assertEqual(config.thinking_config.thinking_level.name, 'LOW')
        self.client().generate('m', 's', 'u', SCHEMA, '')
        self.assertIsNone(self.sdk.calls[0]['config'].thinking_config)

    def test_the_real_sdk_client_uses_v1beta_and_a_single_attempt(self):
        options = GeminiClient(GeminiConfig(KEY))._client()._api_client._http_options
        self.assertEqual((options.api_version, options.timeout), ('v1beta', 660_000))
        # Google's deadline is shorter than ours, so a slow model ends with Google's 504 and never with our socket timeout
        self.assertEqual(options.headers.get('X-Server-Timeout'), '600')
        self.assertEqual(options.retry_options.attempts, 1)

    def test_errors_are_classified_and_the_key_is_scrubbed(self):
        cases = ((api_error(429, 'quota'), 'quota'), (api_error(404, 'gone'), 'gone'), (api_error(403, f'bad {KEY}'), 'auth'),
                 (api_error(401), 'auth'), (api_error(503), 'retry'), (api_error(400, 'bad schema'), 'invalid'),
                 (api_error(400, 'Thinking level not supported'), 'thinking'), (ConnectionError(f'down {KEY}'), 'retry'))
        for error, kind in cases:
            with self.assertRaises(GeminiError) as caught:
                self.client(error).generate('m', 's', 'u', SCHEMA, 'low')
            self.assertEqual(caught.exception.kind, kind, str(error))
            self.assertNotIn(KEY, str(caught.exception))
        with self.assertRaises(GeminiError) as caught:  # a 400 about thinking only counts when thinking was requested
            self.client(api_error(400, 'thinking')).generate('m', 's', 'u', SCHEMA, '')
        self.assertEqual(caught.exception.kind, 'invalid')

    def test_token_usage_of_the_last_answer_includes_thinking(self):
        usage = {'promptTokenCount': 120, 'candidatesTokenCount': 40, 'thoughtsTokenCount': 15}
        answer = reply({'a': 'ciao'})
        answer.usage_metadata = types.GenerateContentResponseUsageMetadata.model_validate(usage)
        client = self.client(answer, reply({'a': 'ciao'}))
        client.generate('m', 's', 'u', SCHEMA)
        self.assertEqual(client.last_usage, (120, 55))
        client.generate('m', 's', 'u', SCHEMA)
        self.assertIsNone(client.last_usage)                                   # a reply without usage resets it

    def test_bad_answers(self):
        for result in (response({'candidates': []}), reply({'a': 1}, finish='MAX_TOKENS'),
                       response({'candidates': [{'content': {'parts': [{'text': 'not json'}]}, 'finishReason': 'STOP'}]}),
                       response({'candidates': [{'content': {'parts': [{'text': '[1, 2]'}]}, 'finishReason': 'STOP'}]}),
                       response({'promptFeedback': {'blockReason': 'SAFETY'}})):
            with self.assertRaises(GeminiError) as caught:
                self.client(result).generate('m', 's', 'u', SCHEMA)
            self.assertEqual(caught.exception.kind, 'invalid')


class BudgetTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.config = GeminiConfig(KEY, ('gemini-3.5-flash', 'gemini-3.1-flash-lite'))
        self.budget = GeminiBudget(self.storage, self.config)
        self.now = ms(2026, 11, 12, 12)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def test_calls_are_counted_spaced_and_capped_at_80_percent(self):
        model, (rpm, rpd) = 'gemini-3.5-flash', KNOWN_LIMITS['gemini-3.5-flash']
        self.assertEqual(self.budget.acquire(model, self.now), ('ok', 0))
        reason, wait = self.budget.acquire(model, self.now)                     # 5 requests/minute: one every ~13.8 s
        self.assertEqual(reason, 'ok')
        self.assertAlmostEqual(wait, 60 / rpm * 1.15, places=1)
        cap = int(rpd * BUDGET_SHARE)
        for _ in range(cap - 2):
            self.now += 20_000
            self.assertEqual(self.budget.acquire(model, self.now)[0], 'ok')
        self.now += 20_000
        self.assertEqual(self.budget.acquire(model, self.now), ('budget', 0))   # 16 of 20: the rest is kept
        usage = {m['model']: m for m in self.budget.usage(self.now)['models']}[model]
        self.assertEqual((usage['calls_today'], usage['daily_cap'], usage['daily_limit']), (cap, cap, rpd))
        self.assertEqual(self.budget.acquire(model, self.now + 24 * 3600_000)[0], 'ok')   # next day

    def test_a_long_wait_means_busy_so_the_next_model_is_tried(self):
        config = GeminiConfig(KEY, ('slow',), limits=(('slow', 1, 100),))       # 1 per minute
        budget = GeminiBudget(self.storage, config)
        budget.acquire('slow', self.now)
        self.assertEqual(budget.acquire('slow', self.now + 1000)[0], 'busy')

    def test_history_groups_calls_by_day(self):
        model = 'gemini-3.5-flash'
        for day_offset, calls in ((0, 3), (1, 2)):
            for _ in range(calls):
                self.budget.acquire(model, self.now + day_offset * 24 * 3600_000 + _ * 20_000)
        history = self.budget.history(7)
        self.assertEqual([h['calls'] for h in history], [2, 3])                  # most recent day first
        self.assertEqual(history[0]['models'], [{'model': model, 'calls': 2, 'exhausted': False}])

    def test_every_call_is_logged_and_the_dashboard_stats_group_it_by_time_model_and_error(self):
        t = self.now
        self.budget.record('gemini-3.5-flash', t - 2 * 3600_000, 'ok', 1500, (100, 30))
        self.budget.record('gemini-3.5-flash', t - 90_000, 'ok', 2500, (200, 60))
        self.budget.record('gemini-3.1-flash-lite', t - 60_000, 'retry', 900, None, 'HTTP 503 overloaded')
        self.budget.record('gemini-3.1-flash-lite', t - 30_000, 'ok', 500, (50, 10))
        stats = self.budget.stats('24h', t)
        self.assertEqual((stats['range'], stats['bucket_ms'], len(stats['series'])), ('24h', 3_600_000, 24))
        self.assertEqual(stats['totals'], {'requests': 4, 'ok': 3, 'errors': 1, 'input_tokens': 350, 'output_tokens': 100,
                                           'success_rate': 0.75, 'avg_latency_ms': 1500})
        self.assertEqual(stats['errors_by_kind'], {'retry': 1})
        self.assertEqual(stats['recent_errors'], [{'at_ms': t - 60_000, 'model': 'gemini-3.1-flash-lite', 'outcome': 'retry',
                                                   'detail': 'HTTP 503 overloaded'}])
        self.assertEqual(sum(point['requests'] for point in stats['series']), 4)
        self.assertGreater(stats['to_ms'], t)
        self.assertEqual([m['model'] for m in stats['by_model']], ['gemini-3.5-flash', 'gemini-3.1-flash-lite'])
        lite = stats['by_model'][1]
        self.assertEqual((lite['requests'], lite['ok'], lite['errors'], lite['avg_latency_ms']), (2, 1, 1, 500))
        only = self.budget.stats('24h', t, 'gemini-3.5-flash')                  # the model filter
        self.assertEqual((only['totals']['requests'], only['model']), (2, 'gemini-3.5-flash'))
        self.assertEqual(self.budget.stats('1h', t)['totals']['requests'], 3)    # the ranges differ
        self.assertEqual(self.budget.stats('bogus', t)['range'], '24h')

    def test_an_empty_range_has_no_rate_and_old_calls_are_pruned(self):
        stats = self.budget.stats('7d', self.now)
        self.assertEqual((stats['totals']['requests'], stats['totals']['success_rate'], stats['totals']['avg_latency_ms']), (0, None, None))
        self.assertEqual(len(stats['series']), 28)
        self.budget.record('m', self.now - 40 * 86_400_000, 'ok', 1)
        self.budget.record('m', self.now, 'ok', 1)                               # writing prunes what is older than 35 days
        with self.storage._lock:
            self.assertEqual(self.storage.connection.execute('SELECT COUNT(*) FROM gemini_calls').fetchone()[0], 1)

    def test_the_log_table_is_added_to_a_database_that_has_only_the_old_tables(self):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('DROP TABLE gemini_calls')
        GeminiBudget(self.storage, self.config)
        self.budget.record('m', self.now, 'ok', 1)

    def test_exhausted_until_the_next_pacific_day_and_disabled_for_good(self):
        model = 'gemini-3.5-flash'
        self.budget.mark_exhausted(model, self.now)
        self.assertEqual(self.budget.acquire(model, self.now)[0], 'exhausted')
        self.assertEqual(self.budget.acquire(model, self.now + 24 * 3600_000)[0], 'ok')
        self.budget.disable(model, 'HTTP 404', self.now)
        self.assertEqual(self.budget.acquire(model, self.now + 48 * 3600_000)[0], 'disabled')
        usage = {m['model']: m for m in self.budget.usage(self.now)['models']}
        self.assertEqual(usage[model]['disabled'], 'HTTP 404')
        self.assertFalse(usage['gemini-3.1-flash-lite']['exhausted'])


if __name__ == '__main__':
    unittest.main()

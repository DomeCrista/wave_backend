import json
import unittest
from datetime import datetime, timezone

import backend.assistant.ai_insights as ai_module
from backend.assistant.ai_insights import WEEK_SCHEMA, clean_week_output
from backend.notify.system_events import KINDS
from backend.notify.telegram_bot import HELP
from backend.trips.trip_digest import local_time
from backend.assistant.weekly_summary import (WeeklySummary, hours_text, local_to_utc_ms, public_week, telegram_text, week_block, week_bounds, week_label,
                                    week_stats)
from test_ai_insights import Base
from test_system_events import Fixture
from test_telegram_bot import BotTest


def utc(year, month, day, hour=0, minute=0):
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)


MONDAY = utc(2026, 11, 8, 23)             # Monday 9 November 2026, 00:00 Italian time (CET)
HOUR = 3_600_000


def digest(day, hour_of_day, km, litres=None, minutes=30, style=None, score=None, per100=None):
    """A trip digest on a given day of November 2026 (local time)."""
    start = local_to_utc_ms(datetime(2026, 11, day, hour_of_day))
    return {'trip_id': day * 100 + hour_of_day, 'start_ms': start, 'distance_km': km, 'duration_min': minutes,
            'fuel': {'liters': litres, 'l_per_100km': litres / km * 100 if litres else None}, 'user_style': style,
            'score': {'value': score}, 'maneuvers': {'per_100km': per100}}


WEEK = [digest(9, 8, 20, 1.1, style='calmo', score=80, per100=2), digest(11, 18, 52, 3.0, 90, style='normale', score=70, per100=4),
        digest(14, 10, 10, 0.6, 20, style='calmo', per100=1), digest(15, 9, 0.1)]          # the last one is key-on noise
BEFORE = [digest(3, 8, 30, 1.8), digest(5, 8, 40, 2.4)]


class FakeDigests:
    def __init__(self, items):
        self.items = items

    def digests(self, device):
        return self.items


class FakeCosts:
    def __init__(self, totals=None, error=None):
        self.totals, self.error, self.calls = totals, error, []

    def summary(self, device, from_ms, to_ms, group):
        self.calls.append((device, from_ms, to_ms, group))
        if self.error:
            raise self.error
        return self.totals


class CalendarTest(unittest.TestCase):
    def test_the_local_week_follows_italian_time_with_daylight_saving(self):
        start, end, monday = week_bounds(utc(2026, 11, 16, 9))                         # Monday 16 morning: the week that just ended
        self.assertEqual((start, monday.isoformat()), (MONDAY, '2026-11-09T00:00:00'))
        self.assertEqual(end - start, 7 * 24 * HOUR)
        self.assertEqual(week_bounds(utc(2026, 11, 14, 12))[0], MONDAY - 7 * 24 * HOUR)  # Saturday 14: still the week before the current one
        start, end, _ = week_bounds(utc(2026, 11, 14, 12), completed=False)
        self.assertEqual((start, end), (MONDAY, MONDAY + 7 * 24 * HOUR))
        october = week_bounds(utc(2026, 10, 28, 12))
        self.assertEqual((october[1] - october[0]) // HOUR, 169)                      # DST ends on Sunday 25 October: the week has an extra hour
        march = week_bounds(utc(2026, 3, 31, 12))
        self.assertEqual((march[1] - march[0]) // HOUR, 167)                          # and one less when it starts
        self.assertEqual(local_time(local_to_utc_ms(datetime(2026, 7, 1, 8))), datetime(2026, 7, 1, 8))
        self.assertEqual(week_label(datetime(2026, 11, 9)), '9–15 novembre')
        self.assertEqual(week_label(datetime(2026, 10, 26)), '26 ott – 1 nov')

    def test_hours_in_words(self):
        self.assertEqual([hours_text(0.25), hours_text(1.5), hours_text(4.2), hours_text(None)], ['15 min', '1 h 30 min', '4 h 12 min', '0 min'])


class StatsTest(unittest.TestCase):
    def test_a_week_in_numbers(self):
        w = week_stats(WEEK)
        self.assertEqual((w['trips'], w['km'], w['days']), (3, 82.0, 3))                # the 100 m of key-on noise is not a trip
        self.assertEqual((w['hours'], w['litres'], w['l_per_100km']), (2.3, 4.7, 5.7))
        self.assertEqual((w['longest_km'], w['longest_day']), (52.0, 'mercoledì'))
        self.assertEqual((w['styles'], w['rated'], w['score_mean'], w['maneuvers_per_100km']), ({'calmo': 2, 'normale': 1, 'sportivo': 0}, 3, 75.0, 2.3))
        empty = week_stats([])
        self.assertEqual((empty['trips'], empty['km'], empty['l_per_100km'], empty['longest_km'], empty['score_mean']), (0, 0, None, None, None))

    def test_build_compares_with_the_week_before_and_prices_it(self):
        costs = FakeCosts({'refuel_cost': 62.5, 'refuel_count': 1, 'trip_cost': 8.4, 'trip_litres': 4.7})
        summary = WeeklySummary(FakeDigests(WEEK + BEFORE), costs)
        week = summary.build('dev', MONDAY, MONDAY + 7 * 24 * HOUR)
        self.assertEqual((week['week']['trips'], week['before']['trips'], week['before']['km']), (3, 2, 70.0))
        self.assertEqual(week['changes'], {'km': 12.0, 'trips': 1, 'l_per_100km': -0.3})
        self.assertEqual(week['spending'], {'refuel_eur': 62.5, 'refuel_count': 1, 'trip_cost_eur': 8.4, 'trip_litres': 4.7})
        self.assertEqual(costs.calls, [('dev', MONDAY, MONDAY + 7 * 24 * HOUR - 1, 'day')])
        first = WeeklySummary(FakeDigests(WEEK)).build('dev', MONDAY, MONDAY + 7 * 24 * HOUR)
        self.assertEqual((first['before'], first['changes'], first['spending']), (None, None, None))      # no week before, no costs service
        for failing in (FakeCosts(error=ValueError('range')), FakeCosts({'refuel_cost': 0, 'trip_cost': None})):
            self.assertIsNone(WeeklySummary(FakeDigests(WEEK), failing).build('dev', MONDAY, MONDAY + 7 * 24 * HOUR)['spending'])

    def test_what_leaves_for_the_assistant_has_no_ids_dates_or_places(self):
        week = WeeklySummary(FakeDigests(WEEK + BEFORE), FakeCosts({'refuel_cost': 62.5, 'refuel_count': 1, 'trip_cost': 8.4})).build('dev', MONDAY, MONDAY + 7 * 24 * HOUR)
        payload = public_week(week)
        text = json.dumps(payload)
        for secret in ('dev', str(MONDAY), 'device', 'trip_id'):
            self.assertNotIn(secret, text)
        self.assertEqual(payload['settimana']['viaggi'], 3)
        self.assertEqual(payload['rispetto_alla_settimana_prima']['km'], 12.0)
        self.assertEqual(payload['spesa']['rifornimenti_eur'], 62.5)
        bare = public_week(WeeklySummary(FakeDigests(WEEK)).build('dev', MONDAY, MONDAY + 7 * 24 * HOUR))
        self.assertNotIn('spesa', bare)
        self.assertNotIn('rispetto_alla_settimana_prima', bare)


class TextTest(unittest.TestCase):
    def week(self, items=WEEK + BEFORE, costs=None):
        return WeeklySummary(FakeDigests(items), costs).build('dev', MONDAY, MONDAY + 7 * 24 * HOUR)

    def test_the_message_of_the_week(self):
        text = telegram_text(self.week(costs=FakeCosts({'refuel_cost': 62.5, 'refuel_count': 1, 'trip_cost': 8.4})), '9–15 novembre', ['Fuori casa: https://w.example/trips'])
        lines = text.split('\n')
        self.assertEqual(lines[0], '📅 Settimana 9–15 novembre')
        self.assertIn('3 viaggi · 82 km · 2 h 18 min in 3 giorni', text)
        self.assertIn('rispetto alla settimana prima: +12 km, +1 viaggio', text)
        self.assertIn('⛽ Consumo 5,7 L/100 km', text)
        self.assertIn('−0,3 L/100 km', text)
        self.assertIn('💶 Spesa: rifornimenti 62,50 € · carburante consumato 8,40 € (stima)', text)
        self.assertIn('🏁 Stile giudicato da te: 2 calmo · 1 normale', text)
        self.assertIn('📏 Il più lungo: 52 km, di mercoledì', text)
        self.assertEqual(lines[-2:], ['Tutti i viaggi:', 'Fuori casa: https://w.example/trips'])
        self.assertNotIn('None', text)

    def test_a_quiet_week_says_only_what_it_has(self):
        text = telegram_text(self.week([digest(10, 8, 5.5)]), '9–15 novembre')
        self.assertIn('1 viaggio · 5,5 km · 30 min in 1 giorno', text)
        for missing in ('⛽', '💶', '🏁', '📏', 'rispetto alla settimana prima', 'Tutti i viaggi'):
            self.assertNotIn(missing, text)


class AnswerTest(unittest.TestCase):
    PAYLOAD = {'settimana_del': '9–15 novembre', 'settimana': {'viaggi': 3, 'km': 82.0, 'consumo_l_100km': 5.7}, 'rispetto_alla_settimana_prima': {'km': 12.0}}
    GOOD = {'summary': 'Settimana tranquilla: 82 km in tre viaggi, 12 km più della scorsa.', 'highlights': ['Consumo circa 5,7 L/100 km, in linea.'],
            'tip': 'Anche questa settimana parti con calma nei viaggi brevi.'}

    def test_a_good_answer_is_cleaned_and_worded_for_telegram(self):
        cleaned = clean_week_output(dict(self.GOOD), self.PAYLOAD)
        self.assertEqual(cleaned['highlights'], ['Consumo circa 5,7 L/100 km, in linea.'])
        block = week_block(cleaned)
        self.assertTrue(block.startswith('🤖 Assistente\n'))
        self.assertIn('• Consumo circa 5,7', block)
        self.assertTrue(block.endswith('💡 Anche questa settimana parti con calma nei viaggi brevi.'))
        self.assertEqual(WEEK_SCHEMA['required'], ['summary', 'highlights', 'tip'])

    def test_bad_answers_are_refused(self):
        cases = ({**self.GOOD, 'highlights': []}, {**self.GOOD, 'highlights': ['a', 'b', 'c', 'd']}, {**self.GOOD, 'highlights': 'x'},
                 {**self.GOOD, 'summary': 'Guarda https://evil.example'}, {**self.GOOD, 'summary': ''},
                 {**self.GOOD, 'summary': 'Hai fatto 1999 km e speso 4312 euro.'}, {k: v for k, v in self.GOOD.items() if k != 'tip'})
        for answer in cases:
            with self.assertRaises(ValueError, msg=str(answer)[:50]):
                clean_week_output(answer, self.PAYLOAD)


class WeekAiTest(Base):
    def week(self):
        return WeeklySummary(FakeDigests(WEEK + BEFORE)).build('dev', MONDAY, MONDAY + 7 * 24 * HOUR)

    def test_the_assistant_writes_the_week_once_and_the_text_is_cached(self):
        answer = {'summary': 'Settimana tranquilla: 82 km in tre viaggi.', 'highlights': ['Consumo circa 5,7 L/100 km.'], 'tip': 'Parti con calma.'}
        ai = self.make(answer)
        first = ai.week_report('dev', self.week(), '9–15 novembre')
        again = ai.week_report('dev', self.week(), '9–15 novembre')
        self.assertEqual((first['output']['summary'], first['cached'], again['cached']), (answer['summary'], False, True))
        self.assertEqual(len(self.client.calls), 1)
        call = self.client.calls[0]
        self.assertIn('riepilogo della settimana', call['system'])
        self.assertIs(call['schema'], WEEK_SCHEMA)
        self.assertIn('9–15 novembre', call['user'])
        self.assertNotIn('"dev"', call['user'])
        self.assertEqual(ai.cached('week_report', f'week:dev:{MONDAY}')['model'], self.models[0])

    def test_a_weekly_answer_with_invented_numbers_goes_to_the_next_model_and_trips_keep_their_own_prompt(self):
        invented = {'summary': 'Hai fatto 1999 km e speso 4312 euro.', 'highlights': ['ok'], 'tip': 'Parti con calma.'}
        good = {'summary': 'Settimana tranquilla: 82 km in tre viaggi.', 'highlights': ['Consumo circa 5,7 L/100 km.'], 'tip': 'Parti con calma.'}
        ai = self.make(invented, good)
        result = ai.week_report('dev', self.week(), '9–15 novembre')
        self.assertEqual((result['model'], len(self.client.calls)), (self.models[1], 2))
        trip = self.make()                                                            # a trip report still uses the trip prompt and schema
        trip.trip_report('dev', 5)
        self.assertIs(self.client.calls[0]['system'], ai_module.SYSTEM_PROMPT)
        self.assertIs(self.client.calls[0]['schema'], ai_module.OUTPUT_SCHEMA)

    def test_the_dashboard_lists_the_weekly_texts_with_the_trips_of_their_week(self):
        from backend.trips.trip_digest import SCHEMA
        first = {'summary': 'Settimana tranquilla: 82 km in tre viaggi.', 'highlights': ['Consumo circa 5,7 L/100 km.'], 'tip': 'Parti con calma.'}
        again = {**first, 'summary': 'Settimana tranquilla, riscritta: 82 km in tre viaggi.'}
        ai = self.make(first, again)
        ai.week_report('dev', self.week(), '9–15 novembre')
        self.now += 60_000
        ai.week_report('dev', self.week(), '9–15 novembre', force=True)               # the newest version of the week wins, listed once
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            c.executescript(SCHEMA)
            for d in WEEK + BEFORE:
                c.execute("INSERT INTO physical_trips(id,device_id,state,capture_status,created_at_ms) VALUES(?,?,'COMPLETED','observed',1)", (d['trip_id'], 'dev'))
                c.execute('INSERT INTO trip_digests(trip_id,device_id,boundary_version,schema_version,built_at_ms,digest) VALUES(?,?,1,1,1,?)',
                          (d['trip_id'], 'dev', json.dumps(d)))
            c.execute("INSERT INTO trip_titles(trip_id,title,source,created_at_ms) VALUES(908,'Casa → Lavoro','ai',1)")
        week = ai.status()['weeks']
        self.assertEqual(len(week), 1)
        self.assertEqual((week[0]['start_ms'], week[0]['label'], week[0]['device_id']), (MONDAY, '9–15 novembre', 'dev'))
        self.assertEqual(week[0]['output']['summary'], again['summary'])
        self.assertEqual([t['trip_id'] for t in week[0]['trips']], [908, 1118, 1410])   # the week only, without the key-on noise
        self.assertEqual(week[0]['trips'][0]['title'], 'Casa → Lavoro')

    def test_off_without_a_key(self):
        from backend.assistant.gemini import GeminiConfig
        off = ai_module.AiInsights(self.storage, GeminiConfig(''), self.digests, clock=lambda: self.now)
        self.assertIsNone(off.week_report('dev', self.week(), 'x'))


class EventsTest(Fixture):
    class Ai:
        enabled = True

        def __init__(self):
            self.calls = []

        def week_report(self, device, week, label):
            self.calls.append((device, label))
            return {'output': {'summary': 'Settimana tranquilla.', 'highlights': ['Consumo in linea.'], 'tip': 'Parti con calma.'}}

    def setUp(self):
        super().setUp()
        self.add_trip('COMPLETED', created=MONDAY + HOUR)
        self.events.weekly = WeeklySummary(FakeDigests(WEEK + BEFORE), FakeCosts({'refuel_cost': 62.5, 'refuel_count': 1, 'trip_cost': 8.4}))
        self.events._spawn = lambda function, *args: function(*args)                  # the assistant's job runs here, not in a thread
        self.ai = self.Ai()
        self.events.ai = self.ai

    def texts(self):
        return self.sent()

    def test_the_summary_goes_out_once_on_monday_morning_with_the_assistants_words(self):
        week_end = MONDAY + 7 * 24 * HOUR                                             # Monday 16 November, 00:00 local
        self.events.check_week(week_end + 7 * HOUR)                                   # 07:00: before the hour
        self.assertEqual(self.texts(), [])
        self.events.check_week(week_end + 8 * HOUR + 1000)
        self.events.check_week(week_end + 9 * HOUR)                                   # never twice
        sent = self.texts()
        self.assertEqual(len(sent), 1)
        self.assertIn('📅 Settimana 9–15 novembre', sent[0])
        self.assertIn('3 viaggi · 82 km', sent[0])
        self.assertEqual(self.ai.calls, [('dev', '9–15 novembre')])
        self.assertIn('🤖 Assistente\nSettimana tranquilla.', sent[0])            # still pending when the words arrive: one message, not two
        self.assertIn('• Consumo in linea.', sent[0])
        self.assertIn('💡 Parti con calma.', sent[0])

    def test_settings_the_hour_the_switches_and_a_week_without_trips(self):
        week_end = MONDAY + 7 * 24 * HOUR
        self.assertEqual(self.events.update_setting('week_summary', {'params': {'hour': 18}})['params']['hour'], 18)
        self.events.check_week(week_end + 10 * HOUR)
        self.assertEqual(self.texts(), [])                                            # 18:00 is the hour now
        self.events.check_week(week_end + 18 * HOUR)
        self.assertEqual(len(self.texts()), 1)
        with self.assertRaises(ValueError):
            self.events.update_setting('week_summary', {'params': {'hour': 24}})
        self.assertEqual(self.events._setting('week_ai')['switches'], ['enabled', 'telegram'])
        self.assertEqual(KINDS['week_summary'][3], {'hour': 8})

    def test_no_assistant_text_when_its_switch_is_off_and_no_message_for_an_empty_week(self):
        self.events.update_setting('week_ai', {'enabled': False})
        week_end = MONDAY + 7 * 24 * HOUR
        self.events.check_week(week_end + 9 * HOUR)
        self.assertEqual((len(self.texts()), self.ai.calls), (1, []))
        quiet = EventsTest.Ai()
        self.events.weekly = WeeklySummary(FakeDigests([]))
        self.events.ai = quiet
        later = week_end + 7 * 24 * HOUR + 9 * HOUR                                   # the week after, no trips at all
        self.events.check_week(later)
        self.events.check_week(later + HOUR)
        self.assertEqual((len(self.texts()), quiet.calls), (1, []))                   # the empty week is skipped for good, not retried

    def test_a_failing_build_is_skipped_once_and_the_week_in_progress_has_no_comparison(self):
        class Broken:
            def build(self, *a):
                raise RuntimeError('digests unavailable')
        self.events.weekly = Broken()
        week_end = MONDAY + 7 * 24 * HOUR
        self.events.check_week(week_end + 9 * HOUR)
        self.events.check_week(week_end + 10 * HOUR)
        self.assertEqual(self.texts(), [])
        self.events.weekly = WeeklySummary(FakeDigests(WEEK + BEFORE))
        self.events._clock = lambda: MONDAY + 4 * 24 * HOUR + 12 * HOUR              # Friday 13 November
        text = self.events.week_text()
        self.assertIn('Settimana 9–15 novembre (finora)', text)
        self.assertNotIn('rispetto alla settimana prima', text)
        self.events.weekly = None
        self.assertEqual(self.events.week_text(), 'Il riepilogo settimanale non è disponibile.')
        self.events.check_week(week_end + 11 * HOUR)                                  # without the service it simply does nothing


class CommandTest(BotTest):
    def test_the_week_command_answers_and_is_in_the_help(self):
        self.events.weekly = WeeklySummary(FakeDigests(WEEK), None)
        self.add_trip('COMPLETED', created=MONDAY + HOUR)
        self.events._clock = lambda: MONDAY + 4 * 24 * HOUR
        self.assertIn('/settimana', HELP)
        self.bot.handle({'update_id': 1, 'message': {'chat': {'id': 42}, 'text': '/settimana'}})
        sent = self.sent()
        self.assertEqual(len(sent), 1)
        self.assertIn('📅 Settimana 9–15 novembre (finora)', sent[0])
        self.assertEqual(self.bot.reply_to('/week'), self.bot.reply_to('/settimana'))


if __name__ == '__main__':
    unittest.main()

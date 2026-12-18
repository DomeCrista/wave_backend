import tempfile
import unittest
from pathlib import Path

from backend.notify.notification_outbox import DeliveryOutbox
from backend.notify.notifications import NotificationService
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from backend.notify.system_events import SystemEvents, trip_report
from backend.notify.telegram import TelegramClient
from test_telegram_outbox import CONFIG, FakeOpener

NOW = 10_000_000_000


class FakeHistory:
    def __init__(self):
        self.stats = {'distance_km': 12.34, 'duration_ms': 25 * 60_000, 'speed_max_kmh': 97.6,
                      'drive_score': {'score': 78.4}, 'maneuvers': {'total': 5}}
        self.removed = set()
        self.styles, self.notes = {}, {}

    def style(self, c, device, trip_id):
        return {'style': self.styles.get(trip_id), 'note': self.notes.get(trip_id, ''), 'updated_at_ms': None}

    def set_style(self, device, trip_id, data):
        if trip_id in self.removed:
            raise ValueError('unknown physical trip')
        self.styles[trip_id], self.notes[trip_id] = data['style'], data['note']
        return self.style(None, device, trip_id)

    def detail(self, device, trip_id):
        if trip_id in self.removed:
            raise ValueError('unknown physical trip')
        return {'statistics': self.stats}


class Fixture(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        IngestionService(self.storage)  # creates the driving tables
        self.storage.connection.execute('PRAGMA foreign_keys=OFF')
        self.opener = FakeOpener()
        self.outbox = DeliveryOutbox(self.storage, TelegramClient(CONFIG, self.opener))
        self.notifications = NotificationService(self.storage)
        self.history = FakeHistory()
        self.events = SystemEvents(self.storage, self.notifications, self.outbox, CONFIG, self.history)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def add_fix(self, trip, uptime_us, message_id=None):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                "INSERT INTO driving_trip_observations(message_id,device_id,boot_id,legacy_trip_number,acquired_us,latitude,longitude,gps_acquired_us) VALUES(?,'dev','1',1,?,41.0,16.0,?)",
                (message_id or trip * 100 + 50, str(uptime_us + 500_000), str(uptime_us)))

    def edits(self):
        self.sent()
        return [body['text'] for method, body in self.opener.requests if method == 'editMessageText']

    def add_trip(self, state, created=NOW, gps=((41.1, 12.8), (41.2, 12.9))):
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            trip = c.execute("INSERT INTO physical_trips(device_id,state,capture_status,created_at_ms) VALUES('dev','%s','observed',?)" % state,
                             (created,)).lastrowid
            c.execute("INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin) VALUES(?,'dev','1',?,?,'automatic')", (trip, str(trip * 10_000 + 100), str(trip * 10_000 + 900)))
            for i, (lat, lon) in enumerate(gps):
                c.execute("INSERT INTO driving_trip_observations(message_id,device_id,boot_id,legacy_trip_number,acquired_us,latitude,longitude) VALUES(?,?,?,?,?,?,?)",
                          (trip * 100 + i, 'dev', '1', 1, str(trip * 10_000 + 200 + i * 100), lat, lon))
        return trip

    def set_state(self, trip, state):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE physical_trips SET state=? WHERE id=?', (state, trip))

    def sent(self):
        while self.outbox.process_next():
            pass
        return [body['text'] for method, body in self.opener.requests if method == 'sendMessage']


class SystemEventsTest(Fixture):

    def test_existing_trips_are_history_not_news(self):
        self.add_trip('COMPLETED')
        self.events.poll_trips(NOW)
        self.assertEqual(self.sent(), [])
        self.assertEqual(self.notifications.list()['unread_count'], 0)

    def test_trip_started_once(self):
        self.events.poll_trips(NOW)  # baseline
        trip = self.add_trip('IN_PROGRESS')
        self.events.poll_trips(NOW + 1000)
        self.events.poll_trips(NOW + 2000)
        messages = self.sent()
        self.assertEqual(len(messages), 1)
        self.assertIn('Viaggio partito', messages[0])
        self.assertIn('Fuori casa: https://pub.example/next#/live', messages[0])
        item = self.notifications.list()['items'][0]
        self.assertEqual((item['metric'], item['rule_id']), ('system.trip_started', None))
        self.assertTrue(trip)

    def test_trip_started_tells_when_the_first_fix_came(self):
        self.events.poll_trips(NOW)
        trip = self.add_trip('IN_PROGRESS')
        self.add_fix(trip, 95_400_000)
        self.add_fix(trip, 38_200_000, message_id=trip * 100 + 51)  # the earliest fix of the boot counts
        self.events.poll_trips(NOW + 1000)
        message, = self.sent()
        self.assertEqual(message.split('\n')[:3],
                         ['🚗 Viaggio partito', 'Il viaggio è iniziato.', "📍 Posizione GPS ottenuta dopo 38 s dall'avvio dell'ESP"])
        self.events.poll_trips(NOW + 2000)
        self.assertEqual(self.edits(), [])

    def test_a_later_fix_is_added_to_the_start_message(self):
        self.events.poll_trips(NOW)
        trip = self.add_trip('IN_PROGRESS')
        self.events.poll_trips(NOW + 1000)
        self.assertNotIn('Posizione GPS', self.sent()[0])  # no placeholder: push and the first text stay clean
        self.events.poll_trips(NOW + 6000)
        self.add_fix(trip, 74_000_000)
        self.events.poll_trips(NOW + 11_000)
        self.events.poll_trips(NOW + 16_000)
        edits = self.edits()
        self.assertEqual(len(self.sent()), 1)
        self.assertEqual(len(edits), 1)
        self.assertEqual(edits[0].split('\n')[2], "📍 Posizione GPS ottenuta dopo 1 min 14 s dall'avvio dell'ESP")
        self.assertIn('Fuori casa: https://pub.example/next#/live', edits[0])

    def test_a_fix_after_the_end_is_not_added(self):
        self.events.poll_trips(NOW)
        trip = self.add_trip('IN_PROGRESS')
        self.events.poll_trips(NOW + 1000)
        self.set_state(trip, 'COMPLETED')
        self.add_fix(trip, 50_000_000)
        self.events.poll_trips(NOW + 2000)
        self.assertEqual(self.edits(), [])

    def test_a_fix_after_half_an_hour_is_not_added(self):
        self.events.poll_trips(NOW)
        trip = self.add_trip('IN_PROGRESS')
        self.events.poll_trips(NOW + 1000)
        self.add_fix(trip, 60_000_000)
        self.events.poll_trips(NOW + 31 * 60_000)
        self.assertEqual(self.edits(), [])

    def test_finished_report_and_parking(self):
        self.events.poll_trips(NOW)
        trip = self.add_trip('IN_PROGRESS')
        self.events.poll_trips(NOW + 1000)
        self.set_state(trip, 'COMPLETED')
        self.events.poll_trips(NOW + 2000)
        self.events.poll_trips(NOW + 3000)
        _, finished, parking = self.sent()
        self.assertIn(f'Viaggio {trip} concluso', finished)
        self.assertIn('Distanza: 12,3 km', finished)
        self.assertIn('Durata: 25 min', finished)
        self.assertIn('Punteggio guida: 78/100 (provvisorio)', finished)
        self.assertIn(f'Fuori casa: https://pub.example/next#/trips/{trip}', finished)
        self.assertIn(f'A casa: http://192.168.1.2:9000/next#/trips/{trip}', finished)
        self.assertIn('maps?q=41.200000,12.900000', parking)  # last valid fix of the trip

    def test_noise_and_removed_trips_stay_silent(self):
        self.events.poll_trips(NOW)
        self.add_trip('COMPLETED')
        self.history.stats = {'distance_km': 0.0, 'duration_ms': 20_000}
        self.events.poll_trips(NOW + 1000)
        gone = self.add_trip('COMPLETED')
        self.history.removed.add(gone)
        self.history.stats = {'distance_km': 5.0, 'duration_ms': 600_000}
        self.events.poll_trips(NOW + 2000)
        self.assertEqual([m for m in self.sent() if 'concluso' in m or 'Parcheggio' in m], [])

    def test_old_trip_is_finished_but_not_started(self):
        self.events.poll_trips(NOW)
        self.add_trip('COMPLETED', created=NOW - 3_600_000)
        self.events.poll_trips(NOW + 1000)
        texts = self.sent()
        self.assertEqual(len(texts), 2)
        self.assertFalse(any('partito' in t for t in texts))

    def test_settings_control_each_channel(self):
        self.events.update_setting('parking_saved', {'enabled': False})
        self.events.update_setting('trip_started', {'telegram': False})
        self.events.poll_trips(NOW)
        self.add_trip('IN_PROGRESS')
        self.events.poll_trips(NOW + 1000)
        self.assertEqual(self.sent(), [])  # started: in-app only
        self.assertEqual(self.notifications.list()['unread_count'], 1)
        self.events.update_setting('trip_started', {'in_app': False})
        self.assertEqual([s['kind'] for s in self.events.list_settings()['items'] if not s['enabled']], ['parking_saved', 'tyres_check'])   # tyres_check: spenta di default (WI-166)
        for bad in ({'enabled': 1}, {'params': {'x': 1}}, 'text'):
            with self.assertRaises(ValueError):
                self.events.update_setting('trip_started', bad)
        self.assertIsNone(self.events.update_setting('nope', {}))

    def test_report_without_distance_or_score(self):
        lines = trip_report({'duration_ms': 3_900_000})
        self.assertEqual(lines[:2], ['Distanza: non disponibile', 'Durata: 1 h 05 min'])
        self.assertIn('Punteggio guida: non valutabile', lines)


class FakeAssistant:
    enabled = True

    def __init__(self, result='default'):
        self.calls, self.titled = [], []
        self.result = {'output': {'title': 'Giro serale per Moncalieri', 'summary': 'Viaggio sciolto, domani il solito percorso.',
                                  'driving': {'tone': 'calma', 'comment': 'Guida regolare.'},
                                  'predictions': [{'topic': 'consumo', 'text': 'Consumo nella media.', 'confidence': 'media'}],
                                  'tip': 'Parti con calma.'}} if result == 'default' else result

    def ensure_title(self, device, trip_id):
        self.titled.append((device, trip_id))

    def trip_report(self, device, trip_id):
        self.calls.append((device, trip_id))
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


class AssistantTest(Fixture):
    """The numeric report goes out first; the assistant's text is added to the same Telegram message (WI-132 phase 4)."""

    def setUp(self):
        super().setUp()
        self.ai = FakeAssistant()
        self.events.ai = self.ai
        self.events._spawn = lambda function, *args: function(*args)   # run the background job inline
        self.events.ai_settle_s = 0
        self.events.poll_trips(NOW - 10)                                 # baseline

    def finish_a_trip(self):
        trip = self.add_trip('IN_PROGRESS')
        self.events.poll_trips(NOW + 1000)
        self.set_state(trip, 'COMPLETED')
        self.events.poll_trips(NOW + 2000)
        return trip

    def test_the_text_is_added_to_the_message_of_the_finished_trip(self):
        trip = self.finish_a_trip()
        self.assertEqual(self.ai.calls, [('dev', trip)])
        reports = [t for t in self.sent() if 'concluso' in t]
        self.assertEqual(len(reports), 1)                                # one message, not two
        report = reports[0]
        self.assertIn('Distanza: 12,3 km', report)                       # the numeric report is still there
        self.assertIn('\U0001F916 Assistente\nViaggio sciolto', report)
        self.assertIn('Giro serale per Moncalieri · concluso', report)  # the header is the trip's title, not «Viaggio N»
        self.assertNotIn(f'Viaggio {trip} concluso', report)
        self.assertEqual(self.ai.titled, [('dev', trip)])
        self.assertIn('\U0001F52E Consumo nella media.', report)
        self.assertIn('\U0001F4A1 Parti con calma.', report)

    def test_a_message_already_sent_is_edited_not_duplicated(self):
        self.ai.result = None                                            # the first attempt fails: only the numeric report goes out
        trip = self.finish_a_trip()
        first = [t for t in self.sent() if 'concluso' in t]
        self.assertEqual(len(first), 1)
        self.assertNotIn('Assistente', first[0])
        self.ai.result = FakeAssistant().result
        with self.storage._lock:
            delivery = self.storage.connection.execute("SELECT id FROM notification_deliveries WHERE text LIKE '%concluso%'").fetchone()[0]
        self.events._ai_job('dev', trip, delivery)
        while self.outbox.process_next():
            pass
        edits = [body for method, body in self.opener.requests if method == 'editMessageText']
        self.assertEqual(len(edits), 1)
        self.assertIn('Assistente', edits[0]['text'])
        self.assertIn('Distanza: 12,3 km', edits[0]['text'])
        sends = [body for method, body in self.opener.requests if method == 'sendMessage' and 'concluso' in body['text']]
        keyboard = sends[0]['reply_markup']['inline_keyboard']
        self.assertEqual([b['callback_data'] for b in keyboard[0]], [f'st:{trip}:c', f'st:{trip}:n', f'st:{trip}:s'])
        self.assertEqual(edits[0]['reply_markup'], sends[0]['reply_markup'])   # the assistant's text must not drop the buttons
        self.events._ai_job('dev', trip, delivery)                       # a second run never appends twice
        self.assertEqual(self.outbox.text_of(delivery).count('Assistente'), 1)

    def test_settings_control_the_assistant_and_telegram_separately(self):
        self.events.update_setting('trip_ai', {'telegram': False})
        self.finish_a_trip()
        self.assertEqual(len(self.ai.calls), 1)                          # still written and saved for the site
        self.assertTrue(all('Assistente' not in t for t in self.sent()))
        self.events.update_setting('trip_ai', {'enabled': False, 'telegram': True})
        trip2 = self.add_trip('COMPLETED')
        self.events.poll_trips(NOW + 5000)
        self.assertEqual(len(self.ai.calls), 1)                          # switched off: no call at all
        self.assertIn('trip_ai', [s['kind'] for s in self.events.list_settings()['items']])
        item = next(s for s in self.events.list_settings()['items'] if s['kind'] == 'trip_ai')
        self.assertEqual(item['switches'], ['enabled', 'telegram'])
        self.assertTrue(trip2)

    def test_the_text_waits_for_late_data_while_the_numbers_go_out_at_once(self):
        waits = []
        self.events.ai_settle_s = 30
        self.events._stop.wait = lambda seconds: waits.append((seconds, list(self.ai.titled), len(self.sent()))) and False
        self.finish_a_trip()
        self.assertEqual(waits, [(30, [], 2)])  # started and finished already sent; nothing read by the assistant yet
        self.assertEqual(len(self.ai.calls), 1)

    def test_failures_and_a_missing_assistant_never_hurt_the_report(self):
        self.ai.result = RuntimeError('boom')
        self.finish_a_trip()
        self.assertTrue(any('concluso' in t for t in self.sent()))
        self.events.ai = None
        self.add_trip('COMPLETED')
        self.events.poll_trips(NOW + 6000)                               # no assistant configured: nothing to do
        off = FakeAssistant()
        off.enabled = False
        self.events.ai = off
        self.add_trip('COMPLETED')
        self.events.poll_trips(NOW + 7000)
        self.assertEqual(off.calls, [])


class WatchdogTest(Fixture):
    def setUp(self):
        super().setUp()
        self.events._started_ms = 0
        self.events.poll_trips(NOW - 10)  # baseline

    def add_device(self, last_seen):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                "INSERT OR REPLACE INTO devices(device_id,last_message_id,last_boot_id,last_sequence_number,last_seen_ms) VALUES('dev',1,'1',1,?)",
                (last_seen,))

    def texts(self, word):
        return [t for t in self.sent() if word in t]

    def test_esp_offline_alert_once_then_online(self):
        self.add_trip('IN_PROGRESS')
        self.add_device(NOW)
        self.events.check_esp(NOW + 100_000)
        self.assertEqual(self.texts('ESP offline'), [])  # 100 s < 2 min
        self.events.check_esp(NOW + 130_000)
        self.events.check_esp(NOW + 200_000)
        alerts = self.texts('ESP offline')
        self.assertEqual(len(alerts), 1)
        self.assertIn('Controlla', alerts[0])
        self.add_device(NOW + 250_000)
        self.events.check_esp(NOW + 260_000)
        self.events.check_esp(NOW + 270_000)
        self.assertEqual(len(self.texts('di nuovo online')), 1)

    def test_no_alert_when_trip_completed_unknown_or_too_old(self):
        self.add_device(NOW)
        self.events.check_esp(NOW + 300_000)  # device without trips
        trip = self.add_trip('COMPLETED')
        self.events.check_esp(NOW + 300_000)
        self.set_state(trip, 'IN_PROGRESS')
        self.events.check_esp(NOW + 7 * 3600_000)  # parked for hours
        self.assertEqual(self.texts('ESP offline'), [])

    def test_grace_after_restart_and_custom_threshold(self):
        self.add_trip('IN_PROGRESS')
        self.add_device(NOW)
        self.events._started_ms = NOW + 100_000
        self.events.check_esp(NOW + 130_000)
        self.assertEqual(self.texts('ESP offline'), [])
        self.events._started_ms = 0
        self.events.update_setting('esp_offline', {'params': {'silence_s': 600}})
        self.events.check_esp(NOW + 300_000)
        self.assertEqual(self.texts('ESP offline'), [])
        self.events.check_esp(NOW + 700_000)
        self.assertEqual(len(self.texts('ESP offline')), 1)

    def test_param_validation(self):
        for bad in ({'silence_s': 5}, {'silence_s': True}, {'silence_s': '120'}, {'grace_s': 10}):
            with self.assertRaises(ValueError):
                self.events.update_setting('esp_offline', {'params': bad})

    def test_mqtt_down_and_recovery(self):
        health = {'enabled': True, 'connected': False, 'subscribed': False, 'network_running': True, 'worker_alive': True}
        self.events.mqtt_health = lambda: health
        self.events.check_health(NOW)
        self.events.check_health(NOW + 30_000)
        self.assertEqual(self.sent(), [])
        self.events.check_health(NOW + 61_000)
        self.events.check_health(NOW + 90_000)
        self.assertEqual(len(self.texts('MQTT non funzionante')), 1)
        health.update(connected=True, subscribed=True)
        self.events.check_health(NOW + 100_000)
        self.events.check_health(NOW + 110_000)
        self.assertEqual(len(self.texts('MQTT ripristinato')), 1)
        self.events.mqtt_health = lambda: {'enabled': False}
        self.events.check_health(NOW + 200_000)  # MQTT disabled by configuration is not a failure

    def test_overload_by_queue_and_lag(self):
        health = {'enabled': True, 'connected': True, 'subscribed': True, 'network_running': True, 'worker_alive': True,
                  'queue_depth': 90, 'queue_capacity': 100, 'lag_ms': 0, 'lag_budget_ms': 5000}
        self.events.mqtt_health = lambda: health
        self.events.check_health(NOW)
        self.events.check_health(NOW + 31_000)
        self.assertEqual(len(self.texts('Backend sovraccarico')), 1)
        health.update(queue_depth=1)
        self.events.check_health(NOW + 40_000)
        self.assertEqual(len(self.texts('Backend tornato normale')), 1)
        health.update(lag_ms=9000)
        self.events.check_health(NOW + 50_000)
        self.events.check_health(NOW + 81_000)
        self.assertEqual(len(self.texts('Backend sovraccarico')), 2)


if __name__ == '__main__':
    unittest.main()

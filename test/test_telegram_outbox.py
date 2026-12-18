import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path

from backend.notify.notification_outbox import MAX_ATTEMPTS, MAX_PENDING, DeliveryOutbox
from backend.notify.notifications import NotificationService
from backend.core.storage import TelemetryStorage
from backend.notify.telegram import TelegramClient, TelegramConfig, TelegramError

TOKEN = '123:SECRET'
CONFIG = TelegramConfig(TOKEN, '42', 'https://pub.example', 'http://192.168.1.2:9000')


class FakeOpener:
    """Stands in for urlopen: records requests, replays queued results (dict body or Exception)."""

    def __init__(self, *results):
        self.results, self.requests = list(results), []

    def __call__(self, request, timeout=None):
        self.requests.append((request.full_url.split('/')[-1], json.loads(request.data)))
        result = self.results.pop(0) if self.results else {'ok': True, 'result': {'message_id': 7}}
        if isinstance(result, Exception):
            raise result
        return io.BytesIO(json.dumps(result).encode())


def http_error(code, description='', retry_after=0):
    body = {'ok': False, 'description': description}
    if retry_after:
        body['parameters'] = {'retry_after': retry_after}
    return urllib.error.HTTPError('https://api.telegram.org/x', code, 'err', {}, io.BytesIO(json.dumps(body).encode()))


class ConfigTest(unittest.TestCase):
    def test_disabled_without_token_or_chat(self):
        self.assertFalse(TelegramConfig.from_environment({}).enabled)
        self.assertFalse(TelegramConfig.from_environment({'WAVECAR_TELEGRAM_TOKEN': 'x'}).enabled)
        env = {'WAVECAR_TELEGRAM_TOKEN': ' t ', 'WAVECAR_TELEGRAM_CHAT_ID': '1', 'WAVECAR_PUBLIC_URL': 'https://a.b/'}
        config = TelegramConfig.from_environment(env)
        self.assertTrue(config.enabled)
        self.assertEqual(config.links('/trip?x=1'), ['Fuori casa: https://a.b/trip?x=1'])


class TopicTest(unittest.TestCase):
    TOPICS = TelegramConfig(TOKEN, '-1001', topics=(('release', 11), ('viaggi', 12), ('avvisi', 13)))

    def test_topics_are_parsed_and_invalid_entries_ignored(self):
        env = {'WAVECAR_TELEGRAM_TOKEN': 't', 'WAVECAR_TELEGRAM_CHAT_ID': '-1001',
               'WAVECAR_TELEGRAM_TOPICS': 'release:11, viaggi:12,avvisi:x,altro:5,:3'}
        self.assertEqual(TelegramConfig.from_environment(env).topics, (('release', 11), ('viaggi', 12)))
        self.assertEqual(TelegramConfig.from_environment({}).topics, ())

    def test_every_kind_has_a_topic_and_unknown_ones_go_to_alerts(self):
        thread = self.TOPICS.thread_for
        self.assertEqual([thread(k) for k in ('release', 'trip_finished', 'refuel_detected', 'week_summary')], [11, 12, 12, 12])
        self.assertEqual([thread(k) for k in ('esp_offline', 'mqtt_down', 'maintenance_due', 'rule', 'test', 'command', 'nuovo')], [13] * 7)
        self.assertIsNone(CONFIG.thread_for('release'))   # nessun topic configurato: come prima

    def test_the_outbox_sends_into_the_topic_of_the_kind(self):
        with tempfile.TemporaryDirectory() as directory:
            storage = TelemetryStorage(Path(directory) / 't.sqlite3')
            opener = FakeOpener()
            outbox = DeliveryOutbox(storage, TelegramClient(self.TOPICS, opener))
            for kind in ('release', 'mqtt_down'):
                outbox.enqueue(kind, 'x')
                outbox.process_next()
            self.assertEqual([body.get('message_thread_id') for _, body in opener.requests], [11, 13])
            storage.close()

    def test_a_deleted_topic_falls_back_to_the_main_conversation(self):
        opener = FakeOpener(http_error(400, 'Bad Request: message thread not found'), {'ok': True, 'result': {'message_id': 5}})
        self.assertEqual(TelegramClient(self.TOPICS, opener).send_message('x', thread=12), 5)
        self.assertEqual([body.get('message_thread_id') for _, body in opener.requests], [12, None])
        with self.assertRaises(TelegramError):   # un altro errore non si maschera
            TelegramClient(self.TOPICS, FakeOpener(http_error(400, 'chat not found'))).send_message('x', thread=12)


class ClientTest(unittest.TestCase):
    def test_send_edit_and_not_modified(self):
        opener = FakeOpener({'ok': True, 'result': {'message_id': 9}}, {'ok': True, 'result': True}, http_error(400, 'message is not modified'))
        client = TelegramClient(CONFIG, opener)
        self.assertEqual(client.send_message('ciao'), 9)
        client.edit_message(9, 'ciao 2')
        client.edit_message(9, 'ciao 2')  # unchanged text is not an error
        self.assertEqual([m for m, _ in opener.requests], ['sendMessage', 'editMessageText', 'editMessageText'])

    def test_errors_classified_and_token_never_leaks(self):
        client = TelegramClient(CONFIG, FakeOpener(http_error(401, f'bad {TOKEN}'), http_error(429, 'slow', 30),
                                                    urllib.error.URLError(f'no route {TOKEN}')))
        with self.assertRaises(TelegramError) as a:
            client.send_message('x')
        self.assertTrue(a.exception.permanent)
        self.assertNotIn(TOKEN, str(a.exception))
        with self.assertRaises(TelegramError) as b:
            client.send_message('x')
        self.assertFalse(b.exception.permanent)
        self.assertEqual(b.exception.retry_after, 30)
        with self.assertRaises(TelegramError) as c:
            client.send_message('x')
        self.assertFalse(c.exception.permanent)
        self.assertNotIn(TOKEN, str(c.exception))


class OutboxTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.now = 1_000_000
        self.opener = FakeOpener()
        self.outbox = DeliveryOutbox(self.storage, TelegramClient(CONFIG, self.opener), clock=lambda: self.now)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def test_disabled_channel_queues_nothing(self):
        outbox = DeliveryOutbox(self.storage, None)
        self.assertIsNone(outbox.enqueue('rule', 'x'))
        self.assertFalse(outbox.process_next())
        self.assertFalse(outbox.status()['enabled'])

    def test_send_then_edit_same_message(self):
        delivery = self.outbox.enqueue('trip_finished', 'v1')
        self.assertTrue(self.outbox.process_next())
        self.assertFalse(self.outbox.process_next())
        self.assertTrue(self.outbox.edit(delivery, 'v2'))
        self.assertTrue(self.outbox.process_next())
        self.assertEqual([m for m, _ in self.opener.requests], ['sendMessage', 'editMessageText'])
        self.assertEqual(self.opener.requests[1][1]['message_id'], 7)
        self.assertEqual(self.outbox.status()['sent'], 1)

    def test_buttons_are_sent_kept_on_edits_and_updatable(self):
        keyboard = [[{'text': 'A', 'callback_data': 'a'}]]
        delivery = self.outbox.enqueue('trip_finished', 'v1', keyboard)
        self.outbox.process_next()
        self.assertEqual(self.opener.requests[0][1]['reply_markup'], {'inline_keyboard': keyboard})
        self.outbox.edit(delivery, 'v2')
        self.outbox.process_next()
        self.assertEqual(self.opener.requests[1][1]['reply_markup'], {'inline_keyboard': keyboard})
        ticked = [[{'text': 'A ok', 'callback_data': 'a'}]]
        self.outbox.set_buttons(7, ticked)
        self.outbox.edit(delivery, 'v3')
        self.outbox.process_next()
        self.assertEqual(self.opener.requests[2][1]['reply_markup'], {'inline_keyboard': ticked})
        plain = self.outbox.enqueue('x', 'no keyboard')
        self.outbox.process_next()
        self.assertNotIn('reply_markup', self.opener.requests[3][1])
        self.assertIsNotNone(plain)

    def test_an_outbox_table_from_before_the_buttons_is_upgraded(self):
        with tempfile.TemporaryDirectory() as folder:
            storage = TelemetryStorage(Path(folder) / 'old.sqlite3')
            storage.connection.executescript(
                """CREATE TABLE notification_deliveries (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
                   notification_id INTEGER, text TEXT NOT NULL, sent_text TEXT, status TEXT NOT NULL,
                   attempts INTEGER NOT NULL DEFAULT 0, next_attempt_ms INTEGER NOT NULL DEFAULT 0, telegram_message_id INTEGER,
                   last_error TEXT, created_at_ms INTEGER NOT NULL, sent_at_ms INTEGER);""")
            outbox = DeliveryOutbox(storage, TelegramClient(CONFIG, FakeOpener()))
            self.assertIsNotNone(outbox.enqueue('x', 'hello', [[{'text': 'A', 'callback_data': 'a'}]]))
            storage.close()

    def test_transient_error_retries_with_backoff_then_succeeds(self):
        self.opener.results = [http_error(500)]
        self.outbox.enqueue('rule', 'x')
        self.assertTrue(self.outbox.process_next())
        self.assertFalse(self.outbox.process_next())  # waiting for the backoff
        self.now += 11_000
        self.assertTrue(self.outbox.process_next())
        status = self.outbox.status()
        self.assertEqual((status['sent'], status['pending']), (1, 0))

    def test_permanent_error_and_attempt_limit_give_up(self):
        self.opener.results = [http_error(403, 'bot was blocked')]
        self.outbox.enqueue('rule', 'a')
        self.outbox.process_next()
        self.assertEqual(self.outbox.status()['failed'], 1)
        self.assertIn('blocked', self.outbox.status()['last_error'])
        self.opener.results = [http_error(500)] * MAX_ATTEMPTS
        self.outbox.enqueue('rule', 'b')
        for _ in range(MAX_ATTEMPTS):
            self.now += 700_000
            self.outbox.process_next()
        self.assertEqual(self.outbox.status()['failed'], 2)

    def test_queue_is_bounded(self):
        for i in range(MAX_PENDING):
            self.assertIsNotNone(self.outbox.enqueue('rule', str(i)))
        self.assertIsNone(self.outbox.enqueue('rule', 'overflow'))
        self.assertEqual(self.outbox.status()['dropped'], 1)


class RuleFlagTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = NotificationService(self.storage)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def test_flag_defaults_off_and_is_validated(self):
        rule = self.service.create_rule({'metric': 'esp_temp_c', 'threshold': 80}, 1)
        self.assertIs(rule['telegram'], False)
        self.assertIs(self.service.update_rule(rule['id'], {'telegram': True})['telegram'], True)
        with self.assertRaises(ValueError):
            self.service.update_rule(rule['id'], {'telegram': 'yes'})

    def test_existing_database_gets_the_column(self):
        self.storage.connection.execute('ALTER TABLE notification_rules DROP COLUMN telegram')
        NotificationService(self.storage)
        self.assertIn('telegram', [r[1] for r in self.storage.connection.execute('PRAGMA table_info(notification_rules)')])


class RuleToTelegramTest(unittest.TestCase):
    def test_only_rules_with_the_flag_reach_the_outbox(self):
        from backend.ingest.service import IngestionService
        from test_notifications import v5  # noqa: PLC0415
        with tempfile.TemporaryDirectory() as directory:
            storage = TelemetryStorage(Path(directory) / 't.sqlite3')
            try:
                service = IngestionService(storage)
                opener = FakeOpener()
                service.outbox = DeliveryOutbox(storage, TelegramClient(CONFIG, opener))
                service.notifications.outbox = service.outbox
                service.notifications.create_rule({'metric': 'esp_temp_c', 'threshold': 70, 'name': 'solo app'}, 1)
                service.notifications.create_rule({'metric': 'esp_temp_c', 'threshold': 60, 'name': 'anche telegram',
                                                  'severity': 'critical', 'telegram': True}, 1)
                service.ingest_hex_details(v5(1, esp_temp_x10=720).SerializeToString().hex(), received_at_ms=1_000_000)
                self.assertEqual(service.notifications.list()['unread_count'], 2)
                self.assertTrue(service.outbox.process_next())
                self.assertFalse(service.outbox.process_next())
                self.assertEqual(len(opener.requests), 1)
                self.assertIn('anche telegram', opener.requests[0][1]['text'])
                self.assertIn('🚨', opener.requests[0][1]['text'])
            finally:
                storage.close()


if __name__ == '__main__':
    unittest.main()

import unittest

from backend.notify.system_events import style_buttons
from backend.notify.telegram import TelegramClient
from backend.notify.telegram_bot import HELP, TelegramBot, age_text
from test_system_events import NOW, Fixture
from test_telegram_outbox import CONFIG


class ScriptedClient(TelegramClient):
    """getUpdates replays queued batches; everything else keeps the real client behaviour."""

    def __init__(self, *batches):
        super().__init__(CONFIG)
        self.batches, self.calls = list(batches), []

    def get_updates(self, offset, wait_s=25):
        self.calls.append((offset, wait_s))
        return self.batches.pop(0) if self.batches else []


def update(update_id, text, chat='42'):
    return {'update_id': update_id, 'message': {'chat': {'id': int(chat)}, 'text': text}}


class BotTest(Fixture):
    def setUp(self):
        super().setUp()
        self.clock = NOW
        self.bot = TelegramBot(ScriptedClient(), CONFIG, self.events, self.outbox, clock=lambda: self.clock)

    def replies(self):
        return [t for t in self.sent()]

    def add_device(self, last_seen):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                "INSERT OR REPLACE INTO devices(device_id,last_message_id,last_boot_id,last_sequence_number,last_seen_ms) VALUES('dev',1,'1',1,?)",
                (last_seen,))

    def test_only_the_owner_chat_is_answered(self):
        self.assertTrue(self.bot.handle(update(1, '/aiuto')))
        self.assertFalse(self.bot.handle(update(2, '/aiuto', chat='999')))
        self.assertFalse(self.bot.handle(update(3, 'ciao')))  # plain text: ignored
        self.assertFalse(self.bot.handle({'update_id': 4}))
        self.assertEqual(self.replies(), [HELP])

    def test_unknown_command_and_bot_suffix(self):
        self.bot.handle(update(1, '/boh'))
        self.bot.handle(update(2, '/aiuto@wave_bot'))
        first, second = self.replies()
        self.assertTrue(first.startswith('Comando non riconosciuto'))
        self.assertEqual(second, HELP)

    def test_status_online_offline_mqtt_and_channel(self):
        self.events.mqtt_health = lambda: {'enabled': True, 'healthy': True, 'lag_ms': 12.4}
        self.add_device(NOW - 2000)
        self.add_trip('IN_PROGRESS')
        text = self.bot.status_text()
        self.assertIn('ESP dev: online (ultimo dato 2 s fa)', text)
        self.assertIn('Viaggio: in corso', text)
        self.assertIn('MQTT: ok (ritardo 12 ms)', text)
        self.assertIn('Telegram: 0 in coda, 0 falliti', text)
        self.add_device(NOW - 600_000)
        self.events.mqtt_health = lambda: {'enabled': True, 'healthy': False, 'connected': False}
        text = self.bot.status_text()
        self.assertIn('offline da 10 min', text)
        self.assertIn('MQTT: problemi (non connesso)', text)
        self.events.mqtt_health = None
        self.assertIn('MQTT: non attivo', self.bot.status_text())

    def test_last_trip(self):
        self.assertEqual(self.bot.last_trip_text(), 'Nessun viaggio registrato.')
        trip = self.add_trip('COMPLETED')
        text = self.bot.last_trip_text()
        self.assertIn(f'Viaggio {trip}', text)
        self.assertIn('Distanza: 12,3 km', text)
        self.assertIn(f'https://pub.example/next#/trips/{trip}', text)
        self.history.removed.add(trip)
        self.assertIn('non è disponibile', self.bot.last_trip_text())

    def test_polling_skips_stale_updates_then_keeps_the_offset(self):
        client = ScriptedClient([update(7, '/stato'), update(8, '/stato')],  # sent while the bot was off
                                [update(9, '/aiuto')], [])
        bot = TelegramBot(client, CONFIG, self.events, self.outbox)
        bot.poll_once()
        self.assertEqual(client.calls[0], (-1, 0))
        self.assertEqual(self.replies(), [HELP])  # only the update received after the first run
        self.assertEqual(self.events._state('telegram_update_offset'), '10')
        bot.poll_once()
        self.assertEqual(client.calls[-1][0], 10)

    # ---- rating buttons under the end-of-trip message ------------------------------------------------
    def tap(self, data, chat='42', message_id=7, callback_id='cb1'):
        query = {'id': callback_id, 'data': data, 'message': {'message_id': message_id, 'chat': {'id': int(chat)}}}
        return self.bot_real.handle({'update_id': 1, 'callback_query': query})

    def calls(self, method):
        return [body for name, body in self.opener.requests if name == method]

    def rated_setup(self):
        self.bot_real = TelegramBot(TelegramClient(CONFIG, self.opener), CONFIG, self.events, self.outbox)
        trip = self.add_trip('COMPLETED')
        self.history.notes[trip] = 'nota dell\'utente'
        delivery = self.outbox.enqueue('trip_finished', 'Viaggio concluso', style_buttons(trip))
        self.outbox.process_next()                                   # message_id 7
        return trip, delivery

    def test_a_tap_saves_the_style_keeps_the_note_and_ticks_the_button(self):
        trip, _ = self.rated_setup()
        self.assertTrue(self.tap(f'st:{trip}:s'))
        self.assertEqual((self.history.styles[trip], self.history.notes[trip]), ('sporty', 'nota dell\'utente'))
        self.assertEqual(self.calls('answerCallbackQuery')[-1], {'callback_query_id': 'cb1', 'text': 'Salvato: guida sportivo'})
        ticked = self.calls('editMessageReplyMarkup')[-1]['reply_markup']['inline_keyboard'][0]
        self.assertEqual([b['text'] for b in ticked], ['😌 Calmo', '🙂 Normale', '✅ Sportivo'])
        self.tap(f'st:{trip}:c')                                      # changing one's mind is allowed
        self.assertEqual(self.history.styles[trip], 'calm')

    def test_the_tick_survives_a_later_text_edit_of_the_message(self):
        trip, delivery = self.rated_setup()
        self.tap(f'st:{trip}:n')
        self.outbox.edit(delivery, 'Viaggio concluso\n\nAssistente')
        self.outbox.process_next()
        edit = self.calls('editMessageText')[-1]
        self.assertEqual(edit['reply_markup']['inline_keyboard'][0][1]['text'], '✅ Normale')

    def test_strangers_bad_data_and_unknown_trips_change_nothing(self):
        trip, _ = self.rated_setup()
        self.assertFalse(self.tap(f'st:{trip}:s', chat='999'))        # not the owner: no answer, no trace
        self.assertEqual((self.calls('answerCallbackQuery'), self.history.styles), ([], {}))
        self.tap('st:abc:s')
        self.tap(f'st:{trip}:x')
        self.tap('st:999999:s')
        self.history.removed.add(trip)
        self.tap(f'st:{trip}:s')
        self.assertEqual(self.history.styles, {})
        self.assertEqual([c['text'] for c in self.calls('answerCallbackQuery')],
                         ['Pulsante non valido.', 'Pulsante non valido.', 'Viaggio non trovato.', 'Viaggio non disponibile (unito o rimosso).'])

    def test_confirm_button_confirms_the_refuel_and_keeps_the_edit_link(self):
        self.bot_real = TelegramBot(TelegramClient(CONFIG, self.opener), CONFIG, self.events, self.outbox)
        item = {'id': 5, 'device_id': 'dev', 'status': 'auto'}
        updated = []

        class Refuels:
            def get(self, rid):
                return item if rid == 5 else None

            def update(self, rid, data):
                updated.append((rid, data))

            def edit_url(self, rid, device):
                return f'https://pub.example/costs?device={device}&refuel={rid}'
        self.bot_real.refuels = Refuels()
        self.assertTrue(self.tap('rf:5:ok'))
        self.assertEqual(updated, [(5, {'status': 'confirmed'})])
        self.assertEqual(self.calls('answerCallbackQuery')[-1]['text'], 'Rifornimento confermato')
        row = self.calls('editMessageReplyMarkup')[-1]['reply_markup']['inline_keyboard'][0]
        self.assertEqual([b['text'] for b in row], ['✅ Confermato', '✏️ Modifica'])
        self.assertFalse(self.tap('rf:5:ok', chat='999'))               # not the owner: nothing changes
        self.tap('rf:99:ok')
        item['status'] = 'dismissed'
        self.tap('rf:5:ok')
        self.assertEqual(len(updated), 1)
        self.assertEqual([c['text'] for c in self.calls('answerCallbackQuery')][-2:],
                         ['Rifornimento non trovato.', 'Rifornimento scartato dal sito: riattivalo da lì.'])

    def test_age_text(self):
        self.assertEqual([age_text(s * 1000) for s in (3, 120, 7200)], ['3 s', '2 min', '2 h 00 min'])


if __name__ == '__main__':
    unittest.main()

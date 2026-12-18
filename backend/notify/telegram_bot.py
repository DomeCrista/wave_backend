"""Telegram bot commands over long polling (WI-131, ADR-0106).

Only outbound HTTPS (`getUpdates`): no webhook, nothing to expose. Only messages from the configured
chat are answered; every other sender is ignored silently. Replies go through the outbox.
"""
import logging
import re
import threading
import time

from backend.costs.refuels import refuel_buttons
from backend.notify.system_events import STYLE_CODES, STYLE_TEXT, style_buttons, trip_report
from backend.notify.telegram import next_path
from backend.notify.telegram import TelegramError

log = logging.getLogger(__name__)

ONLINE_MS = 5000
HELP = ('Comandi:\n/stato — ESP, viaggio, MQTT e canale Telegram\n/ultimoviaggio — report dell\'ultimo viaggio\n'
        '/settimana — i viaggi della settimana in corso\n/chiedi <domanda> — chiedi ai tuoi dati (o scrivi la domanda e basta), '
        'per esempio «quanto ho speso di benzina a ottobre?»\n/aiuto — questo messaggio')
STATE_LABEL = {'COMPLETED': 'nessun viaggio in corso (l\'ultimo è concluso)'}


def now_ms():
    return time.time_ns() // 1_000_000


def age_text(ms):
    seconds = max(0, round(ms / 1000))
    if seconds < 90:
        return f'{seconds} s'
    return f'{round(seconds / 60)} min' if seconds < 5400 else f'{seconds // 3600} h {seconds % 3600 // 60:02d} min'


class TelegramBot:
    def __init__(self, client, config, events, outbox, clock=now_ms):
        self.client, self.config, self.events, self.outbox, self._clock = client, config, events, outbox, clock
        self.refuels = None   # RefuelService, set by the service
        self.questions = None  # DataQuestions (WI-139), set by the service; None = plain text is ignored
        self.default_device = None
        self.spawn = lambda fn, *args: threading.Thread(target=fn, args=args, name='telegram-ask', daemon=True).start()
        self._stop = threading.Event()
        self._thread = None

    @property
    def enabled(self):
        return self.client is not None and self.config.enabled

    # ---- commands ----------------------------------------------------------------
    def status_text(self):
        now = self._clock()
        storage = self.events.storage
        lines = ['📊 Stato WAVE']
        with storage._lock:
            devices = storage.connection.execute('SELECT device_id,last_seen_ms FROM devices ORDER BY last_seen_ms DESC').fetchall()
            states = {d['device_id']: (storage.connection.execute(
                'SELECT state FROM physical_trips WHERE device_id=? ORDER BY id DESC LIMIT 1', (d['device_id'],)).fetchone() or [None])[0]
                for d in devices}
        if not devices:
            lines.append('ESP: nessun dispositivo ha ancora inviato dati')
        for d in devices:
            age = now - d['last_seen_ms']
            lines.append(f'ESP {d["device_id"]}: ' + (f'online (ultimo dato {age_text(age)} fa)' if age <= ONLINE_MS
                                                      else f'offline da {age_text(age)}'))
            state = states[d['device_id']]
            lines.append('Viaggio: ' + ('nessuno registrato' if state is None else STATE_LABEL.get(state, 'in corso')))
        health = self.events.mqtt_health() if self.events.mqtt_health else None
        if not health or not health.get('enabled'):
            lines.append('MQTT: non attivo')
        elif health.get('healthy'):
            lines.append(f'MQTT: ok (ritardo {round(health.get("lag_ms", 0))} ms)')
        else:
            lines.append('MQTT: problemi' + ('' if health.get('connected') else ' (non connesso)'))
        channel = self.outbox.status()
        lines.append(f'Telegram: {channel["pending"]} in coda, {channel["failed"]} falliti')
        return '\n'.join(lines)

    def last_trip_text(self):
        storage = self.events.storage
        with storage._lock:
            row = storage.connection.execute('SELECT id,device_id FROM physical_trips ORDER BY id DESC LIMIT 1').fetchone()
        if row is None:
            return 'Nessun viaggio registrato.'
        try:
            detail = self.events.trip_history.detail(row['device_id'], row['id'])
            statistics = detail['statistics']
        except ValueError:
            return 'Il viaggio più recente non è disponibile (unito o rimosso).'
        lines = [f'🏁 {detail.get("display_name") or "Viaggio " + str(row["id"])}', *trip_report(statistics)]
        trophies = self.trophies_line(row['device_id'], row['id'])
        if trophies:
            lines.append(trophies)
        links = self.config.links(next_path(f'trips/{row["id"]}'))
        return '\n'.join([*lines, *(['Report completo:', *links] if links else [])])

    def trophies_line(self, device, trip_id):
        """«🏆 🥇 Maratona · 🥉 Fuori porta» for /ultimo; '' when the trip has none or the trophies are off."""
        achievements = getattr(self.events, 'achievements', None)
        if achievements is None:
            return ''
        try:
            from backend.trips.achievements import medals_line
            return medals_line(achievements.for_trip(device, trip_id))
        except Exception:  # noqa: BLE001 - the report must go out anyway
            log.warning('trophies of trip %s not available', trip_id, exc_info=True)
            return ''

    def reply_to(self, text):
        command = (text or '').strip().split(maxsplit=1)[0].split('@')[0].lower() if (text or '').strip() else ''
        if command in ('/stato', '/status'):
            return self.status_text()
        if command in ('/ultimoviaggio', '/ultimo'):
            return self.last_trip_text()
        if command in ('/settimana', '/week'):
            return self.events.week_text()
        if command in ('/aiuto', '/help', '/start'):
            return HELP
        return 'Comando non riconosciuto.\n' + HELP if command.startswith('/') else None

    # ---- «Chiedi ai tuoi dati» (WI-139) --------------------------------------------------------
    @staticmethod
    def question_of(text):
        """The question in a message: the text after /chiedi, or any plain text; None for other commands and empty messages."""
        text = (text or '').strip()
        if not text:
            return None
        if not text.startswith('/'):
            return text
        head, _, rest = text.partition(' ')
        return rest.strip() if head.split('@')[0].lower() in ('/chiedi', '/ask') else None

    def _answer_question(self, question):
        try:
            device = self.default_device() if self.default_device else None
            result = self.questions.ask(device, question) if device else None
            answer = 'Nessun dispositivo ha ancora inviato dati.' if result is None else result['answer']
            if result and result.get('model'):   # the model read the question; the numbers come from the database
                from backend.assistant.gemini import assistant_header
                answer = f'{assistant_header(result["model"])}\n{answer}'
        except ValueError:
            answer = 'La domanda deve essere tra 3 e 300 caratteri.'
        except Exception:  # noqa: BLE001 - the bot must stay up
            log.exception('telegram question failed')
            answer = 'Non sono riuscito a rispondere: riprova tra poco.'
        self.outbox.enqueue('command', answer)

    def handle_callback(self, query):
        """A tap on the rating buttons of an end-of-trip message: saves the user's style of that trip (same store as the site)."""
        message = query.get('message') or {}
        if str((message.get('chat') or {}).get('id')) != self.config.chat_id:
            return False  # not the owner
        refuel = re.fullmatch(r'rf:([0-9]{1,18}):ok', query.get('data') or '')
        if refuel:
            return self._confirm_refuel(query, message, int(refuel[1]))
        match = re.fullmatch(r'st:([0-9]{1,18}):([cns])', query.get('data') or '')
        answer = 'Pulsante non valido.'
        if match:
            trip_id, style = int(match[1]), STYLE_CODES[match[2]]
            history, storage = self.events.trip_history, self.events.storage
            with storage._lock:
                row = storage.connection.execute('SELECT device_id FROM physical_trips WHERE id=?', (trip_id,)).fetchone()
            answer = 'Viaggio non trovato.'
            if row is not None:
                try:
                    with storage.reader() as c:
                        note = history.style(c, row['device_id'], trip_id)['note']  # rating must not wipe the user's note
                    history.set_style(row['device_id'], trip_id, {'style': style, 'note': note})
                    answer = f'Salvato: guida {STYLE_TEXT[style].lower()}'
                    buttons = style_buttons(trip_id, style)
                    if message.get('message_id') is not None:
                        self.outbox.set_buttons(message['message_id'], buttons)
                        self.client.edit_buttons(message['message_id'], buttons)
                except ValueError:
                    answer = 'Viaggio non disponibile (unito o rimosso).'
                except TelegramError as exc:  # the rating is saved; only the tick on the button is missing
                    log.warning('telegram buttons not updated: %s', exc)
        try:
            self.client.answer_callback(query.get('id'), answer)
        except TelegramError as exc:
            log.warning('telegram callback not answered: %s', exc)
        return True

    def _confirm_refuel(self, query, message, refuel_id):
        """The Conferma button of a refuel message: same store as the site (`status` = confirmed)."""
        answer = 'Rifornimento non trovato.'
        item = self.refuels.get(refuel_id) if self.refuels else None
        if item is not None and item['status'] == 'dismissed':
            answer = 'Rifornimento scartato dal sito: riattivalo da lì.'
        elif item is not None:
            self.refuels.update(refuel_id, {'status': 'confirmed'})
            answer = 'Rifornimento confermato'
            buttons = refuel_buttons(refuel_id, self.refuels.edit_url(refuel_id, item['device_id']), confirmed=True)
            try:
                if message.get('message_id') is not None:
                    self.outbox.set_buttons(message['message_id'], buttons)
                    self.client.edit_buttons(message['message_id'], buttons)
            except TelegramError as exc:  # confirmed anyway; only the tick on the button is missing
                log.warning('telegram buttons not updated: %s', exc)
        try:
            self.client.answer_callback(query.get('id'), answer)
        except TelegramError as exc:
            log.warning('telegram callback not answered: %s', exc)
        return True

    def handle(self, update):
        if update.get('callback_query'):
            return self.handle_callback(update['callback_query'])
        message = update.get('message') or {}
        if str((message.get('chat') or {}).get('id')) != self.config.chat_id:
            return False  # not the owner: no answer, no trace of the content
        question = self.question_of(message.get('text'))
        if question is not None and self.questions is not None:
            if not self.questions.enabled:
                self.outbox.enqueue('command', "L'assistente è spento: manca la chiave di Gemini.")
            elif not question:
                self.outbox.enqueue('command', 'Scrivi la domanda dopo /chiedi, per esempio: /chiedi quanti km ho fatto questa settimana?')
            else:
                self.spawn(self._answer_question, question)   # a model call can take seconds: the polling must not wait for it
            return True
        answer = self.reply_to(message.get('text'))
        if answer:
            self.outbox.enqueue('command', answer)
        return answer is not None

    # ---- polling -----------------------------------------------------------------
    def poll_once(self, wait_s=25):
        offset = self.events._state('telegram_update_offset')
        if offset is None:
            # First run: whatever was typed while the bot was off is stale, skip it.
            stale = self.client.get_updates(-1, 0)
            offset = stale[-1]['update_id'] + 1 if stale else 0
            self.events._set_state('telegram_update_offset', offset)
        for update in self.client.get_updates(int(offset), wait_s):
            offset = update['update_id'] + 1
            self.events._set_state('telegram_update_offset', offset)
            try:
                self.handle(update)
            except Exception:  # noqa: BLE001 - one bad command must not stop the bot
                log.exception('telegram command failed')

    def _work(self):
        delay = 0
        while not self._stop.is_set():
            try:
                self.poll_once()
                delay = 0
            except TelegramError as exc:
                delay = min(max(delay * 2, 5), 300 if exc.permanent else 60)
                log.warning('telegram polling failed (%s), retrying in %d s', exc, delay)
            except Exception:  # noqa: BLE001
                delay = 60
                log.exception('telegram polling error')
            if delay:
                self._stop.wait(delay)

    def start(self):
        if self.enabled and self._thread is None:
            self._thread = threading.Thread(target=self._work, name='telegram-bot', daemon=True)
            self._thread.start()

    def close(self):
        self._stop.set()  # a getUpdates in flight ends within its timeout; the thread is a daemon

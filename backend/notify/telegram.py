"""Telegram Bot API client (WI-131, ADR-0106). Outbound HTTPS only, stdlib only, optional.

The token and the chat id come from the environment and never reach logs, errors or the API.
"""
import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass

API = 'https://api.telegram.org'
MAX_TEXT = 4096


# Argomenti del supergruppo (ADR-0135): tipo di messaggio dell'outbox -> nome del topic. Ciò che non è elencato va in `avvisi`.
TOPICS = ('release', 'viaggi', 'avvisi')
DEFAULT_TOPIC = 'avvisi'
TOPIC_OF_KIND = {'release': 'release',
                 'trip_started': 'viaggi', 'parking_saved': 'viaggi', 'trip_finished': 'viaggi', 'trip_ai': 'viaggi',
                 'geofence_enter': 'viaggi', 'geofence_exit': 'viaggi', 'week_summary': 'viaggi', 'week_ai': 'viaggi', 'refuel_detected': 'viaggi'}


def parse_topics(text):
    """`release:12,viaggi:13,avvisi:14` -> ((nome, id), ...); le voci non valide si ignorano."""
    items = []
    for part in (text or '').split(','):
        name, _, number = part.strip().partition(':')
        if name in TOPICS and number.strip().isdigit():
            items.append((name, int(number)))
    return tuple(items)


def next_path(route):
    """Path of a page of the Next interface (ADR-0131), e.g. `trips/12`: what the links of the messages open."""
    return f'/next#/{route}'


class TelegramError(Exception):
    """`permanent` errors (bad token, blocked chat, malformed message) are not retried."""

    def __init__(self, message, permanent=False, retry_after=0):
        super().__init__(message)
        self.permanent = permanent
        self.retry_after = retry_after


@dataclass(frozen=True)
class TelegramConfig:
    token: str = ''
    chat_id: str = ''
    public_url: str = ''
    lan_url: str = ''
    topics: tuple = ()   # ((nome, id del topic), ...) di un supergruppo con i Topic attivi (WAVECAR_TELEGRAM_TOPICS)

    @property
    def enabled(self):
        return bool(self.token and self.chat_id)

    def thread_for(self, kind):
        """Id del topic in cui va il messaggio di quel tipo; None = conversazione principale (chat privata o topic non configurato)."""
        return dict(self.topics).get(TOPIC_OF_KIND.get(kind, DEFAULT_TOPIC))

    @classmethod
    def from_environment(cls, env=None):
        env = os.environ if env is None else env
        get = lambda name: (env.get(name) or '').strip()  # noqa: E731
        return cls(get('WAVECAR_TELEGRAM_TOKEN'), get('WAVECAR_TELEGRAM_CHAT_ID'),
                   get('WAVECAR_PUBLIC_URL').rstrip('/'), get('WAVECAR_LAN_URL').rstrip('/'),
                   parse_topics(get('WAVECAR_TELEGRAM_TOPICS')))

    def link(self, path):
        """One URL for an inline button (the public one: reachable from the phone anywhere), else the LAN one, else None."""
        base = self.public_url or self.lan_url
        return f'{base}{path}' if base else None

    def links(self, path):
        """Public and LAN links to a GUI path, as text lines (empty when the base URL is not set)."""
        lines = []
        if self.public_url:
            lines.append(f'Fuori casa: {self.public_url}{path}')
        if self.lan_url:
            lines.append(f'A casa: {self.lan_url}{path}')
        return lines


class TelegramClient:
    def __init__(self, config, opener=None):
        self.config = config
        self._open = opener or urllib.request.urlopen

    def _scrub(self, text):
        return str(text).replace(self.config.token, '***') if self.config.token else str(text)

    def _call(self, method, payload, timeout=15):
        request = urllib.request.Request(
            f'{API}/bot{self.config.token}/{method}', data=json.dumps(payload).encode(),
            headers={'Content-Type': 'application/json'}, method='POST')
        try:
            with self._open(request, timeout=timeout) as response:
                body = json.loads(response.read())
        except urllib.error.HTTPError as exc:
            try:
                detail = json.loads(exc.read())
            except (ValueError, OSError):
                detail = {}
            retry = int((detail.get('parameters') or {}).get('retry_after') or 0)
            description = self._scrub(detail.get('description') or '')
            # 429 and 5xx are transient; any other 4xx will fail the same way again.
            raise TelegramError(f'HTTP {exc.code} {description}'.strip(),
                                permanent=400 <= exc.code < 500 and exc.code != 429, retry_after=retry) from None
        except (urllib.error.URLError, OSError, ValueError) as exc:
            raise TelegramError(f'{type(exc).__name__}: {self._scrub(getattr(exc, "reason", exc))}') from None
        if not body.get('ok'):
            raise TelegramError(self._scrub(body.get('description') or 'telegram refused the request'), permanent=True)
        return body.get('result')

    @staticmethod
    def _keyboard(buttons):
        return {'reply_markup': {'inline_keyboard': buttons}} if buttons else {}

    def send_message(self, text, buttons=None, thread=None):
        payload = {'chat_id': self.config.chat_id, 'text': text[:MAX_TEXT], 'disable_web_page_preview': True, **self._keyboard(buttons)}
        try:
            result = self._call('sendMessage', {**payload, **({'message_thread_id': thread} if thread else {})})
        except TelegramError as exc:
            if not thread or 'thread not found' not in str(exc).lower():
                raise
            result = self._call('sendMessage', payload)   # topic cancellato: meglio nella conversazione principale che perso
        return int(result['message_id'])

    def edit_message(self, message_id, text, buttons=None):
        """A text edit without `buttons` would remove the keyboard of the message: callers pass the current ones."""
        try:
            self._call('editMessageText', {'chat_id': self.config.chat_id, 'message_id': message_id,
                                           'text': text[:MAX_TEXT], 'disable_web_page_preview': True, **self._keyboard(buttons)})
        except TelegramError as exc:
            if 'not modified' not in str(exc):  # same text again: nothing to do
                raise

    def edit_buttons(self, message_id, buttons):
        try:
            self._call('editMessageReplyMarkup', {'chat_id': self.config.chat_id, 'message_id': message_id,
                                                  'reply_markup': {'inline_keyboard': buttons}})
        except TelegramError as exc:
            if 'not modified' not in str(exc):
                raise

    def answer_callback(self, callback_id, text):
        self._call('answerCallbackQuery', {'callback_query_id': callback_id, 'text': text[:200]})

    def get_updates(self, offset, wait_s=25):
        return self._call('getUpdates', {'offset': offset, 'timeout': wait_s, 'allowed_updates': ['message', 'callback_query']},
                          timeout=wait_s + 10) or []

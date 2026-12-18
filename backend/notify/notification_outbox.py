"""Outbox of messages for external channels, drained by a dedicated thread (WI-131, ADR-0106).

Notifications are queued here and sent off the ingest path: a slow or unreachable Telegram can
never block telemetry. Bounded queue, bounded retries with backoff, bounded history.
"""
import json
import logging
import threading
import time

from backend.notify.telegram import TelegramError

log = logging.getLogger(__name__)

MAX_PENDING = 200
MAX_ROWS = 500
MAX_ATTEMPTS = 8
MIN_SEND_INTERVAL_S = 1.1  # Telegram allows about one message per second to the same chat

SCHEMA = """
CREATE TABLE IF NOT EXISTS notification_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    notification_id INTEGER,
    text TEXT NOT NULL,
    sent_text TEXT,
    buttons TEXT,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_ms INTEGER NOT NULL DEFAULT 0,
    telegram_message_id INTEGER,
    last_error TEXT,
    created_at_ms INTEGER NOT NULL,
    sent_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_deliveries_pending ON notification_deliveries(status, next_attempt_ms);
"""


def now_ms():
    return time.time_ns() // 1_000_000


class DeliveryOutbox:
    def __init__(self, storage, client=None, clock=now_ms):
        self.storage, self.client, self._clock = storage, client, clock
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread = None
        self.dropped = 0
        with storage._lock:
            ready = storage.connection.execute(
                "SELECT 1 FROM sqlite_master WHERE name='notification_deliveries'").fetchone()
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)
        with storage._lock, storage.connection:  # additive migration: inline keyboard of a message (ADR-0110)
            if 'buttons' not in {r[1] for r in storage.connection.execute('PRAGMA table_info(notification_deliveries)')}:
                storage.connection.execute('ALTER TABLE notification_deliveries ADD COLUMN buttons TEXT')

    @property
    def enabled(self):
        return self.client is not None and self.client.config.enabled

    # ---- queue ----------------------------------------------------------------
    def enqueue(self, kind, text, buttons=None):
        """Queue a message (with an optional inline keyboard); returns the delivery id, or None when the channel is off or full."""
        if not self.enabled:
            return None
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            if c.execute("SELECT COUNT(*) FROM notification_deliveries WHERE status='pending'").fetchone()[0] >= MAX_PENDING:
                self.dropped += 1
                log.warning('telegram outbox full: message dropped (%s)', kind)
                return None
            delivery_id = c.execute(
                "INSERT INTO notification_deliveries(kind,text,buttons,status,created_at_ms) VALUES(?,?,?,'pending',?)",
                (kind, text, json.dumps(buttons) if buttons else None, self._clock())).lastrowid
            c.execute('DELETE FROM notification_deliveries WHERE id <= (SELECT MAX(id) FROM notification_deliveries) - ?',
                      (MAX_ROWS,))
        self._wake.set()
        return delivery_id

    def edit(self, delivery_id, text):
        """Replace the text of an already queued/sent message; a sent one is edited on Telegram, not duplicated."""
        if not self.enabled or delivery_id is None:
            return False
        with self.storage._lock, self.storage.connection:
            cursor = self.storage.connection.execute(
                "UPDATE notification_deliveries SET text=?,status='pending',attempts=0,next_attempt_ms=0 "
                "WHERE id=? AND status IN ('pending','sent')", (text, delivery_id))
        if cursor.rowcount:
            self._wake.set()
        return cursor.rowcount > 0

    def set_buttons(self, message_id, buttons):
        """Remember the keyboard a sent message now shows, so later text edits (the assistant's text) keep it."""
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE notification_deliveries SET buttons=? WHERE telegram_message_id=?',
                                            (json.dumps(buttons), message_id))

    def text_of(self, delivery_id):
        if delivery_id is None:
            return None
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT text FROM notification_deliveries WHERE id=?', (delivery_id,)).fetchone()
        return row['text'] if row else None

    def status(self):
        with self.storage._lock:
            counts = {r[0]: r[1] for r in self.storage.connection.execute(
                'SELECT status, COUNT(*) FROM notification_deliveries GROUP BY status')}
            last_ok = self.storage.connection.execute('SELECT MAX(sent_at_ms) FROM notification_deliveries').fetchone()[0]
            last_err = self.storage.connection.execute(
                "SELECT last_error FROM notification_deliveries WHERE last_error IS NOT NULL ORDER BY id DESC LIMIT 1").fetchone()
        return {'enabled': self.enabled, 'pending': counts.get('pending', 0), 'sent': counts.get('sent', 0),
                'failed': counts.get('failed', 0), 'dropped': self.dropped, 'last_sent_ms': last_ok,
                'last_error': last_err[0] if last_err else None,
                'public_link': bool(self.enabled and self.client.config.public_url),
                'lan_link': bool(self.enabled and self.client.config.lan_url)}

    # ---- sender ---------------------------------------------------------------
    def process_next(self):
        """Send one due message. Returns True when a message was attempted."""
        if not self.enabled:
            return False
        with self.storage._lock:
            row = self.storage.connection.execute(
                "SELECT * FROM notification_deliveries WHERE status='pending' AND next_attempt_ms<=? ORDER BY id LIMIT 1",
                (self._clock(),)).fetchone()
        if row is None:
            return False
        extra = {'buttons': json.loads(row['buttons'])} if row['buttons'] else {}  # plain calls keep the old signature
        try:
            if row['telegram_message_id'] is None:
                thread = self.client.config.thread_for(row['kind'])
                message_id = self.client.send_message(row['text'], **extra, **({'thread': thread} if thread else {}))
            else:
                message_id = row['telegram_message_id']
                self.client.edit_message(message_id, row['text'], **extra)
        except TelegramError as exc:
            self._failed(row, exc)
            return True
        with self.storage._lock, self.storage.connection:
            # A concurrent edit() leaves a newer text pending: keep it pending.
            self.storage.connection.execute(
                """UPDATE notification_deliveries SET telegram_message_id=?, sent_text=?, sent_at_ms=?, last_error=NULL,
                   status=CASE WHEN text=? THEN 'sent' ELSE 'pending' END WHERE id=?""",
                (message_id, row['text'], self._clock(), row['text'], row['id']))
        return True

    def _failed(self, row, exc):
        attempts = row['attempts'] + 1
        final = exc.permanent or attempts >= MAX_ATTEMPTS
        delay_s = max(exc.retry_after, min(5 * 2 ** attempts, 600))
        log.warning('telegram delivery %s failed (%s, attempt %d)%s', row['id'], exc, attempts, ' - giving up' if final else '')
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                'UPDATE notification_deliveries SET attempts=?, status=?, next_attempt_ms=?, last_error=? WHERE id=?',
                (attempts, 'failed' if final else 'pending', self._clock() + delay_s * 1000, str(exc)[:200], row['id']))

    def _work(self):
        while not self._stop.is_set():
            try:
                busy = self.process_next()
            except Exception:  # noqa: BLE001 - the sender must outlive any single failure
                log.exception('telegram sender error')
                busy = False
            if busy:
                self._stop.wait(MIN_SEND_INTERVAL_S)
            else:
                self._wake.wait(5)
                self._wake.clear()

    def start(self):
        if self.enabled and self._thread is None:
            self._thread = threading.Thread(target=self._work, name='telegram-sender', daemon=True)
            self._thread.start()

    def close(self):
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(5)

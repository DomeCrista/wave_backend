"""HTTP routes for notification rules and the notification feed (`/api/notifications...`)."""
import re
import time


def _now_ms():
    return time.time_ns() // 1_000_000


class NotificationRoutes:
    PREFIX = '/api/notifications'

    def __init__(self, service):
        self.service = service

    def matches(self, path):
        return path == self.PREFIX or path.startswith(self.PREFIX + '/')

    @staticmethod
    def _int(query, name, default):
        values = query.get(name)
        if not values:
            return default
        try:
            return int(values[0])
        except ValueError as exc:
            raise ValueError(f'{name} must be an integer') from exc

    def get(self, path, query):
        n = self.service.notifications
        if path == self.PREFIX:
            return 200, n.list(self._int(query, 'limit', 50), self._int(query, 'after_id', None),
                               (query.get('unread') or ['0'])[0] == '1')
        if path == self.PREFIX + '/metrics':
            return 200, n.catalog()
        if path == self.PREFIX + '/rules':
            return 200, n.list_rules()
        if path == self.PREFIX + '/system':
            return 200, self.service.system_events.list_settings()
        if path == self.PREFIX + '/channel':
            return 200, self.service.outbox.status()
        if path == self.PREFIX + '/push':
            return 200, self.service.push.status()
        return 404, {'error': 'not_found'}

    def post(self, path, data):
        n = self.service.notifications
        if path == self.PREFIX + '/rules':
            return 201, {'item': n.create_rule(data, _now_ms())}
        if path == self.PREFIX + '/read':
            return 200, n.mark_read(data, _now_ms())
        if path == self.PREFIX + '/channel/test':
            if not self.service.outbox.enabled:
                return 409, {'error': 'channel_disabled'}
            return 202, {'delivery_id': self.service.outbox.enqueue('test', '✅ WAVE: messaggio di prova, il canale Telegram funziona.')}
        push = self.service.push
        if path == self.PREFIX + '/push/subscriptions':
            if not push.enabled:
                return 409, {'error': 'push_unavailable'}
            return 201, {'item': push.subscribe(data)}
        if path == self.PREFIX + '/push/test':
            only = data.get('id') if isinstance(data, dict) else None
            if only is not None and (isinstance(only, bool) or not isinstance(only, int)):
                raise ValueError('id must be an integer')
            queued = push.send('Prova WAVE', 'Le notifiche sul telefono funzionano.', '/app#altro', 'test', 'info', only, route='notifications/canali')
            return (202, {'queued': queued}) if queued else (409, {'error': 'no_subscriptions'})
        return 404, {'error': 'not_found'}

    def patch(self, path, data):
        system = re.fullmatch(re.escape(self.PREFIX) + r'/system/([a-z_]{1,32})', path)
        if system:
            item = self.service.system_events.update_setting(system[1], data)
            return (200, {'item': item}) if item else (404, {'error': 'unknown_event'})
        match = re.fullmatch(re.escape(self.PREFIX) + r'/rules/([0-9]{1,18})', path)
        if not match:
            return 404, {'error': 'not_found'}
        item = self.service.notifications.update_rule(int(match[1]), data)
        return (200, {'item': item}) if item else (404, {'error': 'rule_not_found'})

    def delete(self, path):
        sub = re.fullmatch(re.escape(self.PREFIX) + r'/push/subscriptions/([0-9]{1,18})', path)
        if sub:
            return (200, {'status': 'deleted'}) if self.service.push.unsubscribe(int(sub[1])) else (404, {'error': 'subscription_not_found'})
        match = re.fullmatch(re.escape(self.PREFIX) + r'/rules/([0-9]{1,18})', path)
        if not match:
            return 404, {'error': 'not_found'}
        return (200, {'status': 'deleted'}) if self.service.notifications.delete_rule(int(match[1])) \
            else (404, {'error': 'rule_not_found'})

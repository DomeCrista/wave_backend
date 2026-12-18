"""Read-only HTTP routes for the state of the system (`/api/system...`, ADR-0123)."""


class SystemRoutes:
    PREFIX = '/api/system'

    def __init__(self, service):
        self.service = service

    def matches(self, path):
        return path.startswith(self.PREFIX + '/')

    def get(self, path, query):
        monitor = getattr(self.service, 'system_monitor', None)
        if monitor is None:
            return 404, {'error': 'system_monitor_unavailable'}
        if path == self.PREFIX + '/status':
            return 200, monitor.status()
        if path == self.PREFIX + '/history':
            return 200, monitor.history((query.get('range') or ['24h'])[0])
        return 404, {'error': 'not_found'}

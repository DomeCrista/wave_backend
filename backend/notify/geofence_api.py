"""Rotte delle zone (`/api/geofences...`, WI-150)."""
import re


class GeofenceRoutes:
    PREFIX = '/api/geofences'

    def __init__(self, service):
        self.service = service

    def matches(self, path):
        return path == self.PREFIX or path.startswith(self.PREFIX + '/')

    def _id(self, path):
        match = re.fullmatch(re.escape(self.PREFIX) + r'/([0-9]{1,18})', path)
        return int(match[1]) if match else None

    def get(self, path, query):
        if path != self.PREFIX:
            return 404, {'error': 'not_found'}
        values = query.get('limit') or ['30']
        if not values[0].isdigit():
            raise ValueError('limit must be an integer')
        return 200, self.service.geofences.list((query.get('device') or [None])[0], int(values[0]))

    def post(self, path, data):
        if path != self.PREFIX:
            return 404, {'error': 'not_found'}
        return 201, {'item': self.service.geofences.create(data)}

    def patch(self, path, data):
        zone_id = self._id(path)
        item = self.service.geofences.update(zone_id, data) if zone_id is not None else None
        return (200, {'item': item}) if item else (404, {'error': 'zone_not_found'})

    def delete(self, path):
        zone_id = self._id(path)
        done = zone_id is not None and self.service.geofences.delete(zone_id)
        return (200, {'status': 'deleted'}) if done else (404, {'error': 'zone_not_found'})

"""Rotta della spia motore e dei guasti (`GET /api/engine-health`, WI-165): stato attuale e cronologia, solo lettura."""


class EngineHealthRoutes:
    PREFIX = '/api/engine-health'

    def __init__(self, service):
        self.service = service

    def matches(self, path):
        return path == self.PREFIX

    def get(self, path, query):
        values = query.get('limit') or ['30']
        if not values[0].isdigit():
            raise ValueError('limit must be an integer')
        return 200, self.service.engine_health.list((query.get('device') or [None])[0], int(values[0]))

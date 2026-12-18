"""Rotte delle coppe (`/api/achievements...`, WI-161, ADR-0147)."""
import re
from urllib.parse import unquote

from backend.trips.achievements import metric_list

BACKFILL = 3   # riassunti costruiti al massimo per richiesta, come Percorsi e Punti critici: il server non si ferma mai


class AchievementRoutes:
    PREFIX = '/api/achievements'

    def __init__(self, service):
        self.service = service

    def matches(self, path):
        return path == self.PREFIX or path.startswith(self.PREFIX + '/')

    def _rule_id(self, path):
        match = re.fullmatch(re.escape(self.PREFIX) + r'/rules/([0-9]{1,18})', path)
        return int(match[1]) if match else None

    def _device(self, raw):
        device = unquote(raw) if raw else self.service.costs.default_device()   # il sito senza selettore usa il primo dispositivo
        return device if device and self.service.digests.known_device(device) else None

    def get(self, path, query):
        achievements = self.service.achievements
        if path == self.PREFIX + '/rules':
            return 200, {'rules': achievements.rules(), 'metrics': metric_list()}
        match = re.fullmatch(re.escape(self.PREFIX) + r'(?:/devices/([^/]{1,64}))?', path)
        if match:
            device = self._device(match[1])
            if device is None:
                return 404, {'error': 'unknown_device'}
            missing = self.service.digests.ensure(device, BACKFILL)
            return 200, {**achievements.overview(device, missing), 'rules': achievements.rules(), 'metrics': metric_list()}
        match = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/trips/([0-9]{1,18})', path)
        if match:
            device = self._device(match[1])
            if device is None:
                return 404, {'error': 'unknown_device'}
            return 200, {'trip_id': int(match[2]), 'items': achievements.for_trip(device, int(match[2]))}
        return 404, {'error': 'not_found'}

    def post(self, path, data):
        if path != self.PREFIX + '/rules':
            return 404, {'error': 'not_found'}
        return 201, {'rule': self.service.achievements.create(data)}

    def patch(self, path, data):
        rule_id = self._rule_id(path)
        rule = self.service.achievements.update(rule_id, data) if rule_id is not None else None
        return (200, {'rule': rule}) if rule else (404, {'error': 'rule_not_found'})

    def delete(self, path):
        rule_id = self._rule_id(path)
        done = rule_id is not None and self.service.achievements.delete(rule_id)
        return (200, {'status': 'deleted'}) if done else (404, {'error': 'rule_not_found'})

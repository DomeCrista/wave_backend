import json
import threading
import tempfile
import unittest
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend.web.api import make_handler
from backend.costs.cost_service import CostService
from backend.ingest.service import IngestionService
from backend.costs.maintenance import (AttachmentsDisabled, MAX_ATTACHMENT_BYTES, MaintenanceService, PRESETS, add_months, evaluate,
                                 parse_date_ms, parse_settings)
from backend.costs.maintenance_api import MaintenanceRoutes
from backend.core.storage import TelemetryStorage

PDF = b'%PDF-1.4 fattura'
JPEG = b'\xff\xd8\xff\xe0' + b'0' * 20
PNG = b'\x89PNG\r\n\x1a\n' + b'0' * 20


def ms(day, month=11, year=2026, hour=12):
    return int(datetime(year, month, day, hour, tzinfo=timezone.utc).timestamp() * 1000)


class StubDigests:
    def __init__(self, items=()):
        self.items = list(items)

    def ensure(self, device, limit=5):
        return 0

    def digests(self, device):
        return self.items

    def known_device(self, device):
        return device == 'dev'


def item(**kw):
    base = dict(enabled=True, interval_km=None, interval_months=None, from_registration=False, first_months=None)
    return {**base, **kw}


class EvaluateTest(unittest.TestCase):
    NOW = ms(12)

    def test_km_axis_levels(self):
        it = item(interval_km=15000)
        ok = evaluate(it, {'km': 30000, 'ms': None}, 35000, self.NOW, None, 1000, 30)
        self.assertEqual((ok['level'], ok['remaining_km'], ok['due_km']), ('ok', 10000, 45000))
        soon = evaluate(it, {'km': 30000, 'ms': None}, 44200, self.NOW, None, 1000, 30)
        self.assertEqual(soon['level'], 'soon')
        over = evaluate(it, {'km': 30000, 'ms': None}, 45001, self.NOW, None, 1000, 30)
        self.assertEqual(over['level'], 'overdue')

    def test_time_axis_and_whichever_comes_first(self):
        it = item(interval_km=20000, interval_months=12)
        last = {'km': 40000, 'ms': ms(1, 1)}
        result = evaluate(it, last, 41000, self.NOW, None, 1000, 30)   # ~10 months elapsed, 19 000 km left
        self.assertEqual(result['basis'], 'time')
        self.assertEqual(result['level'], 'soon' if result['remaining_days'] <= 30 else 'ok')
        late = evaluate(it, last, 41000, ms(5, 2, 2027), None, 1000, 30)
        self.assertEqual(late['level'], 'overdue')

    def test_unknown_without_baseline_and_disabled(self):
        self.assertEqual(evaluate(item(interval_km=10000), {'km': None, 'ms': None}, 40000, self.NOW, None, 1000, 30)['level'], 'unknown')
        self.assertEqual(evaluate(item(interval_km=10000, enabled=False), {'km': 1, 'ms': None}, 40000, self.NOW, None, 1000, 30)['level'],
                         'disabled')

    def test_odometer_missing_ignores_the_km_axis(self):
        result = evaluate(item(interval_km=10000, interval_months=12), {'km': 1000, 'ms': ms(1, 6)}, None, self.NOW, None, 1000, 30)
        self.assertIn('odometer_missing', result['notes'])
        self.assertIsNone(result['remaining_km'])
        self.assertEqual(result['level'], 'ok')

    def test_registration_date_gives_first_due(self):
        it = item(interval_months=24, first_months=48, from_registration=True)
        none = evaluate(it, {'km': None, 'ms': None}, 40000, self.NOW, None, 1000, 30)
        self.assertEqual(none['level'], 'unknown')
        self.assertIn('registration_missing', none['notes'])
        reg = evaluate(it, {'km': None, 'ms': None}, 40000, self.NOW, None, 1000, 30, registration_ms=ms(1, 3, 2023))
        self.assertEqual(reg['due_ms'], add_months(ms(1, 3, 2023), 48))
        self.assertEqual(reg['level'], 'ok')

    def test_forecast_uses_daily_usage(self):
        result = evaluate(item(interval_km=10000), {'km': 40000, 'ms': None}, 45000, self.NOW, 50, 1000, 30)
        self.assertEqual(result['forecast_ms'], self.NOW + 100 * 86400_000)

    def test_add_months_clamps_the_day(self):
        self.assertEqual(add_months(ms(31, 1), 1), ms(28, 2))
        self.assertEqual(add_months(ms(15, 11), 3), ms(15, 2, 2027))


class SettingsTest(unittest.TestCase):
    def test_validation(self):
        self.assertEqual(parse_settings({'warn_km': 500})['warn_km'], 500)
        self.assertEqual(parse_settings({'registration_date': '2023-03-01'})['registration_date'], '2023-03-01')
        for bad in ({'warn_km': -1}, {'warn_days': True}, {'registration_date': '01/03/2023'}, {'registration_date': '1900-01-01'},
                    {'odometer_manual': {'km': 'x', 'at_ms': 1}}, {'notify': 'si'}, {'x': 1}, []):
            with self.assertRaises(ValueError, msg=str(bad)):
                parse_settings(bad)

    def test_presets_have_unique_codes_and_an_interval(self):
        codes = [p['code'] for p in PRESETS]
        self.assertEqual(len(codes), len(set(codes)))
        for p in PRESETS:
            if p.get('enabled', True):
                self.assertTrue(p.get('interval_km') or p.get('interval_months'), p['code'])
        for p in PRESETS:
            for child in p.get('children', []):
                self.assertIn(child, codes)
        self.assertIn('tyres_front', codes)
        self.assertIn('tyres_rear', codes)


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.addCleanup(self.storage.close)
        self.now = ms(12)
        with self.storage._lock, self.storage.connection as c:
            c.execute("INSERT INTO messages(id,device_id,boot_id,trip_number,sequence_number,uptime_ms,firmware_version,dbc_sha256,raw_payload,"
                      "received_at_ms) VALUES(1,'dev','b',0,0,0,'f','d',x'00',?)", (ms(11),))
            c.execute('INSERT INTO devices VALUES(?,?,?,?,?)', ('dev', 1, 'b', 0, 1))
        self.digests = StubDigests([{'trip_id': 1, 'start_ms': ms(2), 'distance_km': 90.0, 'duration_min': 60, 'fuel': {'liters': None, 'l_per_100km': None}},
                                 {'trip_id': 2, 'start_ms': ms(9), 'distance_km': 30.0, 'duration_min': 30, 'fuel': {'liters': None, 'l_per_100km': None}}])
        self.attachments = Path(self.dir.name) / 'attachments'
        self.service = MaintenanceService(self.storage, self.digests, self.attachments, clock=lambda: self.now)

    def add_odometer(self, km, message_id=1):
        with self.storage._lock, self.storage.connection as c:
            c.execute("INSERT OR IGNORE INTO dbc_signal_definitions(can_id,signal_name,unit) VALUES(1362,'P015_Com_lTotDst','km')")
            definition = c.execute("SELECT id FROM dbc_signal_definitions WHERE signal_name='P015_Com_lTotDst'").fetchone()[0]
            c.execute('INSERT INTO dbc_samples(message_id,definition_id,value,quality,age_ms) VALUES(?,?,?,1,0)', (message_id, definition, km))
        self.service._odo_cache.clear()

    def by_code(self, code, status=None):
        status = status or self.service.status('dev')
        return next(i for i in status['items'] if i['code'] == code)


class StatusTest(Base):
    def test_items_are_seeded_once_with_unknown_baselines(self):
        first = self.service.status('dev')
        self.assertEqual(len(first['items']), len(PRESETS))
        self.assertEqual(len(self.service.status('dev')['items']), len(PRESETS))
        self.assertEqual(self.by_code('oil', first)['level'], 'unknown')
        self.assertEqual(self.by_code('gearbox_oil', first)['level'], 'disabled')
        self.assertTrue(first['attachments_enabled'])

    def test_odometer_prefers_can_then_manual_plus_trips(self):
        self.assertIsNone(self.service.odometer('dev')['km'])
        self.service.update_settings({'odometer_manual': {'km': 40000, 'at_ms': ms(5)}})
        manual = self.service.odometer('dev')
        self.assertEqual((manual['source'], manual['km']), ('manual', 40030.0))     # + the trip of day 9 only
        self.add_odometer(40123)
        can = self.service.odometer('dev')
        self.assertEqual((can['source'], can['km']), ('can', 40123.0))

    def test_belt_starts_from_zero_km_and_inspection_needs_the_registration(self):
        self.add_odometer(40000)
        status = self.service.status('dev')
        belt = self.by_code('timing_belt', status)
        self.assertEqual((belt['remaining_km'], belt['due_km']), (60000, 100000))
        self.assertEqual(self.by_code('inspection', status)['level'], 'unknown')
        self.service.update_settings({'registration_date': '2023-03-01'})
        status = self.service.status('dev')
        self.assertEqual(self.by_code('inspection', status)['due_ms'], add_months(parse_date_ms('2023-03-01'), 48))
        self.assertEqual(self.by_code('timing_belt', status)['due_ms'], add_months(parse_date_ms('2023-03-01'), 72))

    def test_usage_rate_and_forecast(self):
        self.add_odometer(40000)
        status = self.service.status('dev')
        self.assertGreater(status['km_per_day'], 0)
        oil = self.service.create_log('dev', {'item_id': self.by_code('oil', status)['id'], 'date': '2026-11-12'})
        self.assertEqual(oil['km'], 40000)       # registered today: the odometer is the reading
        later = self.by_code('oil')
        self.assertEqual((later['level'], later['due_km']), ('ok', 55000))
        self.assertIsNotNone(later['forecast_ms'])


class LogTest(Base):
    def test_service_resets_children_and_counts_the_cost_once(self):
        self.add_odometer(40000)
        parent = self.by_code('service')
        entry = self.service.create_log('dev', {'item_id': parent['id'], 'date': '2026-11-10', 'km': 39800, 'cost': 180.5, 'note': 'Officina X'})
        self.assertEqual(entry['cost'], 180.5)
        logs = self.service.list_logs('dev')
        self.assertEqual(len(logs), 3)                                             # parent + oil + cabin filter
        self.assertEqual(sum(e['cost'] or 0 for e in logs), 180.5)
        self.assertEqual(self.by_code('oil')['last']['km'], 39800)
        self.assertEqual(self.by_code('cabin_filter')['level'], 'ok')
        solo = self.service.create_log('dev', {'item_id': parent['id'], 'date': '2026-11-11', 'km': 39900, 'include_children': False})
        self.assertEqual(len([e for e in self.service.list_logs('dev') if e['group_id'] == solo['id']]), 0)

    def test_void_and_restore_the_whole_group(self):
        self.add_odometer(40000)
        entry = self.service.create_log('dev', {'item_id': self.by_code('service')['id'], 'date': '2026-11-10', 'km': 39800, 'cost': 100})
        self.service.void_log(entry['id'])
        self.assertEqual(self.service.list_logs('dev'), [])
        self.assertEqual(len(self.service.list_logs('dev', include_voided=True)), 3)
        self.assertEqual(self.by_code('oil')['level'], 'unknown')
        self.service.void_log(entry['id'], voided=False)
        self.assertEqual(len(self.service.list_logs('dev')), 3)
        self.assertEqual(self.by_code('oil')['level'], 'ok')

    def test_expense_without_item_and_validation(self):
        entry = self.service.create_log('dev', {'title': 'Lavaggio', 'cost': 12, 'date': '2026-11-01'})
        self.assertEqual((entry['kind'], entry['item_id']), ('expense', None))
        for bad in ({'title': 'x', 'cost': -1}, {'title': 'x', 'cost': 'tanto'}, {'item_id': 9999}, {'title': ''}, {'title': 'x', 'date': '2030-01-01'},
                    {'title': 'x', 'kind': 'boh'}, {'title': 'x', 'extra': 1}, {'title': 'x', 'km': -5}, []):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.service.create_log('dev', bad)
        edited = self.service.update_log(entry['id'], {'cost': 15.25, 'note': 'Self'})
        self.assertEqual((edited['cost'], edited['note']), (15.25, 'Self'))
        self.assertIsNone(self.service.update_log(9999, {'cost': 1}))

    def test_custom_item_and_edit(self):
        created = self.service.create_item('dev', {'name': 'Tergicristalli', 'interval_months': 12, 'baseline_date': '2026-06-01'})
        self.assertIsNone(created['code'])
        self.assertEqual(self.service.item(created['id'])['name'], 'Tergicristalli')
        status = self.service.status('dev')
        mine = next(i for i in status['items'] if i['id'] == created['id'])
        self.assertEqual(mine['level'], 'ok')
        changed = self.service.update_item(created['id'], {'interval_months': 6, 'enabled': False})
        self.assertEqual((changed['interval_months'], changed['enabled']), (6, False))
        with self.assertRaises(ValueError):
            self.service.create_item('dev', {'name': 'Senza intervallo'})
        with self.assertRaises(ValueError):
            self.service.update_item(created['id'], {'interval_km': 0})
        self.assertIsNone(self.service.update_item(9999, {'name': 'x'}))


class AttachmentTest(Base):
    def setUp(self):
        super().setUp()
        self.log = self.service.create_log('dev', {'title': 'Tagliando', 'cost': 50, 'date': '2026-11-01'})

    def test_store_read_and_void(self):
        stored = self.service.add_attachment(self.log['id'], 'fattura 12/11.pdf', PDF)
        self.assertEqual((stored['mime'], stored['size']), ('application/pdf', len(PDF)))
        self.assertNotIn('/', stored['filename'])
        meta, body = self.service.attachment(stored['id'])
        self.assertEqual(body, PDF)
        self.assertEqual(self.service.log_entry(self.log['id'])['attachments'][0]['id'], stored['id'])
        self.assertTrue(self.service.void_attachment(stored['id']))
        self.assertIsNone(self.service.attachment(stored['id']))
        self.assertEqual(self.service.log_entry(self.log['id'])['attachments'], [])
        self.assertFalse(self.service.void_attachment(stored['id']))

    def test_identical_files_share_one_copy_on_disk(self):
        self.service.add_attachment(self.log['id'], 'a.jpg', JPEG)
        self.service.add_attachment(self.log['id'], 'b.jpg', JPEG)
        self.assertEqual(len(list(self.attachments.glob('*.jpg'))), 1)

    def test_content_is_checked_not_the_name(self):
        for bad in (b'<html><script>alert(1)</script>', b'MZ\x90\x00', b'', b'GIF89a....'):
            with self.assertRaises(ValueError):
                self.service.add_attachment(self.log['id'], 'foto.jpg', bad)
        self.assertEqual(self.service.add_attachment(self.log['id'], 'finta.pdf', PNG)['mime'], 'image/png')

    def test_limits(self):
        with self.assertRaises(ValueError):
            self.service.add_attachment(self.log['id'], 'grande.pdf', b'%PDF-' + b'0' * MAX_ATTACHMENT_BYTES)
        for n in range(12):
            self.service.add_attachment(self.log['id'], f'{n}.png', PNG + bytes([n]))
        with self.assertRaises(ValueError):
            self.service.add_attachment(self.log['id'], 'tredicesimo.png', PNG + b'x')
        self.assertIsNone(self.service.add_attachment(9999, 'x.pdf', PDF))

    def test_disabled_without_directory_and_tampered_names(self):
        off = MaintenanceService(self.storage, self.digests, None, clock=lambda: self.now)
        with self.assertRaises(AttachmentsDisabled):
            off.add_attachment(self.log['id'], 'x.pdf', PDF)
        stored = self.service.add_attachment(self.log['id'], 'a.pdf', PDF)
        with self.storage._lock, self.storage.connection as c:
            c.execute("UPDATE maintenance_attachments SET stored_name='../../etc/passwd' WHERE id=?", (stored['id'],))
        self.assertIsNone(self.service.attachment(stored['id']))


class CostsAndNotificationsTest(Base):
    def test_cost_summary_by_period_and_item(self):
        self.service.create_log('dev', {'title': 'Tagliando', 'cost': 200, 'date': '2026-11-03'})
        self.service.create_log('dev', {'title': 'Bollo', 'cost': 180, 'date': '2026-10-15'})
        self.service.create_log('dev', {'title': 'Lavaggio', 'date': '2026-11-05'})
        result = self.service.cost_summary('dev', ms(1, 10), ms(12), 'month', lambda m: datetime.fromtimestamp(m / 1000))
        self.assertEqual((result['total'], result['count'], result['without_cost']), (380.0, 2, 1))
        self.assertEqual([p['cost'] for p in result['series']], [180.0, 200.0])
        self.assertEqual(result['by_item'][0]['title'], 'Tagliando')
        with self.assertRaises(ValueError):
            self.service.cost_summary('dev', 0, 1, 'decade', datetime.fromtimestamp)

    def test_costs_page_carries_the_maintenance_section(self):
        costs = CostService(self.storage, self.digests, type('R', (), {'settings': lambda s: {}, 'list': lambda s, d: []})(),
                            type('P', (), {'status': lambda s: {'importing': False}})(), clock=lambda: self.now, maintenance=self.service)
        self.service.create_log('dev', {'title': 'Olio', 'cost': 90, 'date': '2026-11-02'})
        self.assertEqual(costs.summary('dev', ms(1), ms(12), 'day')['maintenance']['total'], 90.0)

    def test_notifies_once_per_item_and_due_date(self):
        sent = []

        class Events:
            config = type('C', (), {'links': lambda s, p: []})()
            seen = set()

            def emit(self, kind, key, message, device, now, title=None, buttons=None):
                if key not in self.seen:
                    self.seen.add(key)
                    sent.append((key, title, message))

            def _seen(self, kind, key):
                return key in self.seen

        self.service.events = Events()
        self.add_odometer(40000)
        oil = self.by_code('oil')
        self.service.create_log('dev', {'item_id': oil['id'], 'date': '2026-11-01', 'km': 25200})   # due at 40 200: soon
        first = self.service.check('dev')
        self.assertEqual(first, 1)
        self.assertEqual(self.service.check('dev'), 0)                                              # no repeat
        self.assertIn('Olio motore', sent[0][1])
        self.service.update_settings({'notify': False})
        self.assertEqual(self.service.check('dev'), 0)


class RoutesTest(Base):
    def setUp(self):
        super().setUp()
        costs = type('C', (), {'default_device': lambda s: 'dev'})()
        self.routes = MaintenanceRoutes(type('S', (), {'maintenance': self.service, 'costs': costs, 'digests': self.digests})())

    def test_status_log_and_unknown_device(self):
        status, body = self.routes.get('/api/maintenance/status', {})
        self.assertEqual(status, 200)
        self.assertEqual(len(body['items']), len(PRESETS))
        self.assertEqual(self.routes.get('/api/maintenance/status', {'device': ['altro']})[0], 404)
        status, body = self.routes.post('/api/maintenance/log', {'title': 'Spesa', 'cost': 10, 'date': '2026-11-02'}, {})
        self.assertEqual(status, 201)
        log_id = body['item']['id']
        self.assertEqual(len(self.routes.get('/api/maintenance/log', {})[1]['items']), 1)
        self.assertEqual(self.routes.patch(f'/api/maintenance/log/{log_id}', {'cost': 11})[1]['item']['cost'], 11)
        self.assertEqual(self.routes.post(f'/api/maintenance/log/{log_id}/void', {})[0], 200)
        self.assertEqual(self.routes.get('/api/maintenance/log', {})[1]['items'], [])
        self.assertEqual(self.routes.get('/api/maintenance/log', {'voided': ['1']})[1]['items'][0]['status'], 'voided')
        self.assertEqual(self.routes.post('/api/maintenance/log/999/void', {})[0], 404)
        self.assertEqual(self.routes.upload_target(f'/api/maintenance/log/{log_id}/attachments'), log_id)
        self.assertIsNone(self.routes.upload_target('/api/maintenance/log/x/attachments'))
        self.assertEqual(self.routes.attachment_id('/api/maintenance/attachments/7'), 7)

    def test_settings_and_items(self):
        self.assertEqual(self.routes.post('/api/maintenance/settings', {'warn_km': 800})[1]['settings']['warn_km'], 800)
        with self.assertRaises(ValueError):
            self.routes.post('/api/maintenance/settings', {'warn_km': 'molti'})
        status, body = self.routes.post('/api/maintenance/items', {'name': 'Spazzole', 'interval_months': 12}, {})
        self.assertEqual(status, 201)
        self.assertEqual(self.routes.patch(f"/api/maintenance/items/{body['item']['id']}", {'name': 'Spazzole tergi'})[1]['item']['name'],
                         'Spazzole tergi')
        self.assertEqual(self.routes.patch('/api/maintenance/items/9999', {})[0], 404)
        self.assertEqual(self.routes.get('/api/maintenance/altro', {})[0], 404)
        json.dumps(self.routes.get('/api/maintenance/status', {})[1])


class HttpTest(Base):
    def test_log_upload_download_and_void_over_http(self):
        service = IngestionService(self.storage)
        service.digests = self.digests
        service.maintenance = MaintenanceService(self.storage, self.digests, self.attachments, clock=lambda: self.now)
        service.costs.default_device = lambda: 'dev'
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(service, require_login=False))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'

        def call(path, data=None, method=None, raw=None, headers=None):
            body = raw if raw is not None else (None if data is None else json.dumps(data).encode())
            request = Request(base + path, data=body, method=method or ('POST' if body is not None else 'GET'),
                              headers=headers or {'Content-Type': 'application/json'})
            with urlopen(request) as response:
                return response.status, response.headers, response.read()
        try:
            status, _, body = call('/api/maintenance/log', {'title': 'Tagliando', 'cost': 120, 'date': '2026-11-02'})
            log_id = json.loads(body)['item']['id']
            status, _, body = call(f'/api/maintenance/log/{log_id}/attachments?name=fattura%20n.1.pdf', raw=PDF,
                                   headers={'Content-Type': 'application/octet-stream'})
            attachment = json.loads(body)['item']
            self.assertEqual((status, attachment['mime']), (201, 'application/pdf'))
            status, headers, body = call(f"/api/maintenance/attachments/{attachment['id']}")
            self.assertEqual((status, body, headers['Content-Type']), (200, PDF, 'application/pdf'))
            self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
            self.assertNotIn('Content-Security-Policy', headers)       # the PDF viewer needs plugins
            image = json.loads(call(f'/api/maintenance/log/{log_id}/attachments?name=foto.png', raw=PNG, headers={'Content-Type': 'image/png'})[2])['item']
            self.assertIn('sandbox', call(f"/api/maintenance/attachments/{image['id']}")[1]['Content-Security-Policy'])
            with self.assertRaises(HTTPError) as caught:
                call(f'/api/maintenance/log/{log_id}/attachments?name=x.pdf', raw=b'<script>1</script>', headers={'Content-Type': 'text/html'})
            self.assertEqual(caught.exception.code, 400)
            with self.assertRaises(HTTPError) as caught:
                call('/api/maintenance/attachments/999')
            self.assertEqual(caught.exception.code, 404)
            self.assertEqual(call(f"/api/maintenance/attachments/{attachment['id']}/void", {})[0], 200)
            with self.assertRaises(HTTPError) as caught:
                call(f"/api/maintenance/attachments/{attachment['id']}")
            self.assertEqual(caught.exception.code, 404)
            self.assertGreater(json.loads(call('/api/maintenance/status')[2])['counts']['unknown'], 0)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()

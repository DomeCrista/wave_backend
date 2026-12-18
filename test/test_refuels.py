import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from backend.costs.cost_api import CostRoutes
from backend.costs.cost_service import CostService
from backend.costs.fuel_prices import FuelPrices, parse_prices, parse_stations, rome_to_utc_ms
from backend.costs.refuels import RefuelService, Tracker, parse_settings
from backend.core.storage import TelemetryStorage

STATIONS = """---
Estrazione del 2026-11-11
idImpianto|Gestore|Bandiera|Tipo Impianto|Nome Impianto|Indirizzo|Comune|Provincia|Latitudine|Longitudine
100|Rossi Srl|Eni|Stradale|ENI VIA ROMA|Via Roma 1|Torino|TO|41.10000|12.80000
200|Bianchi|Q8|Stradale|Q8 CENTRO|Via Napoli 5|Torino|TO|41.10050|12.80050
300|Verdi|Ip|Stradale|IP LONTANO|Via Milano 9|Milano|MI|45.46000|9.19000
400|Neri|Tamoil|Stradale|SENZA GPS|Via X|Torino|TO|0|0
"""
PRICES = """---
Estrazione del 2026-11-11
idImpianto|descCarburante|prezzo|isSelf|dtComu
100|Benzina|2.349|0|09/11/2026 20:00:07
100|Benzina|1.999|1|09/11/2026 20:00:06
100|Gasolio|1.899|1|09/11/2026 20:00:09
200|Benzina|1.959|1|10/11/2026 08:00:00
300|Benzina|1.899|1|10/11/2026 08:00:00
400|Benzina|1.5|1|10/11/2026 08:00:00
100|Benzina|9.999|1|10/11/2026 08:00:00
100|Metano|abc|1|10/11/2026 08:00:00
"""


def ms(day, hour=10, minute=0, month=11):
    return int(datetime(2026, month, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)


def sample(i, boot, trip, uptime, value, at=None):
    return {'id': i, 'boot': boot, 'trip': trip, 'uptime': uptime, 'ms': at or 1000 + i, 'value': value}


class SettingsTest(unittest.TestCase):
    def test_defaults_updates_and_limits(self):
        self.assertEqual(parse_settings({})['threshold_l'], 4.0)
        self.assertEqual(parse_settings({'threshold_l': 6, 'radius_m': 200.0})['radius_m'], 200)
        for bad in ({'threshold_l': 0.2}, {'threshold_l': True}, {'radius_m': 5000}, {'fuel': 'idrogeno'}, {'self_service': 1}, {'x': 1}, []):
            with self.assertRaises(ValueError, msg=str(bad)):
                parse_settings(bad)


class TrackerTest(unittest.TestCase):
    def run_cycles(self, cycles, threshold=4.0, settle=1000):
        tracker, events, i = Tracker(), [], 0
        for boot, readings in cycles:
            for uptime, value in readings:
                i += 1
                events += tracker.feed(sample(i, boot, 0, uptime, value), threshold, settle, lambda *_: 0)
        events += tracker._close(threshold)
        return events

    def test_rise_across_the_ignition_cycle_is_a_refuel(self):
        events = self.run_cycles([('a', [(1000, 10.0), (2000, 10.5), (3000, 10.0)]),
                                  ('b', [(400, 10.0), (1500, 33.0), (2500, 33.5), (3500, 33.0), (4500, 33.0)])])
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]['before'], 10.0)
        self.assertEqual(events[0]['after'], 33.0)
        self.assertEqual(events[0]['litres'], 23.0)

    def test_unsettled_first_reading_is_ignored(self):
        # the very first value after the restart (400 ms) is stale: it would hide the refuel
        events = self.run_cycles([('a', [(1000, 10.0), (2000, 10.0)]), ('b', [(400, 10.0), (1500, 30.0), (2500, 30.0), (3500, 30.0)])])
        self.assertEqual(len(events), 1)

    def test_float_noise_is_not_a_refuel(self):
        events = self.run_cycles([('a', [(1000, 20.0), (2000, 19.5), (3000, 18.5)]), ('b', [(1500, 20.0), (2500, 19.5), (3500, 20.5)])])
        self.assertEqual(events, [])   # 18.5 -> 20.0 is +1.5 L: below the 4 L threshold

    def test_threshold_is_configurable(self):
        cycles = [('a', [(1000, 20.0), (2000, 20.0)]), ('b', [(1500, 23.0), (2500, 23.0), (3500, 23.0)])]
        self.assertEqual(self.run_cycles(cycles), [])
        self.assertEqual(len(self.run_cycles(cycles, threshold=2.5)), 1)

    def test_short_cycle_is_evaluated_when_it_ends(self):
        events = self.run_cycles([('a', [(1000, 10.0)]), ('b', [(1500, 40.0)]), ('c', [(1500, 39.5), (2500, 39.5), (3500, 39.5)])])
        self.assertEqual(len(events), 1)   # b has a single settled reading
        self.assertEqual(events[0]['key'], ['b', 0])

    def feed_one_cycle(self, levels, threshold=4.0):
        tracker, events = Tracker(), []
        for i, value in enumerate(levels, 1):
            events += tracker.feed(sample(i, 'a', 0, 1000 * i, value), threshold, 1000, lambda *_: 0)
        return events + tracker._close(threshold)

    def test_refuel_with_ignition_on_is_found_inside_the_cycle(self):
        # 11.5 L for a while, a climb with the float swinging, then 44 L (the real case of 2026-11-09)
        climb = [11.5] * 40 + [11.5, 14.0, 20.0, 18.5, 27.0, 30.5, 33.0, 36.0] * 8 + [44.0, 41.0, 43.5, 44.0] * 20
        events = self.feed_one_cycle([11.5] * 100 + climb)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]['before'], 11.5)
        self.assertGreater(events[0]['litres'], 25)
        self.assertEqual(events[0]['key'], ['a', 0])

    def test_float_swing_while_driving_is_not_a_refuel(self):
        swing = [40.0, 44.0, 41.0, 37.5, 39.0, 41.5, 43.0, 40.0, 38.5, 42.0] * 30
        self.assertEqual(self.feed_one_cycle(swing), [])

    def test_refuel_still_rising_when_the_cycle_ends_counts(self):
        events = self.feed_one_cycle([10.0] * 90 + [20.0] * 30 + [24.0] * 5)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]['before'], 10.0)

    def test_state_survives_a_restart(self):
        first = Tracker()
        for i, v in enumerate((10.0, 10.0, 10.0), 1):
            first.feed(sample(i, 'a', 0, 1000 * i, v), 4.0, 1000, lambda *_: 0)
        second = Tracker(first.to_state())
        events = []
        for i, v in enumerate((30.0, 30.0, 30.0), 10):
            events += second.feed(sample(i, 'b', 0, 1000 * i, v), 4.0, 1000, lambda *_: 0)
        self.assertEqual(len(events), 1)


class MimitTest(unittest.TestCase):
    def test_summer_and_winter_time_to_utc(self):
        self.assertEqual(rome_to_utc_ms('09/11/2026 20:00:00'), ms(9, 19))
        self.assertEqual(rome_to_utc_ms('15/07/2026 20:00:00'), ms(15, 18, month=7))

    def test_parsers_drop_bad_rows(self):
        stations = parse_stations(STATIONS)
        self.assertEqual(set(stations), {'100', '200', '300'})   # 400 has no coordinates in Italy
        prices = parse_prices(PRICES)
        self.assertEqual(len(prices), 6)   # 9.999 and "abc" are out
        self.assertIn(('100', 'benzina', 1, 1.999, ms(9, 19) + 6000), prices)
        with self.assertRaises(ValueError):
            parse_stations('nothing here')


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.addCleanup(self.storage.close)
        self.now = ms(11, 12)
        self.prices = FuelPrices(self.storage, fetch=lambda name: STATIONS if 'anagrafica' in name else PRICES, clock=lambda: self.now)
        self.refuels = RefuelService(self.storage, self.prices, clock=lambda: self.now)


class PricesTest(Base):
    def test_import_is_idempotent_and_lookup_finds_the_nearest_station(self):
        self.assertEqual(self.prices.import_now(), {'stations': 3, 'prices': 5, 'new_prices': 5})
        self.assertEqual(self.prices.import_now()['new_prices'], 0)       # nothing changed: nothing stored
        self.assertEqual(self.prices.status()['stations'], 3)
        found = self.prices.candidates(41.10002, 12.80002, 'benzina', True, ms(11), 150)
        self.assertEqual([c['station_id'] for c in found], ['100', '200'])   # nearest first; the one in Milan is out of range
        self.assertEqual(found[0]['price_eur_l'], 1.999)                       # self price, not the served 2.349
        self.assertEqual(self.prices.candidates(41.10002, 12.80002, 'benzina', False, ms(11), 150)[0]['price_eur_l'], 2.349)
        self.assertEqual(self.prices.candidates(41.10002, 12.80002, 'gasolio', True, ms(11), 150)[0]['station_id'], '100')

    def test_price_is_the_one_valid_at_that_moment(self):
        self.prices.import_now()
        later = PRICES + '100|Benzina|2.099|1|11/11/2026 07:00:00\n'
        self.prices.fetch = lambda name: STATIONS if 'anagrafica' in name else later
        self.prices.import_now()
        before = self.prices.candidates(41.1, 12.8, 'benzina', True, ms(10, 12), 50)[0]
        after = self.prices.candidates(41.1, 12.8, 'benzina', True, ms(11, 12), 50)[0]
        self.assertEqual((before['price_eur_l'], after['price_eur_l']), (1.999, 2.099))

    def test_failed_download_is_remembered_and_keeps_old_data(self):
        self.prices.import_now()

        def broken(name):
            raise OSError('offline')
        self.prices.fetch = broken
        with self.assertRaises(OSError):
            self.prices.import_now()
        status = self.prices.status()
        self.assertIn('offline', status['last_error'])
        self.assertEqual(status['stations'], 3)

    def test_due_once_a_day(self):
        self.assertTrue(self.prices.due(self.now))
        self.prices.import_now()
        self.assertFalse(self.prices.due(self.now))
        self.assertTrue(self.prices.due(self.now + 86400_000))


class ScanTest(Base):
    """Messages written like the ingest does: the scan reads them from the database."""

    def add(self, c, mid, boot, trip, seq, uptime, at, litres, definition, quality=1):
        c.execute("""INSERT INTO messages(id,device_id,boot_id,trip_number,sequence_number,uptime_ms,firmware_version,dbc_sha256,raw_payload,
                     received_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?)""", (mid, 'dev', boot, trip, seq, uptime, 'f', 'd', b'x', at))
        c.execute('INSERT INTO dbc_samples VALUES(?,?,?,?,?)', (mid, definition, litres, quality, 10))

    def fill(self, levels_by_boot, gps=None):
        with self.storage._lock, self.storage.connection as c:
            c.execute("INSERT INTO dbc_signal_definitions(can_id,signal_name,unit) VALUES(1554,'INFO_NIV_CARB','L')")
            definition = c.execute('SELECT id FROM dbc_signal_definitions').fetchone()[0]
            mid = 0
            for n, (boot, levels) in enumerate(levels_by_boot):
                for k, litres in enumerate(levels):
                    mid += 1
                    self.add(c, mid, boot, 0, k, 400 + 1000 * k, ms(11, 8 + n, k), litres, definition)
                    if gps:
                        c.execute('INSERT INTO driving_trip_observations(message_id,device_id,boot_id,legacy_trip_number,acquired_us,latitude,longitude)'
                                  ' VALUES(?,?,?,?,?,?,?)', (mid, 'dev', boot, 0, str(mid), gps[0], gps[1]))
        return definition

    def test_refuel_is_found_priced_and_not_found_twice(self):
        self.prices.import_now()
        self.fill([('b1', [12, 12, 12, 12]), ('b2', [12, 38, 38, 38.5, 38, 38])], gps=(41.10002, 12.80002))
        self.assertEqual(self.refuels.scan(), 1)
        self.assertEqual(self.refuels.scan(), 0)   # the cursor is at the end
        item = self.refuels.list('dev')[0]
        self.assertEqual((item['litres'], item['level_before_l'], item['level_after_l']), (26.0, 12.0, 38.0))
        self.assertEqual((item['station_id'], item['price_eur_l'], item['price_source']), ('100', 1.999, 'mimit'))
        self.assertAlmostEqual(item['cost'], 51.97, places=2)
        self.assertEqual(item['confidence'], 'high')
        # a second scanner starting from scratch (cursor lost) does not duplicate the refuel
        self.prices.set_state('scan_cursor', 0)
        self.refuels._trackers.clear()
        self.prices.set_state('tracker:dev', 'null')
        self.refuels.scan()
        self.assertEqual(len(self.refuels.list('dev')), 1)

    def test_refuel_is_announced_once_with_confirm_and_edit_buttons(self):
        from backend.notify.telegram import TelegramConfig
        sent = []

        class Events:
            config = TelegramConfig('t', '1', 'https://pub.example', 'http://192.168.1.2:9000')

            def emit(self, kind, key, message, device, now, title=None, buttons=None):
                sent.append((kind, key, message, device, title, buttons))
        self.refuels.events = Events()
        self.refuels._clock = lambda: ms(11, 12)
        self.prices.import_now()
        self.fill([('b1', [12, 12, 12, 12]), ('b2', [12, 38, 38, 38.5, 38, 38])], gps=(41.10002, 12.80002))
        self.refuels.scan()
        self.assertEqual(len(sent), 1)
        kind, key, message, device, title, buttons = sent[0]
        self.assertEqual((kind, device, title), ('refuel_detected', 'dev', 'Rifornimento rilevato'))
        self.assertIn('+26,0 L (da 12,0 a 38,0 L)', message)
        self.assertIn('Prezzo 1,999 €/L · costo 51,97 €', message)
        self.assertEqual(buttons[0][0], {'text': '✅ Conferma', 'callback_data': f'rf:{key}:ok'})
        self.assertEqual(buttons[0][1], {'text': '✏️ Modifica', 'url': f'https://pub.example/next#/spese/fuel/{key}'})

    def test_old_refuels_found_while_rereading_history_are_not_announced(self):
        sent = []
        self.refuels.events = type('E', (), {'config': None, 'emit': lambda *a, **k: sent.append(a)})()
        self.refuels._clock = lambda: ms(11, 12) + 7 * 3600_000
        self.fill([('b1', [12, 12, 12, 12]), ('b2', [12, 38, 38, 38.5, 38, 38])], gps=(41.10002, 12.80002))
        self.assertEqual(self.refuels.scan(), 1)
        self.assertEqual(sent, [])

    def test_no_gps_means_no_station_and_low_confidence(self):
        self.prices.import_now()
        self.fill([('b1', [12, 12, 12]), ('b2', [40, 40, 40, 40])])
        self.assertEqual(self.refuels.scan(), 1)
        item = self.refuels.list('dev')[0]
        self.assertIsNone(item['station_id'])
        self.assertIsNone(item['price_eur_l'])
        self.assertEqual(item['confidence'], 'low')

    def test_disabled_detection_and_old_refuels_are_not_priced_with_todays_files(self):
        self.refuels.update_settings({'auto_detect': False})
        self.fill([('b1', [12, 12, 12]), ('b2', [40, 40, 40, 40])], gps=(41.1, 12.8))
        self.assertEqual(self.refuels.scan(), 0)
        self.refuels.update_settings({'auto_detect': True})
        self.prices.import_now()
        self.now = ms(30)   # three weeks later: the price in the files is not the one of that day
        self.assertEqual(self.refuels.scan(), 1)
        self.assertIsNone(self.refuels.list('dev')[0]['price_eur_l'])

    def test_manual_edit_wins_over_the_automatic_price(self):
        self.prices.import_now()
        self.fill([('b1', [12, 12, 12]), ('b2', [40, 40, 40, 40])], gps=(41.10002, 12.80002))
        self.refuels.scan()
        rid = self.refuels.list('dev')[0]['id']
        item = self.refuels.update(rid, {'price_eur_l': 1.85, 'litres': 25.5})
        self.assertEqual((item['price_eur_l'], item['price_source'], item['locked'], item['status']), (1.85, 'manual', True, 'confirmed'))
        self.refuels.reprice_recent()
        self.assertEqual(self.refuels.get(rid)['price_eur_l'], 1.85)
        picked = self.refuels.update(rid, {'station_id': '200'})   # choosing the other station brings its own price
        self.assertEqual((picked['station_name'], picked['price_eur_l'], picked['price_source']), ('Q8 CENTRO', 1.959, 'mimit'))
        with self.assertRaises(ValueError):
            self.refuels.update(rid, {'litres': 500})
        with self.assertRaises(ValueError):
            self.refuels.update(rid, {'station_id': 'nope'})
        self.assertIsNone(self.refuels.update(9999, {'litres': 5}))
        self.refuels.update(rid, {'status': 'dismissed'})
        self.assertEqual(self.refuels.list('dev'), [])

    def test_manual_refuel(self):
        item = self.refuels.create('dev', {'occurred_ms': ms(5), 'litres': 30, 'price_eur_l': 1.9, 'station_name': 'Self di casa'})
        self.assertEqual((item['origin'], item['status'], item['cost']), ('manual', 'confirmed', 57.0))
        for bad in ({'occurred_ms': ms(5), 'litres': 0}, {'litres': 10}, {'occurred_ms': ms(5), 'litres': 10, 'price_eur_l': 20}):
            with self.assertRaises((ValueError, KeyError)):
                self.refuels.create('dev', bad)


class StubDigests:
    def __init__(self, items):
        self.items = items

    def ensure(self, device, limit=5):
        return 0

    def digests(self, device):
        return self.items

    def known_device(self, device):
        return device == 'dev'


def digest(trip_id, start_ms, km, litres):
    return {'trip_id': trip_id, 'start_ms': start_ms, 'distance_km': km, 'duration_min': 30,
            'fuel': {'liters': litres, 'l_per_100km': litres / km * 100 if litres else None}}


class CostServiceTest(Base):
    def setUp(self):
        super().setUp()
        with self.storage._lock, self.storage.connection as c:
            c.execute("INSERT INTO messages(id,device_id,boot_id,trip_number,sequence_number,uptime_ms,firmware_version,dbc_sha256,raw_payload,"
                      "received_at_ms) VALUES(1,'dev','b',0,0,0,'f','d',x'00',1)")
            c.execute('INSERT INTO devices VALUES(?,?,?,?,?)', ('dev', 1, 'b', 0, 1))
        self.refuels.create('dev', {'occurred_ms': ms(2), 'litres': 20, 'price_eur_l': 2.0})
        self.refuels.create('dev', {'occurred_ms': ms(8), 'litres': 10, 'price_eur_l': 1.5})
        self.digests = StubDigests([digest(1, ms(1), 10, 1.0), digest(2, ms(3), 100, 6.0), digest(3, ms(9), 50, 3.0), digest(4, ms(10), 5, None)])
        self.costs = CostService(self.storage, self.digests, self.refuels, self.prices, clock=lambda: ms(12))
        self.service = type('S', (), {'costs': self.costs, 'digests': self.digests})()
        self.routes = CostRoutes(self.service)

    def test_summary_prices_trips_with_fifo_and_filters_the_period(self):
        result = self.costs.summary('dev', ms(1), ms(11), 'week')
        by_id = {t['trip_id']: t for t in result['trips']}
        self.assertIsNone(by_id[1]['cost'])                       # before the first refuel
        self.assertEqual(by_id[1]['reason'], 'no_refuel')
        self.assertAlmostEqual(by_id[2]['cost'], 12.0)            # 6 L at 2.00
        self.assertAlmostEqual(by_id[3]['cost'], 6.0)             # 3 L still from the first lot (11 L left at that moment)
        self.assertEqual(by_id[4]['reason'], 'no_fuel_estimate')
        self.assertEqual(result['totals']['refuel_cost'], 55.0)
        self.assertEqual(result['totals']['trip_cost'], 18.0)
        self.assertEqual(result['totals']['cost_per_100km'], 12.0)
        self.assertEqual([t['trip_id'] for t in result['trips']], [4, 3, 2, 1])   # newest first
        narrow = self.costs.summary('dev', ms(3), ms(9), 'day')
        self.assertEqual([t['trip_id'] for t in narrow['trips']], [3, 2])
        self.assertEqual(narrow['totals']['refuel_count'], 1)

    def test_trip_cost_and_unknown_trip(self):
        self.assertAlmostEqual(self.costs.trip_cost('dev', 2)['cost'], 12.0)
        self.assertIsNone(self.costs.trip_cost('dev', 99))

    def test_forecast_route_uses_the_fifo_costs(self):
        status, body = self.routes.get('/api/costs/forecast', {'device': ['dev']})
        self.assertEqual(status, 200)
        self.assertEqual(body['device_id'], 'dev')
        self.assertIn(body['status'], ('ok', 'insufficient', 'no_data'))
        self.assertEqual(body['basis']['price_source'], 'last_refuel')
        self.assertEqual(self.routes.get('/api/costs/forecast', {'device': ['nope']})[0], 404)

    def test_range_validation(self):
        with self.assertRaises(ValueError):
            self.costs.summary('dev', ms(10), ms(1), 'day')
        with self.assertRaises(ValueError):
            self.costs.summary('dev', 0, ms(1), 'day')

    def test_routes(self):
        status, body = self.routes.get('/api/costs/summary', {'device': ['dev'], 'group': ['month']})
        self.assertEqual(status, 200)
        self.assertEqual(body['group'], 'month')
        self.assertEqual(self.routes.get('/api/costs/summary', {'device': ['nope']})[0], 404)
        self.assertEqual(self.routes.get('/api/costs/devices/dev/trips/2', {})[1]['trip_id'], 2)
        self.assertEqual(self.routes.get('/api/costs/devices/dev/trips/77', {})[0], 404)
        with self.assertRaises(ValueError):
            self.routes.get('/api/costs/stations', {})
        status, body = self.routes.post('/api/costs/settings', {'threshold_l': 5})
        self.assertEqual((status, body['settings']['threshold_l']), (200, 5.0))
        with self.assertRaises(ValueError):
            self.routes.post('/api/costs/settings', {'threshold_l': 'x'})
        status, body = self.routes.post('/api/costs/refuels', {'occurred_ms': ms(11), 'litres': 5}, {'device': ['dev']})
        self.assertEqual(status, 201)
        status, body = self.routes.patch(f"/api/costs/refuels/{body['item']['id']}", {'status': 'dismissed'})
        self.assertEqual(body['item']['status'], 'dismissed')
        self.assertEqual(self.routes.patch('/api/costs/refuels/9999', {})[0], 404)
        self.assertEqual(self.routes.get('/api/costs/nothing', {})[0], 404)


if __name__ == '__main__':
    unittest.main()

"""Spia motore e guasti (WI-165, ADR-0151): decodifica con payload reali, test delle spie all'accensione, anti-spam, registro guasti."""
import json
import tempfile
import unittest
from pathlib import Path

from backend.core.storage import TelemetryStorage
from backend.generated import telemetry_pb2 as pb
from backend.ingest.service import IngestionService
from backend.notify.engine_health import (BLINK_MS, EngineHealthService, RENOTIFY_MS, dtc_text, mil_bits, odometer_of, parse_fault, rpm_of,
                                          service_lamp)

NOW = 1_800_000_000_000
# payload reali della copia di analisi (telemetry_copy.sqlite3)
RPM_1782 = bytes.fromhex('37B0452740454545')       # 0x208: 1782 giri/min
ODO_39389 = bytes.fromhex('17723E420099DDFE')      # 0x552: 39389 km
MIL_OFF = bytes.fromhex('001E2F4501036199')        # 0x348 a spia spenta
MIL_ON = bytes.fromhex('0025243EC9035500')         # 0x348 nel test delle spie all'accensione
MIL_BLINK = bytes.fromhex('0025243EC9035D00')      # come MIL_ON con il bit 51 (sintetico: nei dati reali non c'è mai)
SVS_OFF = bytes.fromhex('1AFF000000510000')        # 0x588
SVS_ON = bytes.fromhex('1AFF0000008100' '00')      # bit 47 acceso (sintetico)
U1213 = bytes.fromhex('99D2138116762200')          # 0x48A: frame 1 di 2, permanente
U0073_TRANSIENT = bytes.fromhex('91C0738816762246')
U1F00 = bytes.fromhex('99DF000017A878E1')
B1238 = bytes.fromhex('9992380017A87C17')
FRAME_2 = bytes.fromhex('A98098A33F535000')        # frame 2 di 2: contachilometri e orologio, non un codice
LAT, LON = 41.1, 12.8


def rpm_frame(rpm):
    raw = int(rpm / 0.125)
    return bytes([raw >> 8, raw & 255]) + RPM_1782[2:]


class DecodeTest(unittest.TestCase):
    def test_signals_from_real_frames(self):
        self.assertEqual(rpm_of(RPM_1782), 1782.0)
        self.assertEqual(rpm_of(bytes([0xFF, 0xFF])), None)
        self.assertEqual(odometer_of(ODO_39389), 39389.0)
        self.assertEqual(odometer_of(bytes(4) + b'\xff\xff\xff'), None)
        self.assertEqual(mil_bits(MIL_OFF), (False, False, False))
        self.assertEqual(mil_bits(MIL_ON), (True, False, False))
        self.assertEqual(mil_bits(MIL_BLINK), (True, True, False))
        self.assertEqual((service_lamp(SVS_OFF), service_lamp(SVS_ON)), (False, True))
        self.assertIsNone(mil_bits(b'\x00'))

    def test_dtc_letters(self):
        self.assertEqual([dtc_text(0x00, 0x01), dtc_text(0x41, 0x23), dtc_text(0x80, 0x99), dtc_text(0xC0, 0x73)], ['P0001', 'C0123', 'B0099', 'U0073'])

    def test_fault_log_frames(self):
        self.assertEqual(parse_fault(U1213), {'code': 'U1213-81', 'letter': 'U', 'permanent': True, 'raw': 'D21381'})
        self.assertEqual(parse_fault(B1238)['code'], 'B1238-00')
        self.assertEqual(parse_fault(U1F00)['code'], 'U1F00-00')
        transient = parse_fault(U0073_TRANSIENT)
        self.assertEqual((transient['code'], transient['permanent']), ('U0073-88', False))
        self.assertIsNone(parse_fault(FRAME_2))                       # il frame 2 porta il contachilometri
        self.assertIsNone(parse_fault(bytes.fromhex('A1FFFFFF3F535000')))
        self.assertIsNone(parse_fault(bytes.fromhex('9100000017A878E1')))


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name) / 't.sqlite3'
        self.storage = TelemetryStorage(self.path)
        self.service = IngestionService(self.storage)
        self.health = self.service.engine_health
        self.second = 0
        self.boot = 77

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def tick(self, rpm=1800, mil=MIL_OFF, svs=SVS_OFF, fault=None, gps=True, seconds=1, boot=None):
        """Un messaggio al secondo (l'ESP ne manda circa uno al secondo, a volte di più)."""
        for _ in range(seconds):
            self.second += 1
            uptime = 20_000 + self.second * 1000
            e = pb.TelemetryEnvelopeV5(schema_version=5, device_id='dev-1', boot_id=boot or self.boot, uptime_ms=uptime, snapshot_uptime_ms=uptime - 50,
                                       snapshot_id=self.second, part_index=0, part_count=1, sequence_number=self.second)
            frames = [(0x208, rpm_frame(rpm)), (0x348, mil), (0x552, ODO_39389), (0x588, svs)]
            if fault is not None:
                frames.append((0x48A, fault))
            for can_id, data in frames:
                e.raw_frames.add(can_id=can_id, dlc=8, data=data, last_seen_uptime_ms=uptime - 40)
            if gps:
                g = e.gps
                g.latitude, g.longitude, g.fix_valid, g.age_ms = LAT, LON, True, 200
                g.fix_uptime_ms, g.hdop, g.hdop_valid, g.fix_mode, g.fix_mode_valid, g.sats_total, g.sats_total_valid = uptime - 200, 1.0, True, 3, True, 9, True
            self.health.evaluate(e, NOW + self.second * 1000)

    def kinds(self):
        return [e['kind'] for e in reversed(self.health.list()['events'])]

    def notes(self):
        with self.storage._lock:
            return [dict(r) for r in self.storage.connection.execute("SELECT rule_name,message,metric FROM notifications WHERE metric LIKE 'system.engine_%' ORDER BY id")]


class LampTest(Base):
    def test_ignition_lamp_test_never_notifies(self):
        """Nei dati reali la spia resta accesa 5-6 s all'accensione (anche col motore già in moto, 1500 giri): nessun avviso."""
        self.tick(rpm=0, mil=MIL_ON, seconds=3)
        self.tick(rpm=1500, mil=MIL_ON, seconds=6)           # motore che parte durante il test
        self.tick(rpm=900, mil=MIL_OFF, seconds=60)
        self.assertEqual((self.kinds(), self.notes()), ([], []))
        self.assertEqual(self.health.list()['status']['lamps']['mil']['state'], 'off')

    def test_lamp_on_with_engine_notifies_once_with_km_and_position(self):
        self.tick(rpm=900, mil=MIL_ON, seconds=29)
        self.assertEqual(self.kinds(), [])                   # sotto i 30 s niente
        self.tick(rpm=900, mil=MIL_ON, seconds=3)
        self.assertEqual(self.kinds(), ['lamp_on'])
        self.tick(rpm=900, mil=MIL_ON, seconds=120)
        self.assertEqual(self.kinds(), ['lamp_on'])
        note = self.notes()
        self.assertEqual([(n['rule_name'], n['metric']) for n in note], [('Spia motore accesa', 'system.engine_lamp')])
        event = self.health.list()['events'][0]
        self.assertEqual((event['odometer_km'], event['lamp']), (39389.0, 'mil'))
        self.assertAlmostEqual(event['latitude'], LAT, places=4)
        self.assertAlmostEqual(event['longitude'], LON, places=4)
        self.assertEqual(self.health.list()['status']['level'], 'warn')

    def test_message_text_has_km_position_and_advice(self):
        sent = []
        self.health.events = type('E', (), {'config': object(), 'emit': lambda _s, *a, **k: sent.append((a, k)), '_setting': lambda _s, kind: {'params': {'lamp_s': 30}}})()
        self.tick(mil=MIL_ON, seconds=35)
        text = sent[0][0][2]
        self.assertEqual((sent[0][0][0], sent[0][1]['title']), ('engine_lamp', 'Spia motore accesa'))
        for part in ("Fai controllare l'auto", 'lampeggia, fermati', '39.389 km', 'google.com/maps?q=41.09'):
            self.assertIn(part, text)

    def test_lamp_on_with_engine_off_does_not_notify(self):
        self.tick(rpm=0, mil=MIL_ON, seconds=200)
        self.assertEqual(self.kinds(), [])

    def test_same_lamp_at_next_ignition_is_silent_and_state_survives_restart(self):
        self.tick(mil=MIL_ON, seconds=40)
        self.assertEqual(self.kinds(), ['lamp_on'])
        self.tick(rpm=0, mil=MIL_ON, seconds=5, boot=78)     # spento e riacceso: stessa spia
        self.tick(rpm=1000, mil=MIL_ON, seconds=60, boot=78)
        reborn = EngineHealthService(self.storage)           # riavvio del backend: stato dal database
        reborn.events = self.service.system_events
        self.assertEqual(reborn.list()['status']['lamps']['mil']['state'], 'on')
        self.assertEqual(self.kinds(), ['lamp_on'])
        self.assertEqual(len(self.notes()), 1)

    def test_lamp_off_notifies_once_after_clear_time(self):
        self.tick(mil=MIL_ON, seconds=35)
        self.tick(mil=MIL_OFF, seconds=8)
        self.assertEqual(self.kinds(), ['lamp_on'])
        self.tick(mil=MIL_OFF, seconds=10)
        self.assertEqual(self.kinds(), ['lamp_on', 'lamp_off'])
        self.tick(mil=MIL_OFF, seconds=60)
        self.assertEqual(self.kinds(), ['lamp_on', 'lamp_off'])
        self.assertEqual(self.health.list()['status']['level'], 'ok')

    def test_start_stop_pause_keeps_the_count(self):
        self.tick(mil=MIL_ON, seconds=20)
        self.tick(rpm=0, mil=MIL_ON, seconds=40)             # sosta dello Start&Stop: il tempo non conta
        self.assertEqual(self.kinds(), [])
        self.tick(mil=MIL_ON, seconds=12)
        self.assertEqual(self.kinds(), ['lamp_on'])

    def test_blinking_lamp_escalates_quickly(self):
        self.tick(mil=MIL_BLINK, seconds=BLINK_MS // 1000 + 2)
        self.assertEqual(self.kinds(), ['lamp_blink'])
        self.assertEqual(self.health.list()['status']['level'], 'bad')
        self.assertIn('lampeggia', self.notes()[0]['message'])

    def test_service_lamp_has_its_own_state(self):
        self.tick(svs=SVS_ON, seconds=40)
        events = self.health.list()['events']
        self.assertEqual([(e['kind'], e['lamp']) for e in events], [('lamp_on', 'service')])
        self.assertEqual(self.notes()[0]['rule_name'], 'Spia service accesa')

    def test_no_database_write_per_message(self):
        self.tick(seconds=2)
        before = self.storage.connection.total_changes
        self.tick(seconds=300)
        self.assertEqual(self.storage.connection.total_changes, before)

    def test_switches_and_lamp_seconds_parameter(self):
        self.service.system_events.update_setting('engine_lamp', {'params': {'lamp_s': 10}, 'in_app': False})
        self.health._param = (0.0, 30)
        self.tick(mil=MIL_ON, seconds=13)
        self.assertEqual((self.kinds(), self.notes()), (['lamp_on'], []))   # evento in cronologia, nessuna notifica nell'app
        with self.assertRaises(ValueError):
            self.service.system_events.update_setting('engine_lamp', {'params': {'lamp_s': 5}})


class FaultLogTest(Base):
    def test_new_permanent_code_notifies_once(self):
        self.tick(fault=B1238)
        self.tick(fault=B1238, seconds=5)
        self.tick(fault=FRAME_2, seconds=3)
        self.tick(fault=B1238, seconds=3)
        self.assertEqual(self.kinds(), ['fault'])
        self.assertEqual([n['rule_name'] for n in self.notes()], ['Guasto registrato: B1238-00'])
        fault = self.health.list()['faults'][0]
        self.assertEqual((fault['code'], fault['raw'], fault['count'], fault['notified']), ('B1238-00', '923800', 1, True))

    def test_another_new_code_notifies_and_transient_does_not(self):
        self.tick(fault=B1238)
        self.tick(fault=U0073_TRANSIENT)                     # passato a transitorio: non è una novità
        self.tick(fault=bytes.fromhex('99C0140017A87C17'))   # P0014? (0xC0 = U): lettera U, solo cronologia
        self.tick(fault=bytes.fromhex('9901400017A87C17'))   # P0140
        self.assertEqual([e.get('code') for e in reversed(self.health.list()['events'])], ['B1238-00', 'U0014-00', 'P0140-00'])
        self.assertEqual(len(self.notes()), 2)

    def test_network_codes_are_history_only(self):
        """U1213-81 compare a quasi ogni accensione nei dati reali: solo cronologia, una volta."""
        for boot in (1, 2, 3):
            self.tick(fault=U1213, boot=boot)
            self.tick(fault=U1213, boot=boot, seconds=3)
        self.assertEqual(self.kinds(), ['fault'])
        self.assertEqual(self.notes(), [])
        self.assertFalse(self.health.list()['events'][0]['notified'])

    def test_code_returns_after_thirty_days(self):
        self.tick(fault=B1238)
        self.second += RENOTIFY_MS // 1000 + 5
        self.tick(fault=FRAME_2)
        self.tick(fault=B1238)
        self.assertEqual(self.kinds(), ['fault', 'fault'])
        self.assertEqual(len(self.notes()), 2)
        self.assertEqual(self.health.list()['faults'][0]['count'], 2)


class ApiTest(Base):
    def test_listing_shape(self):
        empty = self.health.list()
        self.assertEqual((empty['device_id'], empty['status']['level'], empty['events']), (None, 'unknown', []))
        self.tick(mil=MIL_ON, seconds=40)
        listed = self.health.list('dev-1')
        self.assertEqual(listed['device_id'], 'dev-1')
        self.assertEqual(listed['status']['lamps']['mil']['state'], 'on')
        self.assertIsNotNone(listed['status']['checked_ms'])
        self.assertEqual(listed['status']['odometer_km'], 39389.0)
        json.dumps(listed)
        self.assertEqual(listed['params'], {'lamp_s': 30})


if __name__ == '__main__':
    unittest.main()
